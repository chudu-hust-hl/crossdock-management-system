import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { DeliveryPointStatus } from '../../common/enums/delivery-point-status.enum';
import { DeliveryPointType } from '../../common/enums/delivery-point-type.enum';
import { statusLogKey } from '../../common/utils/status-log.util';
import { ItemsService } from '../items/items.service';
import { LocationType } from '../locations/enums/location-type.enum';
import { LocationsService } from '../locations/locations.service';
import { DockEventType } from '../messaging/dock-event-type.enum';
import { MISSING_ERROR_CODE } from '../messaging/messaging.constants';
import { RoutesService } from '../routes/routes.service';
import { Route } from '../routes/schemas/route.schema';
import { ShipmentsService } from '../shipments/shipments.service';
import { assertAnyDock } from '../users/dock-scope';
import { type AuthenticatedUser, UsersService } from '../users/users.service';
import { ItemHistoryQueryDto } from './dto/item-history-query.dto';
import {
  ItemHistoryEventType,
  ItemHistoryResponse,
} from './dto/item-history-response.dto';
import { DockTaskStatus } from './enums/dock-task-status.enum';
import { DockTaskType } from './enums/dock-task-type.enum';
import { DockTask } from './schemas/dock-task.schema';

const TASK_EVENT: Partial<Record<DockTaskType, ItemHistoryEventType>> = {
  [DockTaskType.SCAN_INBOUND]: ItemHistoryEventType.SCANNED_IN,
  [DockTaskType.SCAN_OUTBOUND]: ItemHistoryEventType.SCANNED_OUT,
  [DockTaskType.PHOTO]: ItemHistoryEventType.PHOTO,
};

/** One thing that happened to an item, before names are looked up. */
export interface HistoryEvent {
  at: Date;
  type: ItemHistoryEventType;
  locationId: string;
  routeId: string;
  legId: string | null;
  performedBy: string | null;
  note: string | null;
}

/** What `historyEvents` reads: the item's tasks, the routes of its legs, its legs and the stores. */
export interface HistorySources {
  tasks: readonly DockTask[];
  routes: readonly Route[];
  legIds: ReadonlySet<string>;
  storeIds: ReadonlySet<string>;
}

/**
 * The events of one item, oldest first (docs/scanning-flows.md §12):
 *
 * - each COMPLETED scan and photo task is `SCANNED_IN`, `SCANNED_OUT` or `PHOTO`; a task
 *   that "mark missing" closed was never done, so it is not an event;
 * - a missing task is `MISSING`, and `FOUND` when it was resolved (`metadata.foundAt`);
 * - a pickup or a delivery writes no task, so it is read from the COMPLETED store stop
 *   that carries one of the item's legs: `PICKED_UP` or `DELIVERED`, at the time of the
 *   stop's `completed` log entry. A stop where the item was marked missing is skipped.
 */
export function historyEvents(sources: HistorySources): HistoryEvent[] {
  const { tasks, routes, legIds, storeIds } = sources;
  const events: HistoryEvent[] = [];
  const missingAt = new Set<string>();
  for (const task of tasks) {
    if (isMissingTask(task)) {
      missingAt.add(`${task.routeId}:${task.locationId}`);
      events.push(...missingEvents(task));
      continue;
    }
    // A pair closed by "mark missing" is COMPLETED but was never done.
    if (
      task.status !== DockTaskStatus.COMPLETED ||
      task.completedAt == null ||
      task.metadata?.reason === DockEventType.MISSING
    ) {
      continue;
    }
    // A pickup or delivery at a store is not a scan; the store stop gives its event. Tasks
    // written for them by an older version are left out so the event is not shown twice.
    if (
      task.metadata?.reason === DockEventType.MANUAL_PICKUP ||
      task.metadata?.reason === DockEventType.MANUAL_DELIVERY
    ) {
      continue;
    }
    const type = TASK_EVENT[task.type];
    if (type == null) {
      continue;
    }
    events.push({
      at: task.completedAt,
      type,
      routeId: task.routeId,
      locationId: task.locationId,
      legId:
        (type === ItemHistoryEventType.SCANNED_IN
          ? task.inboundLegId
          : type === ItemHistoryEventType.SCANNED_OUT
            ? task.outboundLegId
            : null) ?? task.shipmentId,
      performedBy: task.performedBy,
      note: null,
    });
  }
  for (const route of routes) {
    for (const stop of route.stops) {
      const type = storeEventType(stop.type);
      const legId = stop.shipmentIds.find((id) => legIds.has(id)) ?? null;
      if (
        type == null ||
        legId == null ||
        !storeIds.has(stop.locationId) ||
        stop.status !== DeliveryPointStatus.COMPLETED ||
        missingAt.has(`${route.id}:${stop.locationId}`)
      ) {
        continue;
      }
      const at = completedAt(stop.statusChangeLog);
      if (at) {
        events.push({
          at,
          type,
          locationId: stop.locationId,
          routeId: route.id,
          legId,
          performedBy: null,
          note: null,
        });
      }
    }
  }
  return events.sort((left, right) => left.at.getTime() - right.at.getTime());
}

function isMissingTask(task: DockTask): boolean {
  return (
    task.type === DockTaskType.EXCEPTION &&
    task.errorCode === MISSING_ERROR_CODE &&
    task.completedAt != null
  );
}

