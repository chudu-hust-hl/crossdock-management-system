import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { mkdir, rm, writeFile } from 'fs/promises';
import { Model } from 'mongoose';
import { join } from 'path';
import { BusinessCodeType } from '../../common/enums/business-code-type.enum';
import { AppConfig } from '../../config/configuration';
import { ItemStatus } from '../items/enums/item-status.enum';
import { ItemsService } from '../items/items.service';
import { LocationType } from '../locations/enums/location-type.enum';
import { LocationsService } from '../locations/locations.service';
import { DockEventType } from '../messaging/dock-event-type.enum';
import {
  MISSING_ERROR_CODE,
  ROUTING_KEYS,
} from '../messaging/messaging.constants';
import { RabbitMqService } from '../messaging/rabbitmq.service';
import { MetadataService } from '../metadata/metadata.service';
import { RouteStatus } from '../routes/enums/route-status.enum';
import { routeEnds } from '../routes/route-ends';
import { RoutesService } from '../routes/routes.service';
import { ShipmentsService } from '../shipments/shipments.service';
import { AuthenticatedUser } from '../users/users.service';
import { AssignBarcodeDto } from './dto/assign-barcode.dto';
import { ListDockTasksQueryDto } from './dto/list-dock-tasks-query.dto';
import { MarkMissingDto } from './dto/mark-missing.dto';
import { PhotoDto, UploadedPhoto } from './dto/photo.dto';
import { RouteActionDto } from './dto/route-action.dto';
import { ScanDto } from './dto/scan.dto';
import { DockTaskStatus } from './enums/dock-task-status.enum';
import { DockTaskType } from './enums/dock-task-type.enum';
import { DockTask } from './schemas/dock-task.schema';

/** The tasks a dock action completed. `pending` stays empty: the queue creates the next tasks. */
export interface DockActionResult {
  completed: DockTask[];
  pending: DockTask[];
}

/** A task of the dock screen, with the item as the route snapshot shows it. */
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
      | 'committedAt'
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
  /** The tasks to mark committed once the event is published. */
  tasks: DockTask[];
}

/** Accepted photo types: the file extension and the first bytes of such a file. */
const PHOTO_TYPES: Record<string, { extension: string; signature: number[] }> =
  {
    'image/jpeg': { extension: 'jpg', signature: [0xff, 0xd8, 0xff] },
    'image/png': { extension: 'png', signature: [0x89, 0x50, 0x4e, 0x47] },
  };

const SCAN_TYPES = [DockTaskType.SCAN_INBOUND, DockTaskType.SCAN_OUTBOUND];

/**
 * The dock actions of docs/scanning-flows.md §4. A request only completes tasks (or, for
 * the manual actions, writes COMPLETED ones) and publishes `dock.task.completed`. The one
 * handler `handleCompleted()` then decides whether the action is complete, creates the
 * next scan and photo tasks, and publishes `dock.item.handled`. The item, the route and
 * the shipments are updated by their own modules, further down the queue chain.
 */
@Injectable()
export class DockTasksService {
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

  /** §4.1: the truck has taken every expected item of a PLANNED store–dock route. */
  async confirmPickup(dto: RouteActionDto): Promise<DockActionResult> {
    const route = await this.routesService.findById(dto.routeId);
    if (route.status !== RouteStatus.PLANNED) {
      throw new ConflictException(
        `Route ${route.routeNumber} is ${route.status}; only a PLANNED route can be picked up`,
      );
    }
    const { origin } = routeEnds(route);
    await this.assertLocationType(
      origin.locationId,
      LocationType.STORE,
      `Route ${route.routeNumber} does not start at a store; pickup is confirmed on a store–dock route`,
    );
    const items = new Map(
      (
        await this.itemsService.findByIds(route.items.map((row) => row.itemId))
      ).map((item) => [item.id, item]),
    );
    const rows = route.items.filter(
      (row) => items.get(row.itemId)?.status === ItemStatus.CREATED,
    );
    if (rows.length === 0) {
      throw new ConflictException(
        `Route ${route.routeNumber} has no item left to pick up`,
      );
    }
    this.rabbit.assertConnected();

    // Leaving the store is not a scan: no task is written for it. The action is complete
    // at once, so the next pair (scan-in and photo at the dock) is created here.
    const result: DockActionResult = { completed: [], pending: [] };
    for (const row of rows) {
      result.pending.push(
        ...(await this.commitAction({
          action: DockEventType.MANUAL_PICKUP,
          itemId: row.itemId,
          routeId: route.id,
          locationId: origin.locationId,
          legId: row.shipmentId,
          taskId: null,
          tasks: [],
        })),
      );
    }
    return result;
  }

