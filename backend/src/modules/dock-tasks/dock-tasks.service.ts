import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { mkdir, readFile, rm, writeFile } from 'fs/promises';
import { Model } from 'mongoose';
import { join, resolve, sep } from 'path';
import { BusinessCodeType } from '../../common/enums/business-code-type.enum';
import { DeliveryPointType } from '../../common/enums/delivery-point-type.enum';
import { AppConfig } from '../../config/configuration';
import { ItemStatus } from '../items/enums/item-status.enum';
import { ItemsService } from '../items/items.service';
import { LocationType } from '../locations/enums/location-type.enum';
import { LocationsService } from '../locations/locations.service';
import { DockEventType } from '../messaging/dock-event-type.enum';
import { ItemActionEvent } from '../messaging/dock-events';
import {
  MISSING_ERROR_CODE,
  ROUTING_KEYS,
} from '../messaging/messaging.constants';
import { RabbitMqService } from '../messaging/rabbitmq.service';
import { MetadataService } from '../metadata/metadata.service';
import { RoutesService, StopProgress } from '../routes/routes.service';
import { Route } from '../routes/schemas/route.schema';
import { RouteStop } from '../routes/schemas/route-stop.schema';
import { ShipmentsService } from '../shipments/shipments.service';
import { assertDock } from '../users/dock-scope';
import { AuthenticatedUser } from '../users/users.service';
import { AssignBarcodeDto } from './dto/assign-barcode.dto';
import { ConfirmStopDto } from './dto/confirm-stop.dto';
import { DockStatsQueryDto } from './dto/dock-stats-query.dto';
import { DockStatsResponse } from './dto/dock-stats-response.dto';
import { ListDockTasksQueryDto } from './dto/list-dock-tasks-query.dto';
import { FoundItemDto } from './dto/found-item.dto';
import { MarkMissingDto } from './dto/mark-missing.dto';
import { PhotoDto, UploadedPhoto } from './dto/photo.dto';
import { ScanDto } from './dto/scan.dto';
import { DockTaskStatus } from './enums/dock-task-status.enum';
import { DockTaskType } from './enums/dock-task-type.enum';
import {
  lastDays,
  startOfWindow,
  stopCompletedAt,
  stopMinutes,
  summarizeMinutes,
} from './dock-stats';
import { DockTask } from './schemas/dock-task.schema';

/** The tasks a dock action completed. `pending` stays empty: the queue creates the next tasks. */
export interface DockActionResult {
  completed: DockTask[];
  pending: DockTask[];
}

/** A task of the dock screen, with the item's data from the Item. */
export interface DockTaskRow {
  task: DockTask;
  itemCode: string | null;
  barcode: string | null;
  shipmentCode: string | null;
  description: string | null;
  itemUnit: string | null;
  weight: number | null;
  weightUnit: string | null;
}

/** The fields of a task that a dock action decides; the rest has schema defaults. */
type NewTask = Pick<
  DockTask,
  | 'type'
  | 'itemId'
  | 'shipmentId'
  | 'routeId'
  | 'locationId'
  | 'inboundLegId'
  | 'outboundLegId'
> &
  Partial<
    Pick<
      DockTask,
      | 'id'
      | 'status'
      | 'performedBy'
      | 'completedAt'
      | 'metadata'
      | 'errorCode'
      | 'errorMessage'
    >
  >;

/** A dock action that is complete: what happened to which item at which stop. */
interface CompleteAction {
  action: DockEventType;
  itemId: string;
  routeId: string;
  locationId: string;
  /** The leg (child shipment) the item was on for this action. */
  legId: string;
  /** The task that decides the action (the scan of a pair, or the EXCEPTION task); `null` for pickup and delivery. */
  taskId: string | null;
  /** FOUND only: the item was missing on arrival, so it counts as scanned in there. */
  arrived?: boolean;
  /**
   * When the action was completed: every status change it causes is logged with this time,
   * however late the message is processed.
   */
  completedAt: Date;
  /** The tasks to stamp `publishedAt` on once the broker has confirmed the message. */
  publishedTaskIds: string[];
}

/** A task completed this long ago and still unpublished is not a request in progress. */
const REPUBLISH_AFTER_MS = 30_000;

/** Accepted photo types: the file extension and the first bytes of such a file. */
const PHOTO_TYPES: Record<string, { extension: string; signature: number[] }> =
  {
    'image/jpeg': { extension: 'jpg', signature: [0xff, 0xd8, 0xff] },
    'image/png': { extension: 'png', signature: [0x89, 0x50, 0x4e, 0x47] },
  };

const SCAN_TYPES = [DockTaskType.SCAN_INBOUND, DockTaskType.SCAN_OUTBOUND];

/**
 * The dock actions of docs/scanning-flows.md §4. A request completes its task. When that
 * completes an action (a scan and its photo are both done, or the action has no tasks:
 * pickup, delivery, missing), the same request creates the next scan and photo tasks
 * (§5) and publishes one `dock.item.handled`. `ItemHandledConsumer` then lets the items,
 * routes, and shipments services each write their own collection.
 */
@Injectable()
export class DockTasksService implements OnApplicationBootstrap {
  private readonly logger = new Logger(DockTasksService.name);
  private readonly podDir: string;

  constructor(
    @InjectModel(DockTask.name)
    private readonly dockTaskModel: Model<DockTask>,
    private readonly itemsService: ItemsService,
    private readonly routesService: RoutesService,
    private readonly shipmentsService: ShipmentsService,
    private readonly locationsService: LocationsService,
    private readonly metadataService: MetadataService,
    private readonly rabbit: RabbitMqService,
    configService: ConfigService<AppConfig, true>,
  ) {
    this.podDir = configService.get('podDir', { infer: true });
  }

