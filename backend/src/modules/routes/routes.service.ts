import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model } from 'mongoose';
import { BusinessCodeType } from '../../common/enums/business-code-type.enum';
import { DeliveryPointStatus } from '../../common/enums/delivery-point-status.enum';
import { DeliveryPointType } from '../../common/enums/delivery-point-type.enum';
import { SortOrder } from '../../common/enums/sort-order.enum';
import { raisePoint } from '../../common/utils/delivery-point.util';
import { buildSort, findPage } from '../../common/utils/pagination.util';
import { setStatus } from '../../common/utils/status-log.util';
import { containsIgnoringCase } from '../../common/utils/text-filter.util';
import { DockTaskStatus } from '../dock-tasks/enums/dock-task-status.enum';
import { DockTask } from '../dock-tasks/schemas/dock-task.schema';
import { ItemStatus } from '../items/enums/item-status.enum';
import { ItemsService } from '../items/items.service';
import { LocationsService } from '../locations/locations.service';
import { DockEventType } from '../messaging/dock-event-type.enum';
import { ItemActionEvent } from '../messaging/dock-events';
import { MetadataService } from '../metadata/metadata.service';
import { ShipmentStatus } from '../shipments/enums/shipment-status.enum';
import { assertAnyDock, isGlobal } from '../users/dock-scope';
import type { AuthenticatedUser } from '../users/users.service';
import { DeliveryInfo } from '../shipments/schemas/delivery-info.schema';
import { Shipment } from '../shipments/schemas/shipment.schema';
import { ListRoutesQueryDto } from './dto/list-routes-query.dto';
import {
  RoutePageResponse,
  toRoutePageResponse,
} from './dto/route-summary-response.dto';
import {
  RouteShipmentResponse,
  RouteStopLocation,
  RouteViewResponse,
  toRouteViewResponse,
} from './dto/route-view-response.dto';
import { UpdateRouteDto } from './dto/update-route.dto';
import { RouteStatus } from './enums/route-status.enum';
import {
  ROUTE_CREATED_BY,
  ROUTE_DRIVER_NAME,
  ROUTE_VEHICLE_PLATE,
} from './route-assignment.constants';
import {
  addLegs,
  applyStopOrder,
  LegEnds,
  orderErrors,
  removeLegs,
  sameStop,
  stopsOfLeg,
} from './route-stops';
import { RouteItem } from './schemas/route-item.schema';
import { Route, RouteDocument } from './schemas/route.schema';
import { RouteStop } from './schemas/route-stop.schema';

/** A child shipment, as `createChildShipments` returns it. */
export type RoutedChild = Pick<
  Shipment,
  'id' | 'parentId' | 'itemIds' | 'deliveryInfos'
>;

/**
 * What the dock tasks say about the stops at one Location (docs/scanning-flows.md §4):
 * the items whose scan and photo are both done there, going out (`pickedUp`, a PICKUP
 * stop) or coming in (`droppedOff`, a DROPOFF stop), and the items marked missing there.
 * An item found again there counts as dropped off when it was missing on arrival, and
 * no longer as missing.
 * `ItemHandledConsumer` builds it, because the dock tasks are its module's data.
 */
export interface StopProgress {
  pickedUp: ReadonlySet<string>;
  droppedOff: ReadonlySet<string>;
  missing: ReadonlySet<string>;
}

const ROUTE_RANK: Record<RouteStatus, number> = {
  [RouteStatus.PLANNED]: 0,
  [RouteStatus.IN_PROGRESS]: 1,
  [RouteStatus.COMPLETED]: 2,
  [RouteStatus.CANCELLED]: 3,
};

@Injectable()
export class RoutesService {
  constructor(
    @InjectModel(Route.name)
    private readonly routeModel: Model<Route>,
    @InjectModel(Shipment.name)
    private readonly shipmentModel: Model<Shipment>,
    @InjectModel(DockTask.name)
    private readonly dockTaskModel: Model<DockTask>,
    private readonly locationsService: LocationsService,
    private readonly itemsService: ItemsService,
    private readonly metadataService: MetadataService,
  ) {}

  /**
   * Gives each child a route of its own (docs/business-workflows.md §5): a PICKUP stop
   * at its first point and a DROPOFF stop at its second. The root is never listed. A
   * child already on a non-deleted route is skipped. Nothing is written when there are
   * no children. A failure does not undo the booking.
   */
  async assignForBooking(
    root: Shipment,
    children: RoutedChild[],
  ): Promise<void> {
    if (children.length === 0) {
      return;
    }
    const bookedAt = new Date();
    for (const child of children) {
      if (child.id === root.id) {
        continue;
      }
      await this.assignChild(child, rowsOf(child.id, child.itemIds), bookedAt);
    }
  }