/** `MISSING`, then `FOUND` when the task was resolved. */
function missingEvents(task: DockTask): HistoryEvent[] {
  const base = {
    routeId: task.routeId,
    locationId: task.locationId,
    legId: task.inboundLegId ?? task.outboundLegId ?? task.shipmentId,
  };
  const events: HistoryEvent[] = [
    {
      ...base,
      at: task.completedAt!,
      type: ItemHistoryEventType.MISSING,
      performedBy: task.performedBy,
      note: task.errorMessage ?? null,
    },
  ];
  const foundAt = task.metadata?.foundAt;
  if (typeof foundAt === 'string' || foundAt instanceof Date) {
    const foundBy = task.metadata?.foundBy;
    const foundNote = task.metadata?.foundNote;
    events.push({
      ...base,
      at: new Date(foundAt),
      type: ItemHistoryEventType.FOUND,
      performedBy: typeof foundBy === 'string' ? foundBy : null,
      note: typeof foundNote === 'string' ? foundNote : null,
    });
  }
  return events;
}

function storeEventType(type: DeliveryPointType): ItemHistoryEventType | null {
  if (type === DeliveryPointType.PICKUP) {
    return ItemHistoryEventType.PICKED_UP;
  }
  return type === DeliveryPointType.DROPOFF
    ? ItemHistoryEventType.DELIVERED
    : null;
}

/** The time of the last `completed` entry of a stop's `statusChangeLog`. */
function completedAt(
  log: readonly Record<string, { when: Date }>[],
): Date | null {
  const key = statusLogKey(DeliveryPointStatus.COMPLETED);
  const entry = [...log].reverse().find((item) => item[key] != null);
  return entry ? entry[key].when : null;
}

/** `GET /dock-tasks/history`: the item, its legs and what happened to it. */
@Injectable()
export class ItemHistoryService {
  constructor(
    @InjectModel(DockTask.name)
    private readonly dockTaskModel: Model<DockTask>,
    private readonly itemsService: ItemsService,
    private readonly shipmentsService: ShipmentsService,
    private readonly routesService: RoutesService,
    private readonly locationsService: LocationsService,
    private readonly usersService: UsersService,
  ) {}

  async find(
    query: ItemHistoryQueryDto,
    user: AuthenticatedUser,
  ): Promise<ItemHistoryResponse> {
    const item = await this.itemsService.findById(query.itemId);
    const root = await this.shipmentsService.findById(item.shipmentId);
    const legs = (await this.shipmentsService.findChildren(root)).filter(
      (leg) => leg.itemIds.includes(item.id),
    );
    const [routes, tasks] = await Promise.all([
      this.routesService.findForShipments(legs.map((leg) => leg.id)),
      this.dockTaskModel
        .find({ itemId: item.id, deletedAt: null })
        .lean<DockTask[]>()
        .exec(),
    ]);

    // A user who is not a SYS_ADMIN or ADMIN sees the history of an item that has a dock
    // task at one of their docks, or is on a route with a stop there.
    assertAnyDock(user, [
      ...tasks.map((task) => task.locationId),
      ...routes.flatMap((route) => route.stops.map((s) => s.locationId)),
    ]);

    const locationIds = new Set<string>([
      ...legs.flatMap((leg) => leg.deliveryInfos.map((p) => p.locationId)),
      ...tasks.map((task) => task.locationId),
      ...routes.flatMap((route) => route.stops.map((s) => s.locationId)),
      ...(item.currentLocationId ? [item.currentLocationId] : []),
    ]);
    const places = new Map(
      (await this.locationsService.findSummariesByIds([...locationIds])).map(
        (place) => [place.id, place],
      ),
    );
    const storeIds = new Set(
      [...places.values()]
        .filter((place) => place.type === LocationType.STORE)
        .map((place) => place.id),
    );
    const found = historyEvents({
      tasks,
      routes,
      legIds: new Set(legs.map((leg) => leg.id)),
      storeIds,
    });
    const users = await this.userNames(
      found.flatMap((event) => (event.performedBy ? [event.performedBy] : [])),
    );

    const place = (id: string) => ({ id, name: places.get(id)?.name ?? id });
    const codeOf = new Map(legs.map((leg) => [leg.id, leg.code]));
    const routeOf = new Map(routes.map((route) => [route.id, route]));
    return {
      item: {
        id: item.id,
        itemCode: item.itemCode,
        barcode: item.barcode ?? null,
        description: item.description ?? null,
        itemUnit: item.itemUnit,
        weight: item.weight ?? null,
        weightUnit: item.weightUnit ?? null,
        status: item.status,
        currentLocation: item.currentLocationId
          ? place(item.currentLocationId)
          : null,
        currentLegId: item.currentLegId ?? null,
        shipmentId: root.id,
        shipmentCode: root.code,
      },
      legs: legs.map((leg) => {
        const route = routes.find((entry) =>
          entry.shipmentIds.includes(leg.id),
        );
        const [from, to] = [...leg.deliveryInfos].sort(
          (left, right) => left.sequence - right.sequence,
        );
        return {
          id: leg.id,
          code: leg.code,
          status: leg.status,
          routeId: route?.id ?? null,
          routeNumber: route?.routeNumber ?? null,
          from: place(from.locationId),
          to: place(to.locationId),
        };
      }),
      events: found.map((event) => ({
        at: event.at.toISOString(),
        type: event.type,
        location: place(event.locationId),
        routeId: event.routeId,
        routeNumber: routeOf.get(event.routeId)?.routeNumber ?? event.routeId,
        legCode: event.legId ? (codeOf.get(event.legId) ?? null) : null,
        performedBy: event.performedBy
          ? {
              id: event.performedBy,
              name: users.get(event.performedBy) ?? null,
            }
          : null,
        note: event.note,
      })),
    };
  }

  /** Full names of these users; a user that no longer exists is omitted. */
  private async userNames(ids: string[]): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    for (const id of new Set(ids)) {
      try {
        names.set(id, (await this.usersService.findById(id)).fullName);
      } catch (error) {
        if (!(error instanceof NotFoundException)) {
          throw error;
        }
      }
    }
    return names;
  }
}