  /**
   * §4.1 and §4.5: the one confirmation of a store stop of a route. A PICKUP stop at a
   * store is picked up; a DROPOFF stop at a store is delivered. Neither is a scan.
   */
  async confirm(dto: ConfirmStopDto): Promise<DockActionResult> {
    const route = await this.routesService.findById(dto.routeId);
    const stop = route.stops.find(
      (candidate) =>
        candidate.locationId === dto.locationId && candidate.type === dto.type,
    );
    if (!stop) {
      throw new NotFoundException(
        `Route ${route.routeNumber} has no ${dto.type} stop at ${dto.locationId}`,
      );
    }
    const location = await this.locationsService.findById(dto.locationId);
    if (location.type !== LocationType.STORE) {
      throw new ConflictException(
        `${location.name} is not a store; there is nothing to confirm there`,
      );
    }
    return dto.type === DeliveryPointType.PICKUP
      ? this.confirmPickup(route, stop)
      : this.confirmDelivery(route, stop);
  }

  /** §4.1: the truck has taken every expected item of the legs of a store PICKUP stop. */
  private async confirmPickup(
    route: Route,
    stop: RouteStop,
  ): Promise<DockActionResult> {
    const items = new Map(
      (
        await this.itemsService.findByIds(route.items.map((row) => row.itemId))
      ).map((item) => [item.id, item]),
    );
    const rows = route.items.filter(
      (row) =>
        stop.shipmentIds.includes(row.shipmentId) &&
        items.get(row.itemId)?.status === ItemStatus.CREATED,
    );
    if (rows.length === 0) {
      throw new ConflictException(
        `Route ${route.routeNumber} has no item left to pick up at this stop`,
      );
    }
    this.rabbit.assertConnected();

    // Leaving the store is not a scan: no task is written for it. The action is complete
    // at once, so the next pair (scan-in and photo at the dock) is created here. The stop
    // is noted first and cleared after the last publish, so a crash in between is recovered.
    const confirmedAt = stop.confirmPendingAt ?? new Date();
    await this.routesService.markConfirming(
      route.id,
      stop.locationId,
      stop.type,
      confirmedAt,
    );
    const result: DockActionResult = { completed: [], pending: [] };
    for (const row of rows) {
      result.pending.push(
        ...(await this.commitAction({
          action: DockEventType.MANUAL_PICKUP,
          itemId: row.itemId,
          routeId: route.id,
          locationId: stop.locationId,
          legId: row.shipmentId,
          taskId: null,
          completedAt: confirmedAt,
          publishedTaskIds: [],
        })),
      );
    }
    await this.routesService.clearConfirming(
      route.id,
      stop.locationId,
      stop.type,
    );
    return result;
  }

  /**
   * §4.2: the first scan task of an item assigns `B-<nnnn>-<MMYY>` once, normally the
   * first inbound. An item found again after it was missing on arrival never had an
   * inbound scan, so its scan-out assigns. A later call, or an item that already has a
   * barcode, returns the same code and writes nothing.
   */
  async assignBarcode(
    dto: AssignBarcodeDto,
    user: AuthenticatedUser,
  ): Promise<string> {
    const task = await this.findTask(dto.taskId, SCAN_TYPES);
    assertDock(user, task.locationId);
    if (task.status !== DockTaskStatus.PENDING) {
      throw new NotFoundException(`No PENDING scan task ${dto.taskId}`);
    }
    const item = await this.itemsService.findById(task.itemId);
    if (item.barcode) {
      return item.barcode;
    }
    return this.itemsService.assignBarcode(item.id);
  }

  /**
   * §4.2 and §4.3: the scan task is completed with the barcode of its own item. The
   * item changes only when the photo task of the same item is completed too.
   */
  async scan(dto: ScanDto, user: AuthenticatedUser): Promise<DockActionResult> {
    const task = await this.findTask(dto.taskId, SCAN_TYPES);
    assertDock(user, task.locationId);
    const item = await this.itemsService.findById(task.itemId);
    if (item.status === ItemStatus.EXCEPTION) {
      throw new ConflictException(
        `Item ${item.itemCode} was marked missing and cannot be scanned`,
      );
    }
    if (!item.barcode) {
      throw new NotFoundException(
        `Item ${item.itemCode} has no barcode yet; assign one before scanning`,
      );
    }
    if (item.barcode !== dto.barcode) {
      throw new ConflictException(
        `Barcode ${dto.barcode} is not the barcode of item ${item.itemCode}`,
      );
    }
    this.rabbit.assertConnected();

    // Repeating the scan of a completed task only checks the pair again, so a request
    // that stopped before publishing can be repeated.
    const completed =
      task.status === DockTaskStatus.PENDING
        ? ((await this.completePending(task.id, {
            performedBy: user.id,
            completedAt: new Date(),
          })) ?? (await this.findTask(task.id, SCAN_TYPES)))
        : task;
    return this.finish(completed);
  }