  /**
   * The legs among these that have started, so that their place in the path is fixed: the
   * leg left `CREATED`, or it already has a dock task (even a waiting one), or its route is
   * no longer `PLANNED`.
   */
  async startedLegIds(
    legs: readonly Pick<Shipment, 'id' | 'status'>[],
  ): Promise<Set<string>> {
    const ids = legs.map((leg) => leg.id);
    const started = new Set(
      legs
        .filter((leg) => leg.status !== ShipmentStatus.CREATED)
        .map((leg) => leg.id),
    );
    if (ids.length === 0) {
      return started;
    }
    const tasked = await this.dockTaskModel
      .distinct('shipmentId', { shipmentId: { $in: ids }, deletedAt: null })
      .exec();
    tasked.forEach((id: string) => started.add(id));
    const running = await this.routeModel
      .find({
        shipmentIds: { $in: ids },
        status: { $ne: RouteStatus.PLANNED },
        deletedAt: null,
      })
      .lean<Route[]>()
      .exec();
    for (const route of running) {
      route.shipmentIds
        .filter((id) => ids.includes(id))
        .forEach((id) => started.add(id));
    }
    return started;
  }

  /**
   * Takes legs off their routes, because the booking's path changed and the legs go. A
   * stop left without a leg goes, and a route left without a leg is soft-deleted.
   */
  async dropLegs(legIds: string[]): Promise<void> {
    if (legIds.length === 0) {
      return;
    }
    const sources = await this.routeModel.find({
      shipmentIds: { $in: legIds },
      deletedAt: null,
    });
    await this.detachFromSources(sources, new Set(legIds), new Date());
  }

  /** Non-deleted routes that carry at least one of these child shipments, oldest first. */
  async findForShipments(shipmentIds: string[]): Promise<Route[]> {
    if (shipmentIds.length === 0) {
      return [];
    }
    return this.routeModel
      .find({ shipmentIds: { $in: shipmentIds }, deletedAt: null })
      .sort({ createdAt: 1, id: 1 })
      .lean<Route[]>()
      .exec();
  }

  /** The non-deleted route with this public id; `404` when there is none. */
  async findById(id: string): Promise<Route> {
    const route = await this.routeModel
      .findOne({ id, deletedAt: null })
      .lean<Route>()
      .exec();
    if (!route) {
      throw new NotFoundException(`Route ${id} not found`);
    }
    return route;
  }

  /**
   * The stops of one dock that are COMPLETED and whose COMPLETED entry is at or after
   * `since`, from every non-deleted route. For the dock's numbers (`GET /dock-tasks/stats`).
   */
  async completedStopsAt(
    locationId: string,
    since: Date,
  ): Promise<RouteStop[]> {
    const routes = await this.routeModel
      .find(
        {
          deletedAt: null,
          stops: {
            $elemMatch: {
              locationId,
              status: DeliveryPointStatus.COMPLETED,
              statusChangeLog: {
                $elemMatch: { 'completed.when': { $gte: since } },
              },
            },
          },
        },
        { stops: 1 },
      )
      .lean<Route[]>()
      .exec();
    return routes.flatMap((route) =>
      route.stops.filter(
        (stop) =>
          stop.locationId === locationId &&
          stop.status === DeliveryPointStatus.COMPLETED,
      ),
    );
  }

  /**
   * Notes that a store stop is being confirmed (a pickup or a delivery), at `at`. The note
   * stays until `clearConfirming()`, so a crash before the events are published can be
   * recovered. The first time is kept: a repeated request does not move it.
   */
  async markConfirming(
    routeId: string,
    locationId: string,
    type: DeliveryPointType,
    at: Date,
  ): Promise<void> {
    await this.routeModel
      .updateOne(
        { id: routeId, deletedAt: null },
        { $set: { 'stops.$[stop].confirmPendingAt': at } },
        {
          arrayFilters: [
            {
              'stop.locationId': locationId,
              'stop.type': type,
              'stop.confirmPendingAt': null,
            },
          ],
        },
      )
      .exec();
  }

  /** Removes the note of `markConfirming()`: every event of the confirmation is published. */
  async clearConfirming(
    routeId: string,
    locationId: string,
    type: DeliveryPointType,
  ): Promise<void> {
    await this.routeModel
      .updateOne(
        { id: routeId, deletedAt: null },
        { $set: { 'stops.$[stop].confirmPendingAt': null } },
        {
          arrayFilters: [{ 'stop.locationId': locationId, 'stop.type': type }],
        },
      )
      .exec();
  }

  /** The routes with a store stop whose confirmation was noted before `before` and not cleared. */
  async findPendingConfirmations(before: Date): Promise<Route[]> {
    return this.routeModel
      .find({
        deletedAt: null,
        stops: { $elemMatch: { confirmPendingAt: { $lt: before } } },
      })
      .lean<Route[]>()
      .exec();
  }