  /**
   * §4.2: the first inbound assigns `B-<nnnn>-<MMYY>` once. A later call returns the
   * same code and writes nothing. Outbound and a later inbound do not assign.
   */
  async assignBarcode(dto: AssignBarcodeDto): Promise<string> {
    const task = await this.findTask(dto.taskId, [DockTaskType.SCAN_INBOUND]);
    if (task.status !== DockTaskStatus.PENDING) {
      throw new NotFoundException(`No PENDING SCAN_INBOUND task ${dto.taskId}`);
    }
    const item = await this.itemsService.findById(task.itemId);
    if (item.barcode) {
      return item.barcode;
    }
    const barcode = await this.itemsService.assignBarcode(item.id);
    await this.routesService.setItemBarcode(item.id, barcode);
    return barcode;
  }

  /**
   * §4.2 and §4.3: the scan task is completed with the barcode of its own item. The
   * item changes only when the photo task of the same item is completed too.
   */
  async scan(dto: ScanDto, user: AuthenticatedUser): Promise<DockActionResult> {
    const task = await this.findPendingTask(dto.taskId, SCAN_TYPES);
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

    const completed = await this.completePending(task.id, {
      performedBy: user.id,
      completedAt: new Date(),
    });
    if (!completed) {
      throw new ConflictException(`Task ${task.id} is already completed`);
    }
    await this.publishCompleted([completed]);
    return { completed: [completed], pending: [] };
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
    const task = await this.findPendingTask(dto.taskId, [DockTaskType.PHOTO]);
    this.rabbit.assertConnected();

    const podPath = await this.savePhoto(task.id, extension, photo!.buffer);
    let completed: DockTask | null;
    try {
      completed = await this.completePending(task.id, {
        performedBy: user.id,
        completedAt: new Date(),
        'metadata.podPath': podPath,
      });
    } catch (error) {
      await rm(podPath, { force: true });
      throw error;
    }
    if (!completed) {
      await rm(podPath, { force: true });
      throw new ConflictException(`Task ${task.id} is already completed`);
    }
    await this.publishCompleted([completed]);
    return { completed: [completed], pending: [] };
  }