  /**
   * §4.6: the photo task is completed with its file. The item changes only when the
   * scan task of the same item is completed too.
   */
  async addPhoto(
    dto: PhotoDto,
    photo: UploadedPhoto | undefined,
    user: AuthenticatedUser,
  ): Promise<DockActionResult> {
    const extension = photoExtension(photo);
    const task = await this.findTask(dto.taskId, [DockTaskType.PHOTO]);
    assertDock(user, task.locationId);
    this.rabbit.assertConnected();

    // Repeating the photo of a completed task stores no second file; it only checks the
    // pair again.
    if (task.status !== DockTaskStatus.PENDING) {
      return this.finish(task);
    }
    const completedAt = new Date();
    const podPath = await this.savePhoto(
      task,
      extension,
      photo!.buffer,
      completedAt,
    );
    let completed: DockTask | null;
    try {
      completed = await this.completePending(task.id, {
        performedBy: user.id,
        completedAt,
        'metadata.podPath': podPath,
      });
    } catch (error) {
      await rm(podPath, { force: true });
      throw error;
    }
    if (!completed) {
      // Another request completed it first.
      await rm(podPath, { force: true });
    }
    return this.finish(
      completed ?? (await this.findTask(task.id, [DockTaskType.PHOTO])),
    );
  }

  /** §4.4: one expected item is missing at one stop, so the others can go on. */
  async markMissing(
    dto: MarkMissingDto,
    user: AuthenticatedUser,
  ): Promise<DockActionResult> {
    assertDock(user, dto.locationId);
    const route = await this.routesService.findById(dto.routeId);
    if (!route.stops.some((stop) => stop.locationId === dto.locationId)) {
      throw new NotFoundException(
        `Location ${dto.locationId} is not a stop of route ${route.routeNumber}`,
      );
    }
    const rows = route.items.filter((entry) => entry.itemId === dto.itemId);
    if (rows.length === 0) {
      throw new NotFoundException(
        `Item ${dto.itemId} is not on route ${route.routeNumber}`,
      );
    }
    const item = await this.itemsService.findById(dto.itemId);
    if (
      item.status === ItemStatus.EXCEPTION ||
      item.status === ItemStatus.DELIVERED
    ) {
      throw new ConflictException(
        `Item ${item.itemCode} is ${item.status} and cannot be marked missing`,
      );
    }
    const open = await this.dockTaskModel
      .find({
        itemId: item.id,
        routeId: route.id,
        locationId: dto.locationId,
        type: { $in: [...SCAN_TYPES, DockTaskType.PHOTO] },
        status: DockTaskStatus.PENDING,
        deletedAt: null,
      })
      .lean<DockTask[]>();
    const openScan = open.find((task) => task.type !== DockTaskType.PHOTO);
    // Two legs of one booking can share a route, so an item can have two rows on it: the
    // open scan says which leg the item is on at this stop; without one, the first row.
    const row =
      rows.find(
        (entry) =>
          entry.shipmentId ===
          (openScan?.inboundLegId ?? openScan?.outboundLegId),
      ) ?? rows[0];
    // Without an open scan task, the stop decides which way the item was going: a DROPOFF
    // stop at this Location that carries the item's leg means it was arriving.
    const atDestination = route.stops.some(
      (stop) =>
        stop.type === DeliveryPointType.DROPOFF &&
        stop.locationId === dto.locationId &&
        stop.shipmentIds.includes(row.shipmentId),
    );
    const legIds = openScan
      ? {
          inboundLegId: openScan.inboundLegId,
          outboundLegId: openScan.outboundLegId,
        }
      : {
          inboundLegId: atDestination ? row.shipmentId : null,
          outboundLegId: atDestination ? null : row.shipmentId,
        };
    this.rabbit.assertConnected();

    const now = new Date();
    const result: DockActionResult = { completed: [], pending: [] };
    // The open pair is closed here. `metadata.reason` keeps a repeated scan or photo of it
    // from committing the pair.
    for (const task of open) {
      const closed = await this.completePending(task.id, {
        performedBy: user.id,
        completedAt: now,
        'metadata.reason': DockEventType.MISSING,
      });
      if (closed) {
        result.completed.push(closed);
      }
    }
    const missing = await this.createTask({
      type: DockTaskType.EXCEPTION,
      status: DockTaskStatus.COMPLETED,
      itemId: item.id,
      shipmentId: openScan?.shipmentId ?? row.shipmentId,
      routeId: route.id,
      locationId: dto.locationId,
      ...legIds,
      performedBy: user.id,
      completedAt: now,
      errorCode: MISSING_ERROR_CODE,
      errorMessage: dto.note,
      metadata: { reason: DockEventType.MISSING },
    });
    result.completed.push(missing);
    await this.commitAction({
      action: DockEventType.MISSING,
      itemId: item.id,
      routeId: route.id,
      locationId: dto.locationId,
      legId: legIds.inboundLegId ?? legIds.outboundLegId ?? row.shipmentId,
      taskId: missing.id,
      completedAt: now,
      publishedTaskIds: [missing.id],
    });
    return result;
  }