  /**
   * The route half of a handled dock action (docs/scanning-flows.md §4): it recomputes
   * the stops at the event's Location and then the route status. A missing item also
   * shrinks what every other stop of its legs expects, and a found item grows it back,
   * so those two events recompute all stops. A manual pickup or delivery completes the PICKUP or DROPOFF stop at that
   * store at once. At a dock, a stop is `PENDING` until an item is handled there (or
   * marked missing there), `COMPLETED` when every expected item is handled,
   * `PROCESSING` in between; `progressAt` says what is handled at a Location. Statuses
   * only move forward, so running it twice writes the same values.
   */
  async applyHandled(
    event: ItemActionEvent,
    progressAt: (locationId: string) => Promise<StopProgress>,
  ): Promise<void> {
    const route = await this.routeModel.findOne({
      id: event.routeId,
      deletedAt: null,
    });
    if (!route) {
      throw new NotFoundException(`Route ${event.routeId} not found`);
    }
    const onRoute = route.items.some(
      (row) => row.itemId === event.itemId && row.shipmentId === event.legId,
    );
    if (!onRoute) {
      throw new Error(
        `Item ${event.itemId} on leg ${event.legId} is not on route ${route.id}`,
      );
    }

    const items = await this.itemsService.findByIds(
      route.items.map((row) => row.itemId),
    );
    const isException = new Set(
      items
        .filter((item) => item.status === ItemStatus.EXCEPTION)
        .map((item) => item.id),
    );
    // The time the action was completed, not the time this message is processed.
    const completedAt = new Date(event.completedAt);
    const stops = route.stops.filter(
      (stop) =>
        event.action === DockEventType.MISSING ||
        event.action === DockEventType.FOUND ||
        stop.locationId === event.locationId,
    );
    const progress = new Map<string, StopProgress>();
    for (const stop of stops) {
      if (!progress.has(stop.locationId)) {
        progress.set(stop.locationId, await progressAt(stop.locationId));
      }
      const target = stopTarget(
        stop,
        event.action,
        progress.get(stop.locationId)!,
        route.items,
        isException,
      );
      if (target) {
        raisePoint(stop, target, completedAt);
      }
    }
    this.refreshStatus(route, completedAt);
    await route.save();
  }

  /**
   * Gives the stops of a leg a new appointment after the booking's appointments changed:
   * the stop of `type` at `locationId` that carries this leg, on the leg's route. The
   * route itself gets it too when the leg is its only leg. `actualWindow` and the stop
   * status are not touched.
   */
  async setLegAppointment(
    shipmentId: string,
    locationId: string,
    type: DeliveryPointType,
    appointment: { from: Date; to: Date },
  ): Promise<void> {
    await this.routeModel
      .updateOne(
        { shipmentIds: shipmentId, deletedAt: null },
        { $set: { 'stops.$[stop].appointment': appointment } },
        {
          arrayFilters: [
            {
              'stop.locationId': locationId,
              'stop.type': type,
              'stop.shipmentIds': shipmentId,
            },
          ],
          runValidators: true,
        },
      )
      .exec();
    await this.routeModel
      .updateOne(
        { shipmentIds: [shipmentId], deletedAt: null },
        { $set: { appointment } },
        { runValidators: true },
      )
      .exec();
  }

  private async assignChild(
    child: RoutedChild,
    rows: RouteItem[],
    bookedAt: Date,
  ): Promise<void> {
    const alreadyAssigned = await this.routeModel.exists({
      shipmentIds: child.id,
      deletedAt: null,
    });
    if (alreadyAssigned) {
      return;
    }
    await this.createRoute(legEndsOf(child), rows, bookedAt);
  }

  /**
   * A new route that carries one leg: its PICKUP and DROPOFF stop, and a row for each
   * item. The route appointment is the first appointment the leg knows (a store end), or
   * empty when both ends are docks.
   */
  private async createRoute(
    leg: LegEnds,
    rows: RouteItem[],
    now: Date,
  ): Promise<void> {
    const routeNumber = await this.metadataService.nextBusinessCode(
      BusinessCodeType.ROUTE,
      now,
    );
    const known = [leg.pickup.appointment, leg.dropoff.appointment].find(
      (window) => window.from != null || window.to != null,
    );
    await this.routeModel.create({
      routeNumber,
      shipmentIds: [leg.id],
      items: rows,
      stops: stopsOfLeg(leg, now),
      appointment: { from: known?.from ?? null, to: known?.to ?? null },
      driverName: ROUTE_DRIVER_NAME,
      vehiclePlate: ROUTE_VEHICLE_PLATE,
      createdBy: ROUTE_CREATED_BY,
    });
  }

  /**
   * Non-deleted routes, one page. The Locations and the pending-task counts of the page
   * are one query each. Sort is `appointment.from` ascending, then `id`.
   */
  async findPage(
    query: ListRoutesQueryDto,
    user: AuthenticatedUser,
  ): Promise<RoutePageResponse> {
    const page = await findPage(
      this.routeModel,
      this.buildListFilter(query, user),
      buildSort('appointment.from', SortOrder.ASC),
      query,
    );
    const locationIds = [
      ...new Set(
        page.items.flatMap((route) =>
          route.stops.map((stop) => stop.locationId),
        ),
      ),
    ];
    const [locations, pending] = await Promise.all([
      this.locationsService.findSummariesByIds(locationIds),
      this.pendingCounts(page.items.map((route) => route.id)),
    ]);
    return toRoutePageResponse(page, locations, pending);
  }