  /** §4.4: one expected item is missing at one stop, so the others can go on. */
  async markMissing(
    dto: MarkMissingDto,
    user: AuthenticatedUser,
  ): Promise<DockActionResult> {
    const route = await this.routesService.findById(dto.routeId);
    if (!route.stops.some((stop) => stop.locationId === dto.locationId)) {
      throw new NotFoundException(
        `Location ${dto.locationId} is not a stop of route ${route.routeNumber}`,
      );
    }
    const row = route.items.find((entry) => entry.itemId === dto.itemId);
    if (!row) {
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
    // Without an open scan task, the stop decides which way the item was going.
    const atDestination =
      routeEnds(route).destination.locationId === dto.locationId;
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
    // The open pair is closed here and counts as handled: it must not commit later.
    for (const task of open) {
      const closed = await this.completePending(task.id, {
        performedBy: user.id,
        completedAt: now,
        committedAt: now,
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
    await this.publishCompleted([missing]);
    return result;
  }

  /** §4.5: every expected item of a dock–store route was handed over at the store. */
  async confirmDelivery(dto: RouteActionDto): Promise<DockActionResult> {
    const route = await this.routesService.findById(dto.routeId);
    const { destination } = routeEnds(route);
    await this.assertLocationType(
      destination.locationId,
      LocationType.STORE,
      `Route ${route.routeNumber} does not end at a store; delivery is confirmed on a dock–store route`,
    );
    const items = new Map(
      (
        await this.itemsService.findByIds(route.items.map((row) => row.itemId))
      ).map((item) => [item.id, item]),
    );
    const rows = route.items.filter((row) => {
      const item = items.get(row.itemId);
      return item !== undefined && item.status !== ItemStatus.EXCEPTION;
    });
    const notReady = rows.filter((row) => {
      const item = items.get(row.itemId)!;
      return (
        item.status !== ItemStatus.IN_TRANSIT ||
        item.currentShipmentId !== row.shipmentId
      );
    });
    if (rows.length === 0 || notReady.length > 0) {
      throw new ConflictException(
        `Every expected item of route ${route.routeNumber} must be IN_TRANSIT on this leg ` +
          `(scanned out of the last dock) before delivery; not ready: ` +
          (notReady.map((row) => row.itemCode).join(', ') ||
            'no expected item'),
      );
    }
    this.rabbit.assertConnected();

    // Handing over at the store is not a scan: no task is written for it.
    for (const row of rows) {
      await this.commitAction({
        action: DockEventType.MANUAL_DELIVERY,
        itemId: row.itemId,
        routeId: route.id,
        locationId: destination.locationId,
        legId: row.shipmentId,
        taskId: null,
        tasks: [],
      });
    }
    return { completed: [], pending: [] };
  }

  /** The non-deleted tasks of one route at one Location, oldest first. */
  async findTasks(query: ListDockTasksQueryDto): Promise<DockTaskRow[]> {
    const route = await this.routesService.findById(query.routeId);
    const tasks = await this.dockTaskModel
      .find({
        routeId: route.id,
        locationId: query.locationId,
        status: query.status,
        deletedAt: null,
      })
      .sort({ createdAt: 1, id: 1 })
      .lean<DockTask[]>();
    const codeOf = await this.shipmentsService.findCodesByIds([
      ...new Set(tasks.map((task) => task.shipmentId)),
    ]);
    return tasks.map((task) => {
      const row =
        route.items.find(
          (entry) =>
            entry.itemId === task.itemId &&
            entry.shipmentId === task.shipmentId,
        ) ?? route.items.find((entry) => entry.itemId === task.itemId);
      return {
        task,
        itemCode: row?.itemCode ?? null,
        barcode: row?.barcode ?? null,
        shipmentCode: codeOf.get(task.shipmentId) ?? null,
        description: row?.description ?? null,
        itemUnit: row?.itemUnit ?? null,
        weight: row?.weight ?? null,
        weightUnit: row?.weightUnit ?? null,
      };
    });
  }

  /**
   * The one handler of a completed task (`dock.task.completed`), for every dock action.
   * It does nothing until the action is complete: a manual or EXCEPTION task is complete
   * alone, a scan task and its photo task only together. Then it creates the next scan
   * and photo tasks (§5), publishes `dock.item.handled`, and marks the tasks committed.
   * Running it again for the same task is safe: the next tasks are created once, and the
   * downstream writes set the same values.
   */
  async handleCompleted(taskId: string): Promise<void> {
    const task = await this.dockTaskModel
      .findOne({ id: taskId, deletedAt: null })
      .lean<DockTask>();
    if (!task || task.status !== DockTaskStatus.COMPLETED) {
      throw new Error(`Dock task ${taskId} is not a COMPLETED task`);
    }
    const complete = await this.completeActionOf(task);
    if (complete) {
      await this.commitAction(complete);
    }
  }

  /**
   * What every complete action goes through, the manual ones included: create the next
   * pair of tasks (§5), publish `dock.item.handled`, and mark the action's tasks
   * committed. Returns the tasks it created. A failed publish is an error the caller sees,
   * because a manual action has no task to publish again from.
   */
  private async commitAction(complete: CompleteAction): Promise<DockTask[]> {
    const rootId = await this.shipmentsService.rootIdOf(complete.legId);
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
        rootId,
      });
    } catch (error) {
      throw new ServiceUnavailableException(
        `The ${complete.action} of item ${complete.itemId} was not published (${(error as Error).message}); try again`,
      );
    }
    if (complete.tasks.length > 0) {
      await this.dockTaskModel.updateMany(
        { id: { $in: complete.tasks.map((entry) => entry.id) } },
        { $set: { committedAt: new Date() } },
      );
    }
    return created;
  }

  /**
   * Publishes `dock.task.completed` again for every COMPLETED task that no handler has
   * committed yet (the process stopped between the write and the publish). A task that
   * only waits for its pair is published too; its handler does nothing. Returns the count.
   */
  async republishUncommitted(): Promise<number> {
    const tasks = await this.dockTaskModel
      .find({
        status: DockTaskStatus.COMPLETED,
        committedAt: null,
        deletedAt: null,
      })
      .lean<DockTask[]>();
    await this.publishCompleted(tasks);
    return tasks.length;
  }

  /** The action this task completes; `null` while it still waits for the other task of its pair. */
  private async completeActionOf(
    task: DockTask,
  ): Promise<CompleteAction | null> {
    if (task.committedAt) {
      return null;
    }
    const base = {
      itemId: task.itemId,
      routeId: task.routeId,
      locationId: task.locationId,
    };
    if (
      task.type === DockTaskType.EXCEPTION &&
      task.errorCode === MISSING_ERROR_CODE
    ) {
      return {
        ...base,
        action: DockEventType.MISSING,
        legId: task.inboundLegId ?? task.outboundLegId ?? task.shipmentId,
        taskId: task.id,
        tasks: [task],
      };
    }
    if (task.type === DockTaskType.EXCEPTION) {
      return null;
    }
    // A scan task and its photo task: same item, route and Location.
    const key = { ...base, deletedAt: null };
    const scan =
      task.type === DockTaskType.PHOTO
        ? await this.dockTaskModel
            .findOne({ ...key, type: { $in: SCAN_TYPES } })
            .lean<DockTask>()
        : task;
    const photo =
      task.type === DockTaskType.PHOTO
        ? task
        : await this.dockTaskModel
            .findOne({ ...key, type: DockTaskType.PHOTO })
            .lean<DockTask>();
    if (
      !scan ||
      !photo ||
      scan.status !== DockTaskStatus.COMPLETED ||
      photo.status !== DockTaskStatus.COMPLETED ||
      scan.committedAt ||
      photo.committedAt
    ) {
      return null;
    }
    const inbound = scan.type === DockTaskType.SCAN_INBOUND;
    return {
      ...base,
      action: inbound
        ? DockEventType.SCAN_INBOUND
        : DockEventType.SCAN_OUTBOUND,
      legId:
        (inbound ? scan.inboundLegId : scan.outboundLegId) ?? scan.shipmentId,
      taskId: scan.id,
      tasks: [scan, photo],
    };
  }

  /** §5: the scan task that follows a handled action; `null` when none does. */
  private async nextTask(complete: CompleteAction): Promise<NewTask | null> {
    const { action, itemId, legId } = complete;
    if (action === DockEventType.SCAN_INBOUND) {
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
      const route = await this.routesService.findById(complete.routeId);
      const { destination } = routeEnds(route);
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
   * the same item, route, Location and type, in any status, is not created again.
   */
  private async createPairIfAbsent(scan: NewTask): Promise<DockTask[]> {
    const created: DockTask[] = [];
    for (const type of [scan.type, DockTaskType.PHOTO]) {
      const exists = await this.hasTask({
        itemId: scan.itemId,
        routeId: scan.routeId,
        locationId: scan.locationId,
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

  /** Publishes `dock.task.completed` for each task. The tasks are saved, so a failure is only logged. */
  private async publishCompleted(tasks: DockTask[]): Promise<void> {
    for (const task of tasks) {
      try {
        await this.rabbit.publishEvent(ROUTING_KEYS.taskCompleted, {
          taskId: task.id,
          itemId: task.itemId,
          routeId: task.routeId,
          locationId: task.locationId,
        });
      } catch (error) {
        this.logger.error(
          `Task ${task.id} was saved but its event was not published (${(error as Error).message}); ` +
            'the check at startup publishes it again.',
        );
      }
    }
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
    type: DockTaskType;
  }): Promise<boolean> {
    return (
      (await this.dockTaskModel.exists({ ...filter, deletedAt: null })) !== null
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

  /** A PENDING task of one of these types: `404` when unknown, `409` when already completed. */
  private async findPendingTask(
    id: string,
    types: DockTaskType[],
  ): Promise<DockTask> {
    const task = await this.findTask(id, types);
    if (task.status !== DockTaskStatus.PENDING) {
      throw new ConflictException(`Task ${id} is already ${task.status}`);
    }
    return task;
  }

  private async savePhoto(
    taskId: string,
    extension: string,
    content: Buffer,
  ): Promise<string> {
    await mkdir(this.podDir, { recursive: true });
    const path = join(this.podDir, `${taskId}.${extension}`);
    await writeFile(path, content);
    return path;
  }

  private async assertLocationType(
    locationId: string,
    type: LocationType,
    message: string,
  ): Promise<void> {
    const location = await this.locationsService.findById(locationId);
    if (location.type !== type) {
      throw new ConflictException(message);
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