  /**
   * §4.8: an item marked missing at a dock stop is found again there. The item goes back
   * to `AT_DOCK` at that dock and its scan and photo tasks are made again, so it can go
   * on. A retry after a failed publish only publishes again.
   */
  async found(
    dto: FoundItemDto,
    user: AuthenticatedUser,
  ): Promise<DockActionResult> {
    assertDock(user, dto.locationId);
    const route = await this.routesService.findById(dto.routeId);
    if (!route.stops.some((stop) => stop.locationId === dto.locationId)) {
      throw new NotFoundException(
        `Location ${dto.locationId} is not a stop of route ${route.routeNumber}`,
      );
    }
    const location = await this.locationsService.findById(dto.locationId);
    if (location.type !== LocationType.CROSS_DOCK) {
      throw new ConflictException(
        `${location.name} is not a dock; an item is found again at a dock only`,
      );
    }
    if (!route.items.some((entry) => entry.itemId === dto.itemId)) {
      throw new NotFoundException(
        `Item ${dto.itemId} is not on route ${route.routeNumber}`,
      );
    }
    // The item's latest loss, wherever it was: an older loss that was resolved at another
    // stop or route must never stand in for the one the item is in now.
    const missing = await this.latestLoss(dto.itemId);
    if (
      !missing ||
      missing.routeId !== route.id ||
      missing.locationId !== dto.locationId
    ) {
      throw new NotFoundException(
        `Item ${dto.itemId} was not marked missing at this stop` +
          (missing
            ? `; its latest loss is on route ${(await this.routesService.findById(missing.routeId)).routeNumber}`
            : ''),
      );
    }
    const item = await this.itemsService.findById(dto.itemId);
    if (item.status !== ItemStatus.EXCEPTION) {
      throw new ConflictException(
        `Item ${item.itemCode} is ${item.status}, not EXCEPTION; it is not missing`,
      );
    }
    this.rabbit.assertConnected();

    // The missing task is resolved once; a repeated request keeps the first values. The
    // same write makes it unpublished again: its FOUND event is still to be published,
    // which is what `republishUnpublished()` looks for after a crash.
    const foundAt =
      (missing.metadata?.foundAt as Date | undefined) ?? new Date();
    await this.dockTaskModel.updateOne(
      { id: missing.id, 'metadata.foundAt': { $exists: false } },
      {
        $set: {
          publishedAt: null,
          'metadata.foundAt': foundAt,
          'metadata.foundBy': user.id,
          ...(dto.note && { 'metadata.foundNote': dto.note }),
        },
      },
    );
    const pending = await this.commitAction({
      action: DockEventType.FOUND,
      itemId: item.id,
      routeId: route.id,
      locationId: dto.locationId,
      legId:
        missing.inboundLegId ?? missing.outboundLegId ?? missing.shipmentId,
      taskId: missing.id,
      arrived: missing.inboundLegId != null,
      completedAt: foundAt,
      publishedTaskIds: [missing.id],
    });
    return {
      completed: [await this.findTask(missing.id, [DockTaskType.EXCEPTION])],
      pending,
    };
  }

  /** §4.5: every expected item of the legs of a store DROPOFF stop was handed over there. */
  private async confirmDelivery(
    route: Route,
    stop: RouteStop,
  ): Promise<DockActionResult> {
    const items = new Map(
      (
        await this.itemsService.findByIds(route.items.map((row) => row.itemId))
      ).map((item) => [item.id, item]),
    );
    const rows = route.items.filter((row) => {
      const item = items.get(row.itemId);
      return (
        stop.shipmentIds.includes(row.shipmentId) &&
        item !== undefined &&
        item.status !== ItemStatus.EXCEPTION
      );
    });
    const notReady = rows.filter((row) => {
      const item = items.get(row.itemId)!;
      return (
        item.status !== ItemStatus.IN_TRANSIT ||
        item.currentLegId !== row.shipmentId
      );
    });
    if (rows.length === 0 || notReady.length > 0) {
      throw new ConflictException(
        `Every expected item of this stop of route ${route.routeNumber} must be IN_TRANSIT on its leg ` +
          `(scanned out of the last dock) before delivery; not ready: ` +
          (notReady.map((row) => items.get(row.itemId)!.itemCode).join(', ') ||
            'no expected item'),
      );
    }
    this.rabbit.assertConnected();

    // Handing over at the store is not a scan: no task is written for it. Like a pickup,
    // the stop is noted first and cleared after the last publish.
    const confirmedAt = stop.confirmPendingAt ?? new Date();
    await this.routesService.markConfirming(
      route.id,
      stop.locationId,
      stop.type,
      confirmedAt,
    );
    for (const row of rows) {
      await this.commitAction({
        action: DockEventType.MANUAL_DELIVERY,
        itemId: row.itemId,
        routeId: route.id,
        locationId: stop.locationId,
        legId: row.shipmentId,
        taskId: null,
        completedAt: confirmedAt,
        publishedTaskIds: [],
      });
    }
    await this.routesService.clearConfirming(
      route.id,
      stop.locationId,
      stop.type,
    );
    return { completed: [], pending: [] };
  }

  /**
   * What the tasks of one route at one Location say about its stops
   * (`RoutesService.applyHandled`): the items whose scan and photo are both COMPLETED
   * (not closed by "mark missing"), outbound for a PICKUP stop and inbound for a DROPOFF
   * stop, and the items marked missing there. A missing task resolved by "found" no longer
   * counts as missing; when the item was missing on arrival it counts as dropped off.
   */
  async stopProgress(
    routeId: string,
    locationId: string,
  ): Promise<StopProgress> {
    const tasks = await this.dockTaskModel
      .find({ routeId, locationId, deletedAt: null })
      .lean<DockTask[]>();
    const completed = (task: DockTask) =>
      task.status === DockTaskStatus.COMPLETED &&
      task.metadata?.reason !== DockEventType.MISSING;
    const photoDone = new Set(
      tasks
        .filter((task) => task.type === DockTaskType.PHOTO && completed(task))
        .map((task) => task.itemId),
    );
    const scanned = (type: DockTaskType) =>
      new Set(
        tasks
          .filter(
            (task) =>
              task.type === type &&
              completed(task) &&
              photoDone.has(task.itemId),
          )
          .map((task) => task.itemId),
      );
    const missingTasks = tasks.filter(
      (task) =>
        task.type === DockTaskType.EXCEPTION &&
        task.errorCode === MISSING_ERROR_CODE,
    );
    const resolved = (task: DockTask) => task.metadata?.foundAt != null;
    return {
      pickedUp: scanned(DockTaskType.SCAN_OUTBOUND),
      droppedOff: new Set([
        ...scanned(DockTaskType.SCAN_INBOUND),
        ...missingTasks
          .filter((task) => resolved(task) && task.inboundLegId != null)
          .map((task) => task.itemId),
      ]),
      missing: new Set(
        missingTasks
          .filter((task) => !resolved(task))
          .map((task) => task.itemId),
      ),
    };
  }