  /** One route, its stop locations, the shipments on it, and timing warnings. */
  async findView(
    id: string,
    user: AuthenticatedUser,
  ): Promise<RouteViewResponse> {
    const route = await this.requireRoute(id);
    this.assertCanSee(route, user);
    return this.viewOf(route.toObject());
  }

  /**
   * `PUT /routes/:id`: puts legs on the route, takes legs off, orders the stops and
   * marks stops `FAILED`, whichever is sent (docs/business-workflows.md §5). Every check
   * runs before the first write, so a rejected request changes nothing. The writes then
   * run in a fixed order: the legs taken from other routes, this route (legs, items,
   * stops, failed stops, status), and a new route for each removed leg.
   */
  async update(
    id: string,
    dto: UpdateRouteDto,
    user: AuthenticatedUser,
  ): Promise<RouteViewResponse> {
    const errors = updateRouteErrors(dto);
    if (errors.length > 0) {
      throw new BadRequestException(errors);
    }
    const route = await this.requireRoute(id);
    this.assertCanSee(route, user);
    const addCodes = dto.addShipmentCodes ?? [];
    const remove = dto.removeShipmentIds ?? [];
    const changesLegsOrStops =
      addCodes.length > 0 || remove.length > 0 || dto.stopOrder !== undefined;
    if (changesLegsOrStops && route.status !== RouteStatus.PLANNED) {
      throw new ConflictException(
        `Route ${route.routeNumber} is ${route.status}, not PLANNED`,
      );
    }

    const now = new Date();
    const removeSet = new Set(remove);
    const removedLegs = await this.assertRemovable(route, remove);
    const adding = await this.findAddable(route, addCodes, removeSet);
    const add = adding.ids;
    const staying = await this.legsByIds(
      route.shipmentIds.filter((legId) => !removeSet.has(legId)),
    );
    this.assertOneLegPerBooking(route, staying, adding.found);
    if (removedLegs.length > 0 && staying.length + adding.found.length === 0) {
      // A leg is moved by adding it to another route there, which also drops this one.
      throw new ConflictException(
        `Route ${route.routeNumber} would be left without a leg. ` +
          `${removedLegs.map((leg) => leg.code).join(', ')} cannot be taken off on its own: ` +
          'add it to another route instead',
      );
    }
    const stops = this.finalStops(
      route,
      removeSet,
      adding.legs,
      new Map([...staying, ...adding.found].map((leg) => [leg.id, leg.code])),
      dto,
      now,
    );
    const failing = (dto.failStops ?? []).map((ref) => {
      const stop = stops.find((candidate) => sameStop(candidate, ref));
      if (!stop) {
        throw new NotFoundException(
          `Route ${route.routeNumber} has no ${ref.type} stop at ${ref.locationId}`,
        );
      }
      if (
        stop.status === DeliveryPointStatus.COMPLETED ||
        stop.status === DeliveryPointStatus.FAILED
      ) {
        throw new ConflictException(
          `The ${ref.type} stop at ${ref.locationId} is already ${stop.status}`,
        );
      }
      return ref;
    });

    const removedRows = route.items.filter((row) =>
      removeSet.has(row.shipmentId),
    );
    await this.detachFromSources(adding.sources, new Set(add), now);

    route.shipmentIds = [
      ...route.shipmentIds.filter((legId) => !removeSet.has(legId)),
      ...add,
    ];
    route.items = [
      ...route.items.filter((row) => !removeSet.has(row.shipmentId)),
      ...adding.rows,
    ];
    route.stops = stops;
    route.markModified('stops');
    route.markModified('items');
    for (const ref of failing) {
      const stop = route.stops.find((candidate) => sameStop(candidate, ref));
      if (stop) {
        raisePoint(stop, DeliveryPointStatus.FAILED, now);
      }
    }
    if (failing.length > 0) {
      this.refreshStatus(route, now);
    }
    await route.save();

    for (const leg of removedLegs) {
      await this.createRoute(
        legEndsOf(leg),
        removedRows.filter((row) => row.shipmentId === leg.id),
        now,
      );
    }
    return this.viewOf(route.toObject());
  }

  /** The stops of the route after the legs are removed and added and `stopOrder` is applied. */
  private finalStops(
    route: RouteDocument,
    removed: ReadonlySet<string>,
    added: readonly LegEnds[],
    codeOf: ReadonlyMap<string, string>,
    dto: UpdateRouteDto,
    now: Date,
  ): RouteStop[] {
    let stops = route.toObject().stops;
    if (removed.size === 0 && added.length === 0 && !dto.stopOrder) {
      return stops;
    }
    stops = addLegs(removeLegs(stops, removed), added, now);
    if (dto.stopOrder) {
      const ordered = applyStopOrder(stops, dto.stopOrder);
      if (!ordered) {
        throw new BadRequestException(
          'stopOrder must list each stop of the route exactly once, after the legs were added and removed',
        );
      }
      stops = ordered;
    }
    const legIds = [
      ...route.shipmentIds.filter((legId) => !removed.has(legId)),
      ...added.map((leg) => leg.id),
    ];
    const problems = orderErrors(stops, legIds, codeOf);
    if (problems.length > 0) {
      if (dto.stopOrder) {
        throw new BadRequestException(problems);
      }
      throw new ConflictException([
        ...problems,
        'Send stopOrder to put the stops in an order that works',
      ]);
    }
    return stops;
  }

  /**
   * A route carries at most one leg of each booking: an added leg is refused (`409`) when
   * a leg of the same booking stays on the route or is added in the same request.
   * Otherwise the same item would have two rows on one route, and at the dock between
   * the two legs it would wait for a scan-in and a scan-out on the same route.
   */
  private assertOneLegPerBooking(
    route: RouteDocument,
    staying: readonly Shipment[],
    added: readonly Shipment[],
  ): void {
    const legOfBooking = new Map<string, string>();
    for (const leg of staying) {
      if (leg.parentId) {
        legOfBooking.set(leg.parentId, leg.code);
      }
    }
    const addedOfBooking = new Map<string, string>();
    for (const leg of added) {
      if (!leg.parentId) {
        continue;
      }
      const onRoute = legOfBooking.get(leg.parentId);
      if (onRoute) {
        throw new ConflictException(
          `Shipment ${leg.code} cannot join route ${route.routeNumber}: ${onRoute} of the same booking is already on it`,
        );
      }
      const addedToo = addedOfBooking.get(leg.parentId);
      if (addedToo) {
        throw new ConflictException(
          `Shipments ${addedToo} and ${leg.code} are legs of the same booking; route ${route.routeNumber} can take only one of them`,
        );
      }
      addedOfBooking.set(leg.parentId, leg.code);
    }
  }

  /** Legs to take off must be on the route and have no dock task. Returns the legs. */
  private async assertRemovable(
    route: RouteDocument,
    remove: string[],
  ): Promise<Shipment[]> {
    const legs = await this.legsByIds(remove);
    const codeOf = new Map(legs.map((leg) => [leg.id, leg.code]));
    for (const legId of remove) {
      if (!route.shipmentIds.includes(legId)) {
        throw new ConflictException(
          `Shipment ${codeOf.get(legId) ?? legId} is not on route ${route.routeNumber}`,
        );
      }
    }
    await this.assertNoTasks(legs);
    return legs;
  }

  /**
   * The legs to put on the route, their item rows, and the other routes they leave. Only
   * the state of each shipment is checked, never its addresses: the code must exist, be a
   * leg (not a booking), be CREATED, have no dock task, and not be on this route; if it is
   * on another route, that route must be `PLANNED`.
   */
  private async findAddable(
    route: RouteDocument,
    codes: string[],
    removed: ReadonlySet<string>,
  ): Promise<{
    found: Shipment[];
    ids: string[];
    legs: LegEnds[];
    rows: RouteItem[];
    sources: RouteDocument[];
  }> {
    if (codes.length === 0) {
      return { found: [], ids: [], legs: [], rows: [], sources: [] };
    }
    const byCode = new Map(
      (
        await this.shipmentModel
          .find({ code: { $in: codes }, deletedAt: null })
          .lean<Shipment[]>()
          .exec()
      ).map((leg) => [leg.code, leg]),
    );
    const found = codes.map((code) => {
      const leg = byCode.get(code);
      if (!leg) {
        throw new NotFoundException(`Shipment ${code} not found`);
      }
      if (leg.parentId == null) {
        throw new ConflictException(
          `Shipment ${code} is a booking, not a leg; put its legs on the route`,
        );
      }
      if (leg.status !== ShipmentStatus.CREATED) {
        throw new ConflictException(
          `Shipment ${code} is ${leg.status}, not CREATED`,
        );
      }
      if (removed.has(leg.id)) {
        throw new BadRequestException(
          `Shipment ${code} cannot be both added and removed`,
        );
      }
      if (route.shipmentIds.includes(leg.id)) {
        throw new ConflictException(
          `Shipment ${code} is already on route ${route.routeNumber}`,
        );
      }
      return leg;
    });
    const ids = found.map((leg) => leg.id);
    await this.assertNoTasks(found);

    const sources = await this.routeModel.find({
      id: { $ne: route.id },
      shipmentIds: { $in: ids },
      deletedAt: null,
    });
    const notPlanned = sources.find(
      (source) => source.status !== RouteStatus.PLANNED,
    );
    if (notPlanned) {
      throw new ConflictException(
        `Route ${notPlanned.routeNumber} is ${notPlanned.status}, not PLANNED; its legs cannot move`,
      );
    }

    const rows = found.flatMap((leg) => rowsOf(leg.id, leg.itemIds));
    return { found, ids, legs: found.map(legEndsOf), rows, sources };
  }