  /** The non-deleted tasks of one route at one Location, every status, oldest first. */
  async findTasks(
    query: ListDockTasksQueryDto,
    user: AuthenticatedUser,
  ): Promise<DockTaskRow[]> {
    assertDock(user, query.locationId);
    const route = await this.routesService.findById(query.routeId);
    const tasks = await this.dockTaskModel
      .find({
        routeId: route.id,
        locationId: query.locationId,
        deletedAt: null,
      })
      .sort({ createdAt: 1, id: 1 })
      .lean<DockTask[]>();
    const codeOf = await this.shipmentsService.findCodesByIds([
      ...new Set(tasks.map((task) => task.shipmentId)),
    ]);
    const items = new Map(
      (
        await this.itemsService.findByIds([
          ...new Set(tasks.map((task) => task.itemId)),
        ])
      ).map((item) => [item.id, item]),
    );
    return tasks.map((task) => {
      const item = items.get(task.itemId);
      return {
        task,
        itemCode: item?.itemCode ?? null,
        barcode: item?.barcode ?? null,
        shipmentCode: codeOf.get(task.shipmentId) ?? null,
        description: item?.description ?? null,
        itemUnit: item?.itemUnit ?? null,
        weight: item?.weight ?? null,
        weightUnit: item?.weightUnit ?? null,
      };
    });
  }

  /**
   * The numbers of one dock over the last `days` UTC days: the scans per day, how long its
   * stops were worked on, and the items lost there. Reads only; nothing is written.
   */
  async stats(
    query: DockStatsQueryDto,
    user: AuthenticatedUser,
  ): Promise<DockStatsResponse> {
    assertDock(user, query.locationId);
    const now = new Date();
    const since = startOfWindow(query.days, now);
    const [daily, handling, losses] = await Promise.all([
      this.scansPerDay(query.locationId, query.days, since, now),
      this.handlingTime(query.locationId, since),
      this.losses(query.locationId, since),
    ]);
    return {
      locationId: query.locationId,
      days: query.days,
      daily,
      handling,
      losses,
    };
  }

  /** Completed scans per UTC day. The scan of a pair closed by "mark missing" is not a scan. */
  private async scansPerDay(
    locationId: string,
    days: number,
    since: Date,
    now: Date,
  ): Promise<DockStatsResponse['daily']> {
    const rows = await this.dockTaskModel.aggregate<{
      _id: { day: string; type: DockTaskType };
      count: number;
    }>([
      {
        $match: {
          locationId,
          deletedAt: null,
          status: DockTaskStatus.COMPLETED,
          type: {
            $in: [DockTaskType.SCAN_INBOUND, DockTaskType.SCAN_OUTBOUND],
          },
          completedAt: { $gte: since },
          'metadata.reason': { $ne: DockEventType.MISSING },
        },
      },
      {
        $group: {
          _id: {
            day: {
              $dateToString: {
                format: '%Y-%m-%d',
                date: '$completedAt',
                timezone: 'UTC',
              },
            },
            type: '$type',
          },
          count: { $sum: 1 },
        },
      },
    ]);
    const countOf = (day: string, type: DockTaskType) =>
      rows.find((row) => row._id.day === day && row._id.type === type)?.count ??
      0;
    return lastDays(days, now).map((date) => ({
      date,
      scannedIn: countOf(date, DockTaskType.SCAN_INBOUND),
      scannedOut: countOf(date, DockTaskType.SCAN_OUTBOUND),
    }));
  }

  /** Minutes from PROCESSING to COMPLETED of the stops of this dock completed since `since`. */
  private async handlingTime(
    locationId: string,
    since: Date,
  ): Promise<DockStatsResponse['handling']> {
    const stops = await this.routesService.completedStopsAt(locationId, since);
    const minutes = stops
      .filter((stop) => {
        const completedAt = stopCompletedAt(stop.statusChangeLog);
        return completedAt !== null && completedAt >= since;
      })
      .map((stop) => stopMinutes(stop.statusChangeLog))
      .filter((value): value is number => value !== null);
    const summary = summarizeMinutes(minutes);
    return {
      stops: summary.count,
      averageMinutes: summary.averageMinutes,
      longestMinutes: summary.longestMinutes,
    };
  }

  /**
   * Items marked missing at this dock since `since`, how many of them were found again, and
   * how many items are missing here now. An item is missing now when it is EXCEPTION and
   * this dock holds its latest loss, which a later loss elsewhere would replace.
   */
  private async losses(
    locationId: string,
    since: Date,
  ): Promise<DockStatsResponse['losses']> {
    const missingHere = {
      locationId,
      type: DockTaskType.EXCEPTION,
      errorCode: MISSING_ERROR_CODE,
      deletedAt: null,
    };
    const [missing, found, unresolved] = await Promise.all([
      this.dockTaskModel.countDocuments({
        ...missingHere,
        createdAt: { $gte: since },
      }),
      this.dockTaskModel.countDocuments({
        ...missingHere,
        createdAt: { $gte: since },
        'metadata.foundAt': { $exists: true },
      }),
      this.dockTaskModel
        .find({ ...missingHere, 'metadata.foundAt': { $exists: false } })
        .lean<DockTask[]>(),
    ]);
    const items = await this.itemsService.findByIds(
      unresolved.map((task) => task.itemId),
    );
    const lost = new Set(
      items
        .filter((item) => item.status === ItemStatus.EXCEPTION)
        .map((item) => item.id),
    );
    let stillMissing = 0;
    for (const task of unresolved) {
      if (
        lost.has(task.itemId) &&
        (await this.latestLoss(task.itemId))?.id === task.id
      ) {
        stillMissing += 1;
      }
    }
    return { missing, found, stillMissing };
  }