  /** `409` when one of the legs already has a non-deleted dock task. */
  private async assertNoTasks(
    legs: readonly Pick<Shipment, 'id' | 'code'>[],
  ): Promise<void> {
    if (legs.length === 0) {
      return;
    }
    const tasked = await this.dockTaskModel
      .findOne({
        shipmentId: { $in: legs.map((leg) => leg.id) },
        deletedAt: null,
      })
      .lean<DockTask>()
      .exec();
    if (tasked) {
      const code =
        legs.find((leg) => leg.id === tasked.shipmentId)?.code ??
        tasked.shipmentId;
      throw new ConflictException(`Shipment ${code} already has a dock task`);
    }
  }

  /** The non-deleted shipments with these ids, in the order of `ids`. */
  private async legsByIds(ids: string[]): Promise<Shipment[]> {
    if (ids.length === 0) {
      return [];
    }
    const found = await this.shipmentModel
      .find({ id: { $in: ids }, deletedAt: null })
      .lean<Shipment[]>()
      .exec();
    const byId = new Map(found.map((leg) => [leg.id, leg]));
    return ids.flatMap((legId) => {
      const leg = byId.get(legId);
      return leg ? [leg] : [];
    });
  }

  /**
   * Takes the legs off the routes they leave: the route list, the stops (a stop left
   * without a leg goes) and the item rows. A route left without a leg is soft-deleted.
   */
  private async detachFromSources(
    sources: RouteDocument[],
    moving: ReadonlySet<string>,
    now: Date,
  ): Promise<void> {
    for (const source of sources) {
      source.shipmentIds = source.shipmentIds.filter(
        (legId) => !moving.has(legId),
      );
      source.items = source.items.filter((row) => !moving.has(row.shipmentId));
      source.stops = removeLegs(source.toObject().stops, moving);
      if (source.shipmentIds.length === 0) {
        source.deletedAt = now;
      }
      source.markModified('stops');
      source.markModified('items');
      await source.save();
    }
  }

  /**
   * Route status from the stops: `COMPLETED` when every stop is `COMPLETED` or `FAILED`,
   * else `IN_PROGRESS` once any stop has left `PENDING`. It only moves forward.
   */
  private refreshStatus(route: RouteDocument, now: Date): void {
    const stops = route.stops;
    let target: RouteStatus | null = null;
    if (
      stops.length > 0 &&
      stops.every(
        (stop) =>
          stop.status === DeliveryPointStatus.COMPLETED ||
          stop.status === DeliveryPointStatus.FAILED,
      )
    ) {
      target = RouteStatus.COMPLETED;
    } else if (
      stops.some((stop) => stop.status !== DeliveryPointStatus.PENDING)
    ) {
      target = RouteStatus.IN_PROGRESS;
    }
    if (target && ROUTE_RANK[target] > ROUTE_RANK[route.status]) {
      setStatus(route, target, now);
      route.actualWindow.from ??= now;
      if (target === RouteStatus.COMPLETED) {
        route.actualWindow.to ??= now;
      }
    }
  }

  /**
   * PENDING tasks of these routes, one grouped query on the `routeId` + `locationId` +
   * `status` index. The key of the map is `<routeId>:<locationId>`.
   */
  private async pendingCounts(
    routeIds: string[],
  ): Promise<Map<string, number>> {
    if (routeIds.length === 0) {
      return new Map();
    }
    const rows = await this.dockTaskModel
      .aggregate<{
        _id: { routeId: string; locationId: string };
        count: number;
      }>([
        {
          $match: {
            routeId: { $in: routeIds },
            status: DockTaskStatus.PENDING,
            deletedAt: null,
          },
        },
        {
          $group: {
            _id: { routeId: '$routeId', locationId: '$locationId' },
            count: { $sum: 1 },
          },
        },
      ])
      .hint({ routeId: 1, locationId: 1, status: 1 })
      .exec();
    return new Map(
      rows.map((row) => [
        `${row._id.routeId}:${row._id.locationId}`,
        row.count,
      ]),
    );
  }

  /** `403` unless the user is global or one of the route's stops is at one of their docks. */
  private assertCanSee(route: Route, user: AuthenticatedUser): void {
    assertAnyDock(
      user,
      route.stops.map((stop) => stop.locationId),
    );
  }

  private buildListFilter(
    query: ListRoutesQueryDto,
    user: AuthenticatedUser,
  ): FilterQuery<Route> {
    const stop = {
      ...(query.stopLocationId && { locationId: query.stopLocationId }),
      ...(query.stopType && { type: query.stopType }),
    };
    return {
      deletedAt: null,
      ...(query.status && { status: query.status }),
      ...(query.routeNumber && {
        routeNumber: containsIgnoringCase(query.routeNumber),
      }),
      ...(Object.keys(stop).length > 0 && { stops: { $elemMatch: stop } }),
      // Not a SYS_ADMIN or ADMIN: only routes with a stop at one of the user's docks.
      ...(!isGlobal(user) && { 'stops.locationId': { $in: user.locationIds } }),
    };
  }