  /**
   * The end of a scan or a photo request: when both tasks of the pair are COMPLETED, the
   * action is complete, so the next pair is created and `dock.item.handled` is published.
   * While one of them is still PENDING nothing happens. Two requests that finish the two
   * tasks at the same moment may both commit; the next pair is created once and the
   * consumer writes the same values twice, so that is harmless.
   */
  private async finish(task: DockTask): Promise<DockActionResult> {
    const created = await this.commitIfPairComplete(task);
    return { completed: [task], pending: created };
  }

  private async commitIfPairComplete(task: DockTask): Promise<DockTask[]> {
    const complete = await this.completeActionOfPair(task);
    return complete ? this.commitAction(complete) : [];
  }

  /**
   * The action that a scan task and its photo task complete together, with its completion
   * time (the later of the two); `null` while one of them is not COMPLETED.
   */
  private async completeActionOfPair(
    task: DockTask,
  ): Promise<CompleteAction | null> {
    // A scan task and its photo task: same item, route, Location and leg. The leg tells
    // the scan-in of one leg from the scan-out of the next when both are on one route.
    const key = {
      itemId: task.itemId,
      routeId: task.routeId,
      locationId: task.locationId,
      shipmentId: task.shipmentId,
      // A pair closed by "mark missing" is a different pair from a new one after "found".
      'metadata.reason': { $ne: DockEventType.MISSING },
      deletedAt: null,
    };
    const isPhoto = task.type === DockTaskType.PHOTO;
    const scan = isPhoto
      ? await this.dockTaskModel
          .findOne({ ...key, type: { $in: SCAN_TYPES } })
          .lean<DockTask>()
      : task;
    const photo = isPhoto
      ? task
      : await this.dockTaskModel
          .findOne({ ...key, type: DockTaskType.PHOTO })
          .lean<DockTask>();
    // A pair closed by "mark missing" is COMPLETED too, but its item is missing.
    const complete = [scan, photo].every(
      (entry) =>
        entry?.status === DockTaskStatus.COMPLETED &&
        entry.metadata?.reason !== DockEventType.MISSING,
    );
    if (!scan || !photo || !complete) {
      return null;
    }
    const inbound = scan.type === DockTaskType.SCAN_INBOUND;
    const completedAt = new Date(
      Math.max(
        (scan.completedAt ?? new Date()).getTime(),
        (photo.completedAt ?? new Date()).getTime(),
      ),
    );
    return {
      action: inbound
        ? DockEventType.SCAN_INBOUND
        : DockEventType.SCAN_OUTBOUND,
      itemId: scan.itemId,
      routeId: scan.routeId,
      locationId: scan.locationId,
      legId:
        (inbound ? scan.inboundLegId : scan.outboundLegId) ?? scan.shipmentId,
      taskId: scan.id,
      completedAt,
      publishedTaskIds: [scan.id, photo.id],
    };
  }

  /**
   * What every complete action goes through, pickup and delivery included: create the next
   * pair of tasks (§5) and publish `dock.item.handled`. Returns the tasks it created. A
   * failed publish is a `503` the caller sees; repeating the request publishes again.
   * After the broker confirmed the message the deciding tasks get `publishedAt`; without
   * it, `republishUnpublished()` runs this again after a crash (it is safe to repeat).
   */
  private async commitAction(complete: CompleteAction): Promise<DockTask[]> {
    const next = await this.nextTask(complete);
    const created = next ? await this.createPairIfAbsent(next) : [];
    try {
      await this.rabbit.publishEvent(ROUTING_KEYS.itemHandled, {
        action: complete.action,
        taskId: complete.taskId,
        itemId: complete.itemId,
        routeId: complete.routeId,
        locationId: complete.locationId,
        legId: complete.legId,
        completedAt: complete.completedAt.toISOString(),
      });
    } catch (error) {
      throw new ServiceUnavailableException(
        `The ${complete.action} of item ${complete.itemId} was not published (${(error as Error).message}); try again`,
      );
    }
    if (complete.publishedTaskIds.length > 0) {
      await this.dockTaskModel.updateMany(
        { id: { $in: complete.publishedTaskIds } },
        { $set: { publishedAt: new Date() } },
      );
    }
    return created;
  }

  /** After the broker is connected at startup, publish what a crash left unpublished. */
  async onApplicationBootstrap(): Promise<void> {
    if (this.rabbit.isConnected()) {
      await this.republishUnpublished();
    }
  }

  /**
   * Publishes again every action that was completed but never published, e.g. because the
   * API stopped between writing the task and publishing. The tasks themselves say what is
   * owed: a COMPLETED scan with its photo, or an EXCEPTION task, whose `publishedAt` is
   * `null`, completed more than `REPUBLISH_AFTER_MS` ago (a request still running is left
   * alone). A pickup or delivery at a store has no task; its stop is noted instead
   * (`confirmPendingAt`). Everything here is safe to repeat: `commitAction` creates the
   * next tasks only when they are missing, and the consumer ignores a repeated action.
   * It runs at startup. A failure is logged and left for the next start; nothing is thrown.
   * Returns how many actions were published.
   */
  async republishUnpublished(): Promise<number> {
    const before = new Date(Date.now() - REPUBLISH_AFTER_MS);
    let published = 0;
    try {
      const unpublished = {
        publishedAt: { $type: 'null' },
        status: DockTaskStatus.COMPLETED,
        deletedAt: null,
      };
      // A scan closed by "mark missing" is not an action of its own: its EXCEPTION task is.
      const scans = await this.dockTaskModel
        .find({
          ...unpublished,
          type: { $in: SCAN_TYPES },
          'metadata.reason': { $ne: DockEventType.MISSING },
        })
        .sort({ completedAt: 1, _id: 1 })
        .lean<DockTask[]>();
      const exceptions = await this.dockTaskModel
        .find({ ...unpublished, type: DockTaskType.EXCEPTION })
        .sort({ completedAt: 1, _id: 1 })
        .lean<DockTask[]>();
      const owed = [...scans, ...exceptions];
      for (const task of owed) {
        const complete =
          task.type === DockTaskType.EXCEPTION
            ? this.completeActionOfException(task)
            : await this.completeActionOfPair(task);
        if (!complete || complete.completedAt >= before) {
          continue;
        }
        await this.commitAction(complete);
        published += 1;
      }
      published += await this.republishConfirmations(before);
    } catch (error) {
      this.logger.warn(
        `Republishing stopped after ${published} action(s): ${(error as Error).message}`,
      );
    }
    if (published > 0) {
      this.logger.log(
        `Republished ${published} dock action(s) left unpublished.`,
      );
    }
    return published;
  }

  /** The latest MISSING task of an item, whichever route and stop it is on; `null` when none. */
  private latestLoss(itemId: string): Promise<DockTask | null> {
    return this.dockTaskModel
      .findOne({
        itemId,
        type: DockTaskType.EXCEPTION,
        errorCode: MISSING_ERROR_CODE,
        deletedAt: null,
      })
      .sort({ createdAt: -1, _id: -1 })
      .lean<DockTask>();
  }

  /**
   * Whether a MISSING or FOUND message still describes the item: its task is the item's
   * latest loss, and it is open for MISSING and resolved for FOUND. A message that ran
   * before, and runs again after the item changed, would otherwise lose or find the item
   * again. The other actions are never stale.
   */
  async isCurrentLoss(event: ItemActionEvent): Promise<boolean> {
    if (
      event.action !== DockEventType.MISSING &&
      event.action !== DockEventType.FOUND
    ) {
      return true;
    }
    const latest = await this.latestLoss(event.itemId);
    if (!latest || latest.id !== event.taskId) {
      return false;
    }
    const resolved = latest.metadata?.foundAt != null;
    return event.action === DockEventType.FOUND ? resolved : !resolved;
  }

  /** The MISSING or FOUND action that an EXCEPTION task decided. */
  private completeActionOfException(task: DockTask): CompleteAction {
    const foundAt = task.metadata?.foundAt as Date | undefined;
    return {
      action: foundAt ? DockEventType.FOUND : DockEventType.MISSING,
      itemId: task.itemId,
      routeId: task.routeId,
      locationId: task.locationId,
      legId: task.inboundLegId ?? task.outboundLegId ?? task.shipmentId,
      taskId: task.id,
      ...(foundAt && { arrived: task.inboundLegId != null }),
      completedAt: foundAt ?? task.completedAt ?? task.createdAt,
      publishedTaskIds: [task.id],
    };
  }

  /**
   * Confirms the store stops whose pickup or delivery was noted but never finished, the same
   * way the request does. An item that is past the action is left out by that check; a stop
   * with nothing left to publish has its note cleared.
   */
  private async republishConfirmations(before: Date): Promise<number> {
    let published = 0;
    for (const route of await this.routesService.findPendingConfirmations(
      before,
    )) {
      for (const stop of route.stops) {
        if (!stop.confirmPendingAt || stop.confirmPendingAt >= before) {
          continue;
        }
        try {
          await (stop.type === DeliveryPointType.PICKUP
            ? this.confirmPickup(route, stop)
            : this.confirmDelivery(route, stop));
          published += 1;
        } catch (error) {
          if (!(error instanceof ConflictException)) {
            throw error;
          }
          // Nothing is left to confirm at this stop: the events were handled.
          await this.routesService.clearConfirming(
            route.id,
            stop.locationId,
            stop.type,
          );
        }
      }
    }
    return published;
  }

  /** §5: the scan task that follows a handled action; `null` when none does. */
  private async nextTask(complete: CompleteAction): Promise<NewTask | null> {
    const { action, itemId, legId } = complete;
    if (action === DockEventType.FOUND && !complete.arrived) {
      // Missing as it was about to leave: the same leg leaves again, with a new pair.
      return {
        type: DockTaskType.SCAN_OUTBOUND,
        itemId,
        shipmentId: legId,
        routeId: complete.routeId,
        locationId: complete.locationId,
        inboundLegId: null,
        outboundLegId: legId,
      };
    }
    // Found as it was arriving counts as scanned in: the next leg's scan-out follows.
    if (
      action === DockEventType.SCAN_INBOUND ||
      action === DockEventType.FOUND
    ) {
      const nextLegId = await this.shipmentsService.nextLegOf(legId);
      const nextRoute =
        nextLegId &&
        (await this.routesService.findForShipments([nextLegId]))[0];
      if (!nextLegId || !nextRoute) {
        return null;
      }
      return {
        type: DockTaskType.SCAN_OUTBOUND,
        itemId,
        shipmentId: nextLegId,
        routeId: nextRoute.id,
        locationId: complete.locationId,
        inboundLegId: null,
        outboundLegId: nextLegId,
      };
    }
    if (
      action === DockEventType.MANUAL_PICKUP ||
      action === DockEventType.SCAN_OUTBOUND
    ) {
      // The leg's second point: the DROPOFF stop that carries the leg.
      const route = await this.routesService.findById(complete.routeId);
      const destination = route.stops.find(
        (stop) =>
          stop.type === DeliveryPointType.DROPOFF &&
          stop.shipmentIds.includes(legId),
      );
      if (!destination) {
        throw new Error(
          `Leg ${legId} has no DROPOFF stop on route ${route.id}`,
        );
      }
      const location = await this.locationsService.findById(
        destination.locationId,
      );
      if (location.type === LocationType.STORE) {
        return null;
      }
      return {
        type: DockTaskType.SCAN_INBOUND,
        itemId,
        shipmentId: legId,
        routeId: route.id,
        locationId: destination.locationId,
        inboundLegId: legId,
        outboundLegId: null,
      };
    }
    return null;
  }