  private async requireRoute(id: string): Promise<RouteDocument> {
    const route = await this.routeModel.findOne({ id, deletedAt: null });
    if (!route) {
      throw new NotFoundException(`Route ${id} not found`);
    }
    return route;
  }

  private async viewOf(route: Route): Promise<RouteViewResponse> {
    const [locations, shipments, items, warnings] = await Promise.all([
      this.stopLocations(route),
      this.shipmentsOn(route),
      this.itemsService.findByIds(route.items.map((row) => row.itemId)),
      this.warningsOf(route),
    ]);
    return toRouteViewResponse({
      route,
      items,
      locations,
      shipments,
      warnings,
    });
  }

  /** The stop locations, in stop order, each once. A missing Location is omitted. */
  private async stopLocations(route: Route): Promise<RouteStopLocation[]> {
    const stopIds = [
      ...new Set(
        [...route.stops]
          .sort((left, right) => left.sequence - right.sequence)
          .map((stop) => stop.locationId),
      ),
    ];
    const found = await this.locationsService.findByIds(stopIds);
    const byId = new Map(found.map((location) => [location.id, location]));
    return stopIds.flatMap((id) => {
      const location = byId.get(id);
      return location
        ? [
            {
              id: location.id,
              name: location.name,
              type: location.type,
              address: location.address,
            },
          ]
        : [];
    });
  }

  /**
   * Timing warnings, which never block anything. For each leg on the route, with the
   * previous and the next leg of its booking: the previous leg's DROPOFF window must not
   * end after this leg's PICKUP window starts, and this leg's DROPOFF window must not end
   * after the next leg's PICKUP window starts. A window that is not known is skipped.
   */
  private async warningsOf(route: Route): Promise<string[]> {
    if (route.shipmentIds.length === 0) {
      return [];
    }
    const legs = await this.legsByIds(route.shipmentIds);
    const roots = await this.rootsOf(legs);
    const neighbours = legs.flatMap((leg) => {
      const order =
        (leg.parentId && roots.get(leg.parentId)?.childrenIds) || [];
      const index = order.indexOf(leg.id);
      return [{ leg, previous: order[index - 1], next: order[index + 1] }];
    });
    const neighbourIds = neighbours.flatMap(({ previous, next }) =>
      [previous, next].flatMap((legId) => (legId ? [legId] : [])),
    );
    const [others, otherLegs] = await Promise.all([
      this.findForShipments(neighbourIds),
      this.legsByIds(neighbourIds),
    ]);
    const codeOf = new Map(otherLegs.map((leg) => [leg.id, leg.code]));
    const windowOf = (
      carrier: Route | undefined,
      legId: string,
      type: DeliveryPointType,
    ) =>
      carrier?.stops.find(
        (stop) => stop.type === type && stop.shipmentIds.includes(legId),
      )?.appointment;
    const warnings: string[] = [];
    for (const { leg, previous, next } of neighbours) {
      const previousRoute = others.find((other) =>
        previous ? other.shipmentIds.includes(previous) : false,
      );
      const arrival = windowOf(
        previousRoute,
        previous ?? '',
        DeliveryPointType.DROPOFF,
      )?.to;
      const leaves = windowOf(route, leg.id, DeliveryPointType.PICKUP)?.from;
      if (previous && arrival && leaves && arrival > leaves) {
        warnings.push(
          `Leg ${leg.code} is due to leave before the previous leg ${codeOf.get(previous)} is due to arrive (route ${previousRoute?.routeNumber})`,
        );
      }
      const nextRoute = others.find((other) =>
        next ? other.shipmentIds.includes(next) : false,
      );
      const arrives = windowOf(route, leg.id, DeliveryPointType.DROPOFF)?.to;
      const nextLeaves = windowOf(
        nextRoute,
        next ?? '',
        DeliveryPointType.PICKUP,
      )?.from;
      if (next && arrives && nextLeaves && arrives > nextLeaves) {
        warnings.push(
          `Leg ${leg.code} is due to arrive after the next leg ${codeOf.get(next)} is due to leave (route ${nextRoute?.routeNumber})`,
        );
      }
    }
    return warnings;
  }

  /**
   * Shipments of `route.shipmentIds`, in that order. One query for those
   * shipments and one for their roots. A missing shipment is omitted.
   */
  private async shipmentsOn(route: Route): Promise<RouteShipmentResponse[]> {
    if (route.shipmentIds.length === 0) {
      return [];
    }
    const found = await this.shipmentModel
      .find({ id: { $in: route.shipmentIds }, deletedAt: null })
      .lean<Shipment[]>()
      .exec();
    const byId = new Map(found.map((shipment) => [shipment.id, shipment]));
    const ordered = route.shipmentIds.flatMap((id) => {
      const shipment = byId.get(id);
      return shipment ? [shipment] : [];
    });
    const parents = await this.rootsOf(ordered);
    const counts = await this.itemsService.countByShipmentIds([
      ...parents.keys(),
    ]);
    const dropoffIds = [...parents.values()].flatMap((root) =>
      root.deliveryInfos
        .filter((info) => info.type === DeliveryPointType.DROPOFF)
        .map((info) => info.locationId),
    );
    const dropoffs = new Map(
      (await this.locationsService.findByIds([...new Set(dropoffIds)])).map(
        (location) => [location.id, location],
      ),
    );
    const lastStopOf = (shipment: Shipment) => {
      const root = shipment.parentId ? parents.get(shipment.parentId) : null;
      const dropoff = root?.deliveryInfos.find(
        (info) => info.type === DeliveryPointType.DROPOFF,
      );
      const location = dropoff && dropoffs.get(dropoff.locationId);
      return location
        ? { id: location.id, name: location.name, address: location.address }
        : null;
    };
    return ordered.map((shipment) => ({
      id: shipment.id,
      code: shipment.code,
      status: shipment.status,
      parentId: shipment.parentId,
      customerName: shipment.parentId
        ? (parents.get(shipment.parentId)?.customerName ?? null)
        : null,
      itemCount: counts.get(shipment.parentId ?? '') ?? 0,
      lastStop: lastStopOf(shipment),
    }));
  }

  /** One query for the roots of these children. */
  private async rootsOf(children: Shipment[]): Promise<Map<string, Shipment>> {
    const parentIds = [
      ...new Set(
        children.flatMap((child) => (child.parentId ? [child.parentId] : [])),
      ),
    ];
    if (parentIds.length === 0) {
      return new Map();
    }
    const parents = await this.shipmentModel
      .find({ id: { $in: parentIds }, deletedAt: null })
      .lean<Shipment[]>()
      .exec();
    return new Map(parents.map((parent) => [parent.id, parent]));
  }
}

/** Problems of the request itself, found before anything is read or written. */
export function updateRouteErrors(dto: UpdateRouteDto): string[] {
  const errors: string[] = [];
  if (
    !dto.addShipmentCodes &&
    !dto.removeShipmentIds &&
    !dto.stopOrder &&
    !dto.failStops
  ) {
    errors.push(
      'Send at least one of addShipmentCodes, removeShipmentIds, stopOrder and failStops',
    );
  }
  for (const [name, list] of [
    ['stopOrder', dto.stopOrder],
    ['failStops', dto.failStops],
  ] as const) {
    const keys = (list ?? []).map((ref) => `${ref.type}:${ref.locationId}`);
    if (new Set(keys).size !== keys.length) {
      errors.push(`${name} must not repeat a stop`);
    }
  }
  return errors;
}

/** What a handled action makes of one stop at its Location; `null` leaves the stop alone. */
function stopTarget(
  stop: RouteStop,
  action: DockEventType,
  progress: StopProgress,
  rows: readonly RouteItem[],
  isException: ReadonlySet<string>,
): DeliveryPointStatus | null {
  const manual =
    action === DockEventType.MANUAL_PICKUP
      ? DeliveryPointType.PICKUP
      : action === DockEventType.MANUAL_DELIVERY
        ? DeliveryPointType.DROPOFF
        : null;
  if (manual) {
    return stop.type === manual ? DeliveryPointStatus.COMPLETED : null;
  }
  const handled =
    stop.type === DeliveryPointType.PICKUP
      ? progress.pickedUp
      : progress.droppedOff;
  const mine = rows.filter((row) => stop.shipmentIds.includes(row.shipmentId));
  const expected = mine.filter((row) => !isException.has(row.itemId));
  const done = expected.filter((row) => handled.has(row.itemId)).length;
  const touched =
    done > 0 || mine.some((row) => progress.missing.has(row.itemId));
  if (!touched) {
    return DeliveryPointStatus.PENDING;
  }
  return done === expected.length
    ? DeliveryPointStatus.COMPLETED
    : DeliveryPointStatus.PROCESSING;
}

/** The two ends of a leg, by `sequence`. */
function legEndsOf(leg: Pick<Shipment, 'id' | 'deliveryInfos'>): LegEnds {
  const [pickup, dropoff] = endsOf(leg);
  return {
    id: leg.id,
    pickup: { locationId: pickup.locationId, appointment: pickup.appointment },
    dropoff: {
      locationId: dropoff.locationId,
      appointment: dropoff.appointment,
    },
  };
}

function endsOf(
  leg: Pick<Shipment, 'id' | 'deliveryInfos'>,
): [DeliveryInfo, DeliveryInfo] {
  const points = [...leg.deliveryInfos].sort(
    (left, right) => left.sequence - right.sequence,
  );
  if (points.length !== 2) {
    throw new Error(`Shipment ${leg.id} does not have two ends`);
  }
  return [points[0], points[1]];
}

/** One route row for each item of a booking on one leg. */
function rowsOf(legId: string, itemIds: string[]): RouteItem[] {
  return itemIds.map((itemId) => ({ itemId, shipmentId: legId }));
}