  /**
   * Inserts the scan task and its PHOTO task, both PENDING. A task that already exists for
   * the same item, route, Location, leg and type, in any status, is not created again.
   */
  private async createPairIfAbsent(scan: NewTask): Promise<DockTask[]> {
    const created: DockTask[] = [];
    for (const type of [scan.type, DockTaskType.PHOTO]) {
      const exists = await this.hasTask({
        itemId: scan.itemId,
        routeId: scan.routeId,
        locationId: scan.locationId,
        shipmentId: scan.shipmentId,
        type,
      });
      if (!exists) {
        created.push(
          await this.createTask({
            ...scan,
            type,
            status: DockTaskStatus.PENDING,
          }),
        );
      }
    }
    return created;
  }

  private async createTask(fields: NewTask): Promise<DockTask> {
    const taskNumber = await this.metadataService.nextBusinessCode(
      BusinessCodeType.DOCK_TASK,
      new Date(),
    );
    const task = await this.dockTaskModel.create({ ...fields, taskNumber });
    return task.toObject();
  }

  private async hasTask(filter: {
    itemId: string;
    routeId: string;
    locationId: string;
    shipmentId: string;
    type: DockTaskType;
  }): Promise<boolean> {
    // A task closed by "mark missing" does not count: after "found" the pair is made again.
    return (
      (await this.dockTaskModel.exists({
        ...filter,
        'metadata.reason': { $ne: DockEventType.MISSING },
        deletedAt: null,
      })) !== null
    );
  }

  /** Completes a task only if it is still PENDING; `null` otherwise. */
  private completePending(
    id: string,
    changes: Record<string, unknown>,
  ): Promise<DockTask | null> {
    return this.dockTaskModel
      .findOneAndUpdate(
        { id, status: DockTaskStatus.PENDING, deletedAt: null },
        { $set: { ...changes, status: DockTaskStatus.COMPLETED } },
        { new: true, runValidators: true },
      )
      .lean<DockTask>();
  }

  /** A non-deleted task of one of these types; `404` when there is none. */
  private async findTask(id: string, types: DockTaskType[]): Promise<DockTask> {
    const task = await this.dockTaskModel
      .findOne({ id, type: { $in: types }, deletedAt: null })
      .lean<DockTask>();
    if (!task) {
      throw new NotFoundException(`No ${types.join(' or ')} task ${id}`);
    }
    return task;
  }

  /**
   * The file goes to `<POD_DIR>/<locationId>/<yyyy-MM>/<dd>/<taskId>.<ext>`, the day being
   * the UTC day of `completedAt`.
   */
  private async savePhoto(
    task: DockTask,
    extension: string,
    content: Buffer,
    completedAt: Date,
  ): Promise<string> {
    const day = completedAt.toISOString().slice(0, 10);
    const folder = join(
      this.podDir,
      task.locationId,
      day.slice(0, 7),
      day.slice(8, 10),
    );
    await mkdir(folder, { recursive: true });
    const path = join(folder, `${task.id}.${extension}`);
    await writeFile(path, content);
    return path;
  }

  /**
   * §4.6: the picture of a COMPLETED PHOTO task. The user must be allowed at the task's
   * dock. The stored path must lie inside `POD_DIR`, so a changed `podPath` cannot read
   * another file.
   */
  async readPhoto(
    taskId: string,
    user: AuthenticatedUser,
  ): Promise<{ content: Buffer; contentType: string }> {
    const task = await this.findTask(taskId, [DockTaskType.PHOTO]);
    assertDock(user, task.locationId);
    const podPath = (task.metadata as { podPath?: string } | undefined)
      ?.podPath;
    const root = resolve(this.podDir) + sep;
    if (
      task.status !== DockTaskStatus.COMPLETED ||
      !podPath ||
      !resolve(podPath).startsWith(root)
    ) {
      throw new NotFoundException(`Task ${taskId} has no stored photo`);
    }
    try {
      const content = await readFile(resolve(podPath));
      const isPng = podPath.toLowerCase().endsWith('.png');
      return { content, contentType: isPng ? 'image/png' : 'image/jpeg' };
    } catch {
      throw new NotFoundException(
        `The photo file of task ${taskId} is missing`,
      );
    }
  }
}

/** A JPEG or PNG photo, checked by its type and its first bytes. */
function photoExtension(photo: UploadedPhoto | undefined): string {
  if (!photo) {
    throw new BadRequestException(
      'photo is required: an image/jpeg or image/png file',
    );
  }
  const accepted = PHOTO_TYPES[photo.mimetype];
  const matches = accepted?.signature.every(
    (byte, index) => photo.buffer[index] === byte,
  );
  if (!accepted || !matches) {
    throw new BadRequestException(
      'photo must be an image/jpeg or image/png file',
    );
  }
  return accepted.extension;
}
