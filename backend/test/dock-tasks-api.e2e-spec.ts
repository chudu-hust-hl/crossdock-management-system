import {
  INestApplication,
  ServiceUnavailableException,
  ValidationPipe,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { existsSync } from 'fs';
import { rm } from 'fs/promises';
import { Model } from 'mongoose';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import { App } from 'supertest/types';
import { setStatus } from '../src/common/utils/status-log.util';
import { DeliveryPointStatus } from '../src/common/enums/delivery-point-status.enum';
import { generateUlid } from '../src/common/utils/ulid.util';
import { validationPipeOptions } from '../src/config/validation.config';
import { AuthModule } from '../src/modules/auth/auth.module';
import { DockTasksModule } from '../src/modules/dock-tasks/dock-tasks.module';
import { DockTasksService } from '../src/modules/dock-tasks/dock-tasks.service';
import { ItemHandledConsumer } from '../src/modules/dock-tasks/item-handled.consumer';
import {
  DockActionResponse,
  DockTaskRowResponse,
} from '../src/modules/dock-tasks/dto/dock-task-response.dto';
import { DockStatsResponse } from '../src/modules/dock-tasks/dto/dock-stats-response.dto';
import { ItemHistoryResponse } from '../src/modules/dock-tasks/dto/item-history-response.dto';
import { DockTaskType } from '../src/modules/dock-tasks/enums/dock-task-type.enum';
import { DockTask } from '../src/modules/dock-tasks/schemas/dock-task.schema';
import { Item } from '../src/modules/items/schemas/item.schema';
import { RabbitMqService } from '../src/modules/messaging/rabbitmq.service';
import { LocationType } from '../src/modules/locations/enums/location-type.enum';
import { Location } from '../src/modules/locations/schemas/location.schema';
import { Metadata } from '../src/modules/metadata/schemas/metadata.schema';
import { Route } from '../src/modules/routes/schemas/route.schema';
import { Province } from '../src/modules/routing/schemas/province.schema';
import { ShipmentResponse } from '../src/modules/shipments/dto/shipment-response.dto';
import { Shipment } from '../src/modules/shipments/schemas/shipment.schema';
import { ShipmentsModule } from '../src/modules/shipments/shipments.module';
import { UserRole } from '../src/modules/users/enums/user-role.enum';
import { assignDocks, bearer, tokenFor } from './utils/test-auth';
import { testDatabaseImports } from './utils/test-database';

// Integration test: requires MongoDB at MONGODB_URI, but no RabbitMQ. `RabbitMqService`
// is a fake that records the events; `drain()` hands each `dock.item.handled` to
// `ItemHandledConsumer`, as the real queue would.
const TEST_DB_NAME = 'cross_dock_management_test_dock_tasks_api';
const POD_DIR = join(tmpdir(), `cross-dock-pod-${generateUlid()}`);

// Set before the configuration is loaded; they take precedence over backend/.env.
process.env.RABBITMQ_URL = '';
process.env.POD_DIR = POD_DIR;
process.env.PRICING_BASE_FEE = '20000';
process.env.PRICING_FEE_PER_ITEM = '5000';
process.env.PRICING_FEE_PER_KG = '3000';

/** The first bytes of a JPEG file are enough for the type check. */
const PHOTO = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

function store(name: string, postalCode: string, province: string) {
  return {
    name,
    contactName: `${name} Contact`,
    address: { addressLine1: `1 ${name} Street`, postalCode, province },
  };
}

/** Store A (Hanoi) → Store B (Ho Chi Minh City): three legs, the middle one shared. */
function booking() {
  return {
    customerName: 'Cong ty TNHH ABC',
    pickup: {
      location: store('Store A', '100000', 'Hanoi'),
      appointment: {
        from: '2026-11-10T01:00:00.000Z',
        to: '2026-11-10T03:00:00.000Z',
      },
    },
    dropoff: {
      location: store('Store B', '700000', 'Ho Chi Minh City'),
      appointment: {
        from: '2026-11-12T06:00:00.000Z',
        to: '2026-11-12T10:00:00.000Z',
      },
    },
    items: [1, 2].map(() => ({
      itemUnit: 'BOX',
      weight: 1,
      weightUnit: 'KG',
    })),
  };
}

/** An event the fake broker recorded, waiting for its consumer. */
interface RecordedEvent {
  key: string;
  fields: Record<string, unknown>;
}

/** Records `publishEvent` calls instead of sending them; `down` makes every publish a 503. */
class FakeRabbit {
  down = false;
  queue: RecordedEvent[] = [];
  isConnected = jest.fn(() => !this.down);
  assertConnected = jest.fn(() => {
    if (this.down) {
      throw new ServiceUnavailableException('RabbitMQ is not reachable');
    }
  });
  publishEvent = jest.fn(
    (key: string, fields: Record<string, unknown>): Promise<void> => {
      if (this.down) {
        return Promise.reject(new Error('broker down'));
      }
      this.queue.push({ key, fields });
      return Promise.resolve();
    },
  );
  publish = jest.fn().mockResolvedValue(undefined);
  consume = jest.fn().mockResolvedValue(false);
  consumeBooking = jest.fn().mockResolvedValue(false);
  consumePlanning = jest.fn().mockResolvedValue(false);
}

describe('Dock actions and the item-handled consumer (integration)', () => {
  let app: INestApplication<App>;
  let moduleRef: TestingModule;
  let shipmentModel: Model<Shipment>;
  let routeModel: Model<Route>;
  let itemModel: Model<Item>;
  let dockTaskModel: Model<DockTask>;
  let locationModel: Model<Location>;
  let provinceModel: Model<Province>;
  let models: Model<unknown>[];
  let hanoiDockId: string;
  let hcmcDockId: string;
  let adminToken: string;
  let sysAdminToken: string;
  let managerToken: string;
  let operatorToken: string;
  let operatorId: string;
  let consumer: ItemHandledConsumer;
  /** Every message `drain()` has delivered, in order. */
  let delivered: Buffer[] = [];
  const rabbit = new FakeRabbit();

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ...testDatabaseImports(TEST_DB_NAME),
        AuthModule,
        ShipmentsModule,
        DockTasksModule,
      ],
    })
      .overrideProvider(RabbitMqService)
      .useValue(rabbit)
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(validationPipeOptions));
    await app.init();

    const get = <T>(type: new (...args: never[]) => T) =>
      moduleRef.get(type, { strict: false });
    consumer = get(ItemHandledConsumer);
    shipmentModel = moduleRef.get(getModelToken(Shipment.name));
    routeModel = moduleRef.get(getModelToken(Route.name));
    itemModel = moduleRef.get(getModelToken(Item.name));
    dockTaskModel = moduleRef.get(getModelToken(DockTask.name));
    locationModel = moduleRef.get(getModelToken(Location.name));
    provinceModel = moduleRef.get(getModelToken(Province.name));
    models = [
      Shipment,
      Location,
      Item,
      Metadata,
      Province,
      Route,
      DockTask,
    ].map((model) => moduleRef.get<Model<unknown>>(getModelToken(model.name)));
    await Promise.all(models.map((model) => model.init()));
    adminToken = await tokenFor(moduleRef, UserRole.ADMIN);
    sysAdminToken = await tokenFor(moduleRef, UserRole.SYS_ADMIN);
    managerToken = await tokenFor(moduleRef, UserRole.DOCK_MANAGER);
    operatorToken = await tokenFor(moduleRef, UserRole.DOCK_OPERATOR);
    operatorId = moduleRef
      .get(JwtService)
      .decode<{ sub: string }>(operatorToken).sub;
  });

  beforeEach(async () => {
    await Promise.all(models.map((model) => model.deleteMany({})));
    await rm(POD_DIR, { recursive: true, force: true });
    rabbit.down = false;
    rabbit.queue = [];
    delivered = [];
    rabbit.publishEvent.mockClear();
    await provinceModel.create([
      { id: '01', name: { local: 'Hà Nội', en: 'Hanoi', slug: 'ha-noi-01' } },
      {
        id: '79',
        name: {
          local: 'Hồ Chí Minh',
          en: 'Ho Chi Minh City',
          slug: 'ho-chi-minh-79',
        },
      },
    ]);
    const docks = await locationModel.create(
      ['Hanoi', 'Ho Chi Minh City'].map((province) => ({
        name: `${province} Cross-Dock`,
        type: LocationType.CROSS_DOCK,
        address: {
          addressLine1: '1 Dock Road',
          postalCode: '000000',
          province,
        },
      })),
    );
    [hanoiDockId, hcmcDockId] = docks.map((dock) => dock.toObject().id);
    // The manager and the operator of these tests work at both docks.
    await assignDocks(moduleRef, managerToken, hanoiDockId, hcmcDockId);
    await assignDocks(moduleRef, operatorToken, hanoiDockId, hcmcDockId);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await shipmentModel.db.dropDatabase();
    await app.close();
    await rm(POD_DIR, { recursive: true, force: true });
  });

  const http = () => request(app.getHttpServer());

  /** Hands each recorded event to the consumer until none is left. */
  async function drain(): Promise<void> {
    for (let round = 0; rabbit.queue.length > 0; round += 1) {
      if (round > 500) {
        throw new Error('The event chain does not end');
      }
      const { key, fields } = rabbit.queue.shift()!;
      if (key !== 'dock.item.handled') {
        throw new Error(`Unexpected routing key ${key}`);
      }
      const content = Buffer.from(
        JSON.stringify({
          eventId: generateUlid(),
          occurredAt: new Date().toISOString(),
          ...fields,
        }),
      );
      delivered.push(content);
      await consumer.handle(content);
    }
  }

  const keysQueued = () => rabbit.queue.map((event) => event.key);

  /** Books Store A → Store B and returns the root, its items and its three routes. */
  async function book() {
    const booked = (
      await http()
        .post('/shipments/book')
        .set('Authorization', bearer(adminToken))
        .send(booking())
        .expect(201)
    ).body as ShipmentResponse;
    const [leg1, leg2, leg3] = booked.childrenIds;
    const [box1, box2] = (
      await itemModel
        .find({ shipmentId: booked.id })
        .sort({ itemCode: 1 })
        .lean()
    ).map((item) => item.id);
    const routeOf = async (legId: string) =>
      (await routeModel.findOne({ shipmentIds: legId }).lean<Route>())!;
    return {
      root: booked,
      storeAId: booked.deliveryInfos[0].locationId,
      storeBId:
        booked.deliveryInfos[booked.deliveryInfos.length - 1].locationId,
      legs: { leg1, leg2, leg3 },
      box1,
      box2,
      pickupRoute: await routeOf(leg1),
      trunkRoute: await routeOf(leg2),
      dropoffRoute: await routeOf(leg3),
    };
  }
  type Booked = Awaited<ReturnType<typeof book>>;

  /** The body of `POST /dock-tasks/confirm` for the store stop of a pickup or a delivery. */
  const pickupBody = (b: Booked) => ({
    routeId: b.pickupRoute.id,
    locationId: b.storeAId,
    type: 'PICKUP',
  });
  const deliveryBody = (b: Booked) => ({
    routeId: b.dropoffRoute.id,
    locationId: b.storeBId,
    type: 'DROPOFF',
  });
  const logKeys = (doc: { statusChangeLog: Record<string, unknown>[] }) =>
    doc.statusChangeLog.map((entry) => Object.keys(entry)[0]);

  function post(path: string, token: string, body: object) {
    return http().post(path).set('Authorization', bearer(token)).send(body);
  }

  const assign = (taskId: string, token = operatorToken) =>
    post('/dock-tasks/barcode', token, { taskId });

  const scan = (taskId: string, barcode: string, token = operatorToken) =>
    post('/dock-tasks/scan', token, { taskId, barcode });

  function photo(taskId: string, file: Buffer | null = PHOTO) {
    const form = http()
      .post('/dock-tasks/photo')
      .set('Authorization', bearer(operatorToken))
      .field('taskId', taskId);
    return file
      ? form.attach('photo', file, {
          filename: 'item.jpg',
          contentType: 'image/jpeg',
        })
      : form;
  }

  /** The scan task and the photo task of one item at one stop. */
  async function pair(itemId: string, routeId: string, locationId: string) {
    const tasks = await dockTaskModel
      .find({ itemId, routeId, locationId, deletedAt: null })
      .lean<DockTask[]>();
    return {
      scan: tasks.find((task) => task.type !== DockTaskType.PHOTO)!,
      photo: tasks.find((task) => task.type === DockTaskType.PHOTO)!,
      count: tasks.length,
    };
  }

  /** Picks up route 1 and runs the chain: the scan-in pairs now wait at dock A'. */
  async function pickedUp(b: Booked) {
    await post('/dock-tasks/confirm', adminToken, pickupBody(b)).expect(201);
    await drain();
  }

  /** Assigns the item its barcode once its scan-in task exists. */
  async function labeled(
    itemId: string,
    routeId: string,
    locationId: string,
  ): Promise<string> {
    const { scan: task } = await pair(itemId, routeId, locationId);
    return (await assign(task.id).expect(200)).body.barcode as string;
  }

  /** Scan, then photo; runs the chain after the second call. */
  async function handle(
    itemId: string,
    routeId: string,
    locationId: string,
    barcode: string,
    order: 'scan-first' | 'photo-first' = 'scan-first',
  ) {
    const { scan: scanTask, photo: photoTask } = await pair(
      itemId,
      routeId,
      locationId,
    );
    if (order === 'scan-first') {
      await scan(scanTask.id, barcode).expect(201);
      await photo(photoTask.id).expect(201);
    } else {
      await photo(photoTask.id).expect(201);
      await scan(scanTask.id, barcode).expect(201);
    }
    await drain();
  }

  const routeNow = async (id: string) =>
    (await routeModel.findOne({ id }).lean<Route>())!;
  const shipmentNow = async (id: string) =>
    (await shipmentModel.findOne({ id }).lean<Shipment>())!;
  const itemNow = async (id: string) =>
    (await itemModel.findOne({ id }).lean<Item>())!;
  const stopStatuses = (route: Route) => route.stops.map((stop) => stop.status);

  it('follows the worked example: one item does not finish a shared route; a missing item does', async () => {
    const b = await book();

    // Confirm pickup at store A: leaving the store writes no task for the pickup itself.
    // The request creates the scan and photo pair of each item at dock A'.
    const pickup = (
      await post('/dock-tasks/confirm', sysAdminToken, pickupBody(b)).expect(
        201,
      )
    ).body as DockActionResponse;
    expect(pickup.completedTasks).toEqual([]);
    expect(pickup.pendingTasks.map((task) => task.type).sort()).toEqual([
      'PHOTO',
      'PHOTO',
      'SCAN_INBOUND',
      'SCAN_INBOUND',
    ]);
    expect(
      pickup.pendingTasks.every((task) => task.locationId === hanoiDockId),
    ).toBe(true);
    expect(await dockTaskModel.countDocuments()).toBe(4);
    expect(await dockTaskModel.countDocuments({ status: 'COMPLETED' })).toBe(0);
    expect(keysQueued()).toEqual(['dock.item.handled', 'dock.item.handled']);
    expect((await itemNow(b.box1)).status).toBe('CREATED');
    expect((await routeNow(b.pickupRoute.id)).status).toBe('PLANNED');

    await drain();
    // The queue updated item, route, legs and root.
    for (const box of [b.box1, b.box2]) {
      const inbound = await pair(box, b.pickupRoute.id, hanoiDockId);
      expect(inbound.scan).toMatchObject({
        type: 'SCAN_INBOUND',
        status: 'PENDING',
        inboundLegId: b.legs.leg1,
        outboundLegId: null,
      });
      expect(inbound.photo).toMatchObject({
        type: 'PHOTO',
        status: 'PENDING',
        inboundLegId: b.legs.leg1,
      });
      expect((await itemNow(box)).status).toBe('IN_TRANSIT');
    }
    expect(await routeNow(b.pickupRoute.id)).toMatchObject({
      status: 'IN_PROGRESS',
      stops: [
        expect.objectContaining({ status: 'COMPLETED' }),
        expect.objectContaining({ status: 'PENDING' }),
      ],
    });
    expect((await shipmentNow(b.legs.leg1)).status).toBe('IN_TRANSIT');
    expect((await shipmentNow(b.root.id)).status).toBe('IN_TRANSIT');

    const barcode1 = await labeled(b.box1, b.pickupRoute.id, hanoiDockId);
    const barcode2 = await labeled(b.box2, b.pickupRoute.id, hanoiDockId);

    // Box 1: scan, and the item does not change until the photo is done too.
    const in1 = await pair(b.box1, b.pickupRoute.id, hanoiDockId);
    const scanned = (await scan(in1.scan.id, barcode1).expect(201))
      .body as DockActionResponse;
    expect(scanned.completedTasks[0]).toMatchObject({
      id: in1.scan.id,
      status: 'COMPLETED',
      performedBy: operatorId,
    });
    await drain();
    expect((await itemNow(b.box1)).status).toBe('IN_TRANSIT');
    expect(
      await dockTaskModel.countDocuments({
        type: 'SCAN_OUTBOUND',
        status: 'PENDING',
      }),
    ).toBe(0);
    expect(keysQueued()).toEqual([]);
    const stored = (await photo(in1.photo.id).expect(201))
      .body as DockActionResponse;
    expect(stored.completedTasks[0]).toMatchObject({
      id: in1.photo.id,
      type: 'PHOTO',
      status: 'COMPLETED',
      performedBy: operatorId,
      metadata: { podPath: expect.stringContaining(in1.photo.id) as string },
    });
    // The file lies in <POD_DIR>/<locationId>/<yyyy-MM>/<dd>/ of the UTC day it was taken.
    const photoTask = await dockTaskModel.findOne({ id: in1.photo.id }).lean();
    const takenAt = (photoTask?.completedAt as Date).toISOString();
    const podPath = (photoTask?.metadata as { podPath: string }).podPath;
    expect(podPath).toBe(
      join(
        POD_DIR,
        hanoiDockId,
        takenAt.slice(0, 7),
        takenAt.slice(8, 10),
        `${in1.photo.id}.jpg`,
      ),
    );
    expect(existsSync(podPath)).toBe(true);

    // The photo can be viewed again; a task without a photo and an unknown task cannot.
    const viewed = await request(app.getHttpServer())
      .get(`/dock-tasks/${in1.photo.id}/photo`)
      .set('Authorization', bearer(operatorToken))
      .expect(200);
    expect(viewed.headers['content-type']).toContain('image/jpeg');
    expect((viewed.body as Buffer).equals(PHOTO)).toBe(true);
    await request(app.getHttpServer())
      .get(`/dock-tasks/${in1.scan.id}/photo`)
      .set('Authorization', bearer(operatorToken))
      .expect(404);
    await request(app.getHttpServer())
      .get(`/dock-tasks/${generateUlid()}/photo`)
      .set('Authorization', bearer(operatorToken))
      .expect(404);
    await request(app.getHttpServer())
      .get(`/dock-tasks/${in1.photo.id}/photo`)
      .expect(401);
    // The request that completed the pair created the next pair and published once.
    expect(stored.pendingTasks.map((task) => task.type).sort()).toEqual([
      'PHOTO',
      'SCAN_OUTBOUND',
    ]);
    expect(keysQueued()).toEqual(['dock.item.handled']);
    expect(
      await pair(b.box1, b.trunkRoute.id, hanoiDockId).then(
        (next) => next.count,
      ),
    ).toBe(2);
    await drain();
    expect(await itemNow(b.box1)).toMatchObject({
      status: 'AT_DOCK',
      currentLocationId: hanoiDockId,
    });
    // Waiting at a dock: not on a leg.
    expect(await itemNow(b.box1)).not.toHaveProperty('currentLegId');
    // The next pair, on the route of the next leg, from this dock.
    const out1 = await pair(b.box1, b.trunkRoute.id, hanoiDockId);
    expect(out1.scan).toMatchObject({
      type: 'SCAN_OUTBOUND',
      status: 'PENDING',
      outboundLegId: b.legs.leg2,
    });
    expect(out1.photo).toMatchObject({ type: 'PHOTO', status: 'PENDING' });
    const halfScanned = await routeNow(b.pickupRoute.id);
    expect(halfScanned.status).toBe('IN_PROGRESS');
    expect(stopStatuses(halfScanned)).toEqual(['COMPLETED', 'PROCESSING']);
    expect((await shipmentNow(b.legs.leg1)).status).toBe('IN_TRANSIT');

    // Box 2, the other order: photo first, then the scan commits.
    await handle(
      b.box2,
      b.pickupRoute.id,
      hanoiDockId,
      barcode2,
      'photo-first',
    );
    expect((await itemNow(b.box2)).status).toBe('AT_DOCK');
    expect((await routeNow(b.pickupRoute.id)).status).toBe('COMPLETED');
    expect((await shipmentNow(b.legs.leg1)).status).toBe('COMPLETED');
    expect((await shipmentNow(b.root.id)).status).toBe('AT_DOCK');
    // Every status change left one entry, in order, with no repeat.
    const pickedRoute = await routeNow(b.pickupRoute.id);
    expect(logKeys(pickedRoute)).toEqual([
      'planned',
      'inProgress',
      'completed',
    ]);
    expect(pickedRoute.stops.map((stop) => logKeys(stop))).toEqual([
      ['pending', 'completed'],
      ['pending', 'processing', 'completed'],
    ]);
    expect(logKeys(await shipmentNow(b.legs.leg1))).toEqual([
      'created',
      'inTransit',
      'completed',
    ]);
    expect(logKeys(await shipmentNow(b.root.id))).toEqual([
      'created',
      'inTransit',
      'atDock',
    ]);

    const waiting = (
      await http()
        .get(`/dock-tasks?locationId=${hanoiDockId}&routeId=${b.trunkRoute.id}`)
        .set('Authorization', bearer(operatorToken))
        .expect(200)
    ).body as DockTaskRowResponse[];
    expect(waiting.map((row) => [row.type, row.status, row.barcode])).toEqual([
      ['SCAN_OUTBOUND', 'PENDING', barcode1],
      ['PHOTO', 'PENDING', barcode1],
      ['SCAN_OUTBOUND', 'PENDING', barcode2],
      ['PHOTO', 'PENDING', barcode2],
    ]);
    expect(waiting[0]).not.toHaveProperty('scannedAt');

    // Scan out box 1 at A' onto the shared route.
    await handle(b.box1, b.trunkRoute.id, hanoiDockId, barcode1);
    expect(await itemNow(b.box1)).toMatchObject({
      status: 'IN_TRANSIT',
      currentLegId: b.legs.leg2,
    });
    const loading = await routeNow(b.trunkRoute.id);
    expect(loading.status).toBe('IN_PROGRESS');
    expect(stopStatuses(loading)).toEqual(['PROCESSING', 'PENDING']);
    expect((await shipmentNow(b.legs.leg2)).status).toBe('IN_TRANSIT');
    expect((await shipmentNow(b.root.id)).status).toBe('IN_TRANSIT');
    const in1b = await pair(b.box1, b.trunkRoute.id, hcmcDockId);
    expect(in1b.scan).toMatchObject({
      type: 'SCAN_INBOUND',
      status: 'PENDING',
      inboundLegId: b.legs.leg2,
    });

    // Scan in box 1 at B': one handled item does not finish the shared route.
    await handle(b.box1, b.trunkRoute.id, hcmcDockId, barcode1);
    const oneIn = await routeNow(b.trunkRoute.id);
    expect(oneIn.status).toBe('IN_PROGRESS');
    expect(stopStatuses(oneIn)).toEqual(['PROCESSING', 'PROCESSING']);

    // Mark box 2 missing at A': its open scan and photo close, an EXCEPTION task is written.
    const missing = (
      await post('/dock-tasks/missing', managerToken, {
        routeId: b.trunkRoute.id,
        locationId: hanoiDockId,
        itemId: b.box2,
        note: 'Not found on the dock',
      }).expect(201)
    ).body as DockActionResponse;
    expect(missing.completedTasks.map((task) => task.type).sort()).toEqual([
      'EXCEPTION',
      'PHOTO',
      'SCAN_OUTBOUND',
    ]);
    expect(
      missing.completedTasks.find(
        (task) => task.type === DockTaskType.EXCEPTION,
      ),
    ).toMatchObject({
      errorCode: 'MISSING',
      errorMessage: 'Not found on the dock',
      outboundLegId: b.legs.leg2,
    });
    expect(missing.pendingTasks).toEqual([]);
    expect(keysQueued()).toEqual(['dock.item.handled']);
    await drain();

    const finished = await routeNow(b.trunkRoute.id);
    expect(stopStatuses(finished)).toEqual(['COMPLETED', 'COMPLETED']);
    expect(finished.status).toBe('COMPLETED');
    expect((await itemNow(b.box2)).status).toBe('EXCEPTION');
    expect((await itemNow(b.box1)).status).toBe('AT_DOCK');
    const root = await shipmentNow(b.root.id);
    expect(root.status).toBe('EXCEPTION');
    expect(root.deliveryInfos.map((point) => point.status)).toEqual([
      'COMPLETED', // store A
      'COMPLETED', // dock A'
      'COMPLETED', // dock B'
      'PENDING', // store B
    ]);
    const leg2 = await shipmentNow(b.legs.leg2);
    expect(leg2.status).toBe('COMPLETED');
    expect(leg2.deliveryInfos.map((point) => point.status)).toEqual([
      'COMPLETED',
      'COMPLETED',
    ]);

    // Scan out box 1 at B': no next pair, because the destination is a store.
    const tasksBefore = await dockTaskModel.countDocuments();
    await handle(b.box1, b.dropoffRoute.id, hcmcDockId, barcode1);
    expect(await dockTaskModel.countDocuments()).toBe(tasksBefore);
    expect(await dockTaskModel.countDocuments({ status: 'PENDING' })).toBe(0);
    expect(await itemNow(b.box1)).toMatchObject({
      status: 'IN_TRANSIT',
      currentLegId: b.legs.leg3,
    });
    expect((await routeNow(b.dropoffRoute.id)).status).toBe('IN_PROGRESS');
    expect((await shipmentNow(b.legs.leg3)).status).toBe('IN_TRANSIT');

    // Confirm delivery at store B.
    await post('/dock-tasks/confirm', sysAdminToken, deliveryBody(b)).expect(
      201,
    );
    await drain();
    expect(await itemNow(b.box1)).toMatchObject({
      status: 'DELIVERED',
      shipmentId: b.root.id,
    });
    expect(await itemNow(b.box1)).not.toHaveProperty('currentLegId');
    expect((await routeNow(b.dropoffRoute.id)).status).toBe('COMPLETED');
    expect((await shipmentNow(b.legs.leg3)).status).toBe('COMPLETED');
    expect((await shipmentNow(b.root.id)).status).toBe('EXCEPTION');

    // Delivering again is refused: nothing is left to deliver.
    await post('/dock-tasks/confirm', sysAdminToken, deliveryBody(b)).expect(
      409,
    );

    // Every message again changes nothing.
    const snapshot = async () => ({
      tasks: await dockTaskModel.countDocuments(),
      routes: await routeModel.find().sort({ id: 1 }).lean<Route[]>(),
      shipments: await shipmentModel.find().sort({ id: 1 }).lean<Shipment[]>(),
      // A repeated MISSING message rewrites the same values, which only moves `updatedAt`.
      items: (await itemModel.find().sort({ id: 1 }).lean<Item[]>()).map(
        ({ updatedAt, ...item }) => {
          void updatedAt;
          return item;
        },
      ),
    });
    const before = await snapshot();
    for (const content of [...delivered]) {
      await consumer.handle(content);
    }
    expect(await snapshot()).toEqual(before);
  }, 60_000);

  it('does not create a second pair, nor move a status back, when a message is handled twice', async () => {
    const b = await book();
    await pickedUp(b);
    const barcode = await labeled(b.box1, b.pickupRoute.id, hanoiDockId);
    const inbound = await pair(b.box1, b.pickupRoute.id, hanoiDockId);
    await scan(inbound.scan.id, barcode).expect(201);
    await photo(inbound.photo.id).expect(201);
    // The message of the scan-in at A' is kept, then delivered.
    const scanIn = rabbit.queue[rabbit.queue.length - 1];
    expect(scanIn.fields).toMatchObject({ action: 'SCAN_INBOUND' });
    const scanInMessage = Buffer.from(
      JSON.stringify({
        eventId: generateUlid(),
        occurredAt: new Date().toISOString(),
        ...scanIn.fields,
      }),
    );
    await drain();
    // The item is scanned out of A' too, so it is moved on further.
    await handle(b.box1, b.trunkRoute.id, hanoiDockId, barcode);
    expect(await itemNow(b.box1)).toMatchObject({
      status: 'IN_TRANSIT',
      currentLegId: b.legs.leg2,
    });

    const before = {
      tasks: await dockTaskModel.countDocuments(),
      leg1: await shipmentNow(b.legs.leg1),
      trunk: await routeNow(b.trunkRoute.id),
    };
    await consumer.handle(scanInMessage);
    // The old scan-in message does not set the item back to AT_DOCK, and the legs and the
    // routes never go back either.
    expect(await itemNow(b.box1)).toMatchObject({
      status: 'IN_TRANSIT',
      currentLegId: b.legs.leg2,
    });
    expect((await shipmentNow(b.legs.leg1)).status).toBe(before.leg1.status);
    expect((await routeNow(b.trunkRoute.id)).status).toBe(before.trunk.status);
    expect(await dockTaskModel.countDocuments()).toBe(before.tasks);
  }, 60_000);

  it('does not commit a scan whose photo was closed by "missing"', async () => {
    const b = await book();
    await pickedUp(b);
    const barcode = await labeled(b.box1, b.pickupRoute.id, hanoiDockId);
    const inbound = await pair(b.box1, b.pickupRoute.id, hanoiDockId);
    await scan(inbound.scan.id, barcode).expect(201);

    const missing = (
      await post('/dock-tasks/missing', operatorToken, {
        routeId: b.pickupRoute.id,
        locationId: hanoiDockId,
        itemId: b.box1,
        note: 'Not on the dock',
      }).expect(201)
    ).body as DockActionResponse;
    // The scan was already COMPLETED; only the photo was still open.
    expect(missing.completedTasks.map((task) => task.type).sort()).toEqual([
      'EXCEPTION',
      'PHOTO',
    ]);
    await drain();
    expect((await itemNow(b.box1)).status).toBe('EXCEPTION');
    expect((await itemNow(b.box2)).status).toBe('IN_TRANSIT');
    expect((await shipmentNow(b.root.id)).status).toBe('EXCEPTION');
    expect(
      await dockTaskModel.countDocuments({
        itemId: b.box1,
        routeId: b.trunkRoute.id,
      }),
    ).toBe(0);
    // Repeating the closed photo, or the scan of a missing item, commits nothing.
    await photo(inbound.photo.id).expect(201);
    await scan(inbound.scan.id, barcode).expect(409);
    expect(keysQueued()).toEqual([]);
  }, 30_000);

  /** The tasks of one item at one stop that are still waiting, by type. */
  const waiting = async (itemId: string, routeId: string, locationId: string) =>
    (
      await dockTaskModel
        .find({
          itemId,
          routeId,
          locationId,
          status: 'PENDING',
          deletedAt: null,
        })
        .lean<DockTask[]>()
    ).map((task) => task.type as string);

  const markMissing = (
    b: Booked,
    routeId: string,
    locationId: string,
    itemId: string,
  ) =>
    post('/dock-tasks/missing', operatorToken, {
      routeId,
      locationId,
      itemId,
      note: 'Not on the truck',
    }).expect(201);

  const foundAgain = (
    routeId: string,
    locationId: string,
    itemId: string,
    token = operatorToken,
  ) => post('/dock-tasks/found', token, { routeId, locationId, itemId });

  it('puts an item that was missing on arrival back AT_DOCK, as if scanned in, and makes the next scan-out pair', async () => {
    const b = await book();
    await pickedUp(b);
    for (const box of [b.box1, b.box2]) {
      const barcode = await labeled(box, b.pickupRoute.id, hanoiDockId);
      await handle(box, b.pickupRoute.id, hanoiDockId, barcode);
      await handle(box, b.trunkRoute.id, hanoiDockId, barcode);
    }
    // Both boxes left dock A'; box 1 is not on the truck when it is unloaded at dock B'.
    await markMissing(b, b.trunkRoute.id, hcmcDockId, b.box1);
    await drain();
    const barcode2 = (await itemNow(b.box2)).barcode!;
    await handle(b.box2, b.trunkRoute.id, hcmcDockId, barcode2);
    expect((await itemNow(b.box1)).status).toBe('EXCEPTION');
    expect((await shipmentNow(b.root.id)).status).toBe('EXCEPTION');
    expect(await waiting(b.box1, b.dropoffRoute.id, hcmcDockId)).toEqual([]);

    const found = (
      await foundAgain(b.trunkRoute.id, hcmcDockId, b.box1).expect(201)
    ).body as DockActionResponse;
    await drain();

    expect(found.completedTasks.map((task) => task.type)).toEqual([
      'EXCEPTION',
    ]);
    expect(found.pendingTasks.map((task) => task.type).sort()).toEqual([
      'PHOTO',
      'SCAN_OUTBOUND',
    ]);
    const item = await itemNow(b.box1);
    expect(item.status).toBe('AT_DOCK');
    expect(item.currentLocationId).toBe(hcmcDockId);
    expect(item.currentLegId).toBeUndefined();
    expect(
      (await waiting(b.box1, b.dropoffRoute.id, hcmcDockId)).sort(),
    ).toEqual(['PHOTO', 'SCAN_OUTBOUND']);
    expect((await shipmentNow(b.root.id)).status).toBe('AT_DOCK');
    expect((await shipmentNow(b.legs.leg2)).status).toBe('COMPLETED');
    const missingTask = (await dockTaskModel
      .findOne({ itemId: b.box1, type: 'EXCEPTION' })
      .lean<DockTask>())!;
    expect(missingTask.metadata).toMatchObject({ foundBy: expect.any(String) });
    expect(missingTask.metadata?.foundAt).toBeDefined();

    // It goes on: scan out and photo at dock B' put it on leg 3.
    await handle(
      b.box1,
      b.dropoffRoute.id,
      hcmcDockId,
      (await itemNow(b.box1)).barcode!,
    );
    expect(await itemNow(b.box1)).toMatchObject({
      status: 'IN_TRANSIT',
      currentLegId: b.legs.leg3,
    });
    // Found again once more is refused: the item is not missing any more.
    await foundAgain(b.trunkRoute.id, hcmcDockId, b.box1).expect(409);
  }, 60_000);

  it('makes a new scan-out pair, with its own photo, for an item that was missing as it was about to leave', async () => {
    const b = await book();
    await pickedUp(b);
    for (const box of [b.box1, b.box2]) {
      const barcode = await labeled(box, b.pickupRoute.id, hanoiDockId);
      await handle(box, b.pickupRoute.id, hanoiDockId, barcode);
    }
    // Both boxes wait at dock A' for leg 2, and both are found missing there.
    await markMissing(b, b.trunkRoute.id, hanoiDockId, b.box1);
    await markMissing(b, b.trunkRoute.id, hanoiDockId, b.box2);
    await drain();
    expect((await shipmentNow(b.legs.leg2)).status).toBe('EXCEPTION');
    expect(await waiting(b.box1, b.trunkRoute.id, hanoiDockId)).toEqual([]);

    const found = (
      await foundAgain(b.trunkRoute.id, hanoiDockId, b.box1).expect(201)
    ).body as DockActionResponse;
    await drain();
    expect(found.pendingTasks.map((task) => task.type).sort()).toEqual([
      'PHOTO',
      'SCAN_OUTBOUND',
    ]);
    expect(await itemNow(b.box1)).toMatchObject({
      status: 'AT_DOCK',
      currentLocationId: hanoiDockId,
    });
    expect((await shipmentNow(b.legs.leg2)).status).not.toBe('EXCEPTION');
    // Box 2 is still missing, so the booking stays EXCEPTION.
    expect((await shipmentNow(b.root.id)).status).toBe('EXCEPTION');

    // The scan alone does not load the item: the new pair needs its own photo.
    const barcode = (await itemNow(b.box1)).barcode!;
    const open = await dockTaskModel
      .find({
        itemId: b.box1,
        routeId: b.trunkRoute.id,
        locationId: hanoiDockId,
        status: 'PENDING',
      })
      .lean<DockTask[]>();
    const outScan = open.find(
      (task) => task.type === DockTaskType.SCAN_OUTBOUND,
    )!;
    const outPhoto = open.find((task) => task.type === DockTaskType.PHOTO)!;
    await scan(outScan.id, barcode).expect(201);
    await drain();
    expect((await itemNow(b.box1)).status).toBe('AT_DOCK');
    await photo(outPhoto.id).expect(201);
    await drain();
    expect(await itemNow(b.box1)).toMatchObject({
      status: 'IN_TRANSIT',
      currentLegId: b.legs.leg2,
    });
  }, 60_000);

  it('refuses to find an item that is not missing there, at a store, or on no route', async () => {
    const b = await book();
    await pickedUp(b);
    // Not marked missing at all.
    await foundAgain(b.pickupRoute.id, hanoiDockId, b.box1).expect(404);
    // A store is not a dock (an operator is not assigned to it either: 403).
    await foundAgain(b.pickupRoute.id, b.storeAId, b.box1).expect(403);
    await foundAgain(
      b.pickupRoute.id,
      b.storeAId,
      b.box1,
      sysAdminToken,
    ).expect(409);
    // Neither the stop nor the item belongs to the route.
    await foundAgain(b.pickupRoute.id, generateUlid(), b.box1).expect(403);
    await foundAgain(
      b.pickupRoute.id,
      generateUlid(),
      b.box1,
      sysAdminToken,
    ).expect(404);
    await foundAgain(b.pickupRoute.id, hanoiDockId, generateUlid()).expect(404);
    await foundAgain(b.pickupRoute.id, 'x', b.box1).expect(400);
    await http()
      .post('/dock-tasks/found')
      .send({
        routeId: b.pickupRoute.id,
        locationId: hanoiDockId,
        itemId: b.box1,
      })
      .expect(401);
    expect(await dockTaskModel.countDocuments({ type: 'EXCEPTION' })).toBe(0);
  }, 30_000);

  it('repeats only the publish of a found item after a 503', async () => {
    const b = await book();
    await pickedUp(b);
    const barcode = await labeled(b.box1, b.pickupRoute.id, hanoiDockId);
    await handle(b.box1, b.pickupRoute.id, hanoiDockId, barcode);
    await markMissing(b, b.trunkRoute.id, hanoiDockId, b.box1);
    await drain();

    rabbit.publishEvent.mockRejectedValueOnce(new Error('no confirm'));
    await foundAgain(b.trunkRoute.id, hanoiDockId, b.box1).expect(503);
    const tasks = await dockTaskModel.countDocuments();
    expect(keysQueued()).toEqual([]);
    expect((await itemNow(b.box1)).status).toBe('EXCEPTION');

    await foundAgain(b.trunkRoute.id, hanoiDockId, b.box1).expect(201);
    expect(keysQueued()).toEqual(['dock.item.handled']);
    expect(await dockTaskModel.countDocuments()).toBe(tasks);
    await drain();
    expect((await itemNow(b.box1)).status).toBe('AT_DOCK');
  }, 30_000);

  it('lets the scan-out of an item found after it was missing on arrival, which never had a barcode, assign it', async () => {
    const b = await book();
    await pickedUp(b);
    // Lost as it arrives at the first dock, before any label: it has no barcode.
    await markMissing(b, b.pickupRoute.id, hanoiDockId, b.box1);
    await drain();
    expect((await itemNow(b.box1)).barcode).toBeUndefined();
    await foundAgain(b.pickupRoute.id, hanoiDockId, b.box1).expect(201);
    await drain();

    // The only task left is the scan-out of leg 2; the scan-in does not exist any more.
    const { scan: outbound } = await pair(b.box1, b.trunkRoute.id, hanoiDockId);
    expect(outbound.type).toBe('SCAN_OUTBOUND');
    const assigned = (await assign(outbound.id).expect(200)).body as {
      barcode: string;
    };
    expect(assigned.barcode).toMatch(/^B-\d{4,}-\d{4}$/);
    expect(
      ((await assign(outbound.id).expect(200)).body as { barcode: string })
        .barcode,
    ).toBe(assigned.barcode);

    await handle(b.box1, b.trunkRoute.id, hanoiDockId, assigned.barcode);
    expect(await itemNow(b.box1)).toMatchObject({
      status: 'IN_TRANSIT',
      currentLegId: b.legs.leg2,
      barcode: assigned.barcode,
    });
  }, 60_000);

  it('finds an item only through its latest loss, not through an older one that was resolved on another route', async () => {
    const b = await book();
    await pickedUp(b);
    // Lost on arrival at dock A' (route 1), found; then lost again as it is about to leave
    // (route 2, the same dock).
    await markMissing(b, b.pickupRoute.id, hanoiDockId, b.box1);
    await drain();
    await foundAgain(b.pickupRoute.id, hanoiDockId, b.box1).expect(201);
    await drain();
    await markMissing(b, b.trunkRoute.id, hanoiDockId, b.box1);
    await drain();
    expect((await itemNow(b.box1)).status).toBe('EXCEPTION');
    const before = await dockTaskModel.countDocuments();

    // The old loss on route 1 is resolved and must not stand in for the current one.
    const refused = await foundAgain(
      b.pickupRoute.id,
      hanoiDockId,
      b.box1,
    ).expect(404);
    expect(JSON.stringify(refused.body)).toContain(b.trunkRoute.routeNumber);
    expect((await itemNow(b.box1)).status).toBe('EXCEPTION');
    expect(await dockTaskModel.countDocuments()).toBe(before);
    expect(keysQueued()).toEqual([]);

    await foundAgain(b.trunkRoute.id, hanoiDockId, b.box1).expect(201);
    await drain();
    expect((await itemNow(b.box1)).status).toBe('AT_DOCK');
    const losses = await dockTaskModel
      .find({ itemId: b.box1, type: 'EXCEPTION' })
      .lean<DockTask[]>();
    expect(losses).toHaveLength(2);
    expect(losses.every((task) => task.metadata?.foundAt != null)).toBe(true);
    // The log is in time order: the found entry was not put at the time of the old loss.
    const root = await shipmentNow(b.root.id);
    const times = root.statusChangeLog.map((entry) =>
      Object.values(entry)[0].when.getTime(),
    );
    expect(times).toEqual([...times].sort((x, y) => x - y));
  }, 60_000);

  it('ignores a MISSING or FOUND message that ran before and runs again after the item changed', async () => {
    const b = await book();
    await pickedUp(b);
    await markMissing(b, b.pickupRoute.id, hanoiDockId, b.box1);
    await drain();
    await foundAgain(b.pickupRoute.id, hanoiDockId, b.box1).expect(201);
    await drain();
    const actionOf = (content: Buffer) =>
      (JSON.parse(content.toString()) as { action: string }).action;
    const oldMissing = delivered.find(
      (content) => actionOf(content) === 'MISSING',
    )!;
    const oldFound = delivered.find(
      (content) => actionOf(content) === 'FOUND',
    )!;
    expect((await itemNow(b.box1)).status).toBe('AT_DOCK');

    // Replayed after the item was found: the item is not lost again.
    await consumer.handle(oldMissing);
    expect((await itemNow(b.box1)).status).toBe('AT_DOCK');

    // Lost again, then the old FOUND is replayed: the item is not found by it.
    await markMissing(b, b.trunkRoute.id, hanoiDockId, b.box1);
    await drain();
    expect((await itemNow(b.box1)).status).toBe('EXCEPTION');
    await consumer.handle(oldFound);
    expect((await itemNow(b.box1)).status).toBe('EXCEPTION');
  }, 60_000);

  it('lets only the right roles act', async () => {
    const b = await book();
    await http()
      .post('/dock-tasks/scan')
      .send({ taskId: generateUlid(), barcode: 'X' })
      .expect(401);
    const denied = await scan(generateUlid(), 'X', managerToken).expect(403);
    expect((denied.body as { message: string }).message).toBe(
      'Requires one of the roles: SYS_ADMIN, DOCK_OPERATOR',
    );
    await post('/dock-tasks/confirm', operatorToken, pickupBody(b)).expect(403);
    // An ADMIN does not work at the dock desk.
    await scan(generateUlid(), 'X', adminToken).expect(403);
    await assign(generateUlid(), managerToken).expect(403);
    expect(rabbit.publishEvent).not.toHaveBeenCalled();
    expect(await dockTaskModel.countDocuments()).toBe(0);
  });

  it('refuses a scan with the wrong barcode, an unknown task, or the wrong task type', async () => {
    const b = await book();
    await pickedUp(b);
    const barcode = await labeled(b.box1, b.pickupRoute.id, hanoiDockId);
    const inbound = await pair(b.box1, b.pickupRoute.id, hanoiDockId);
    const other = await pair(b.box2, b.pickupRoute.id, hanoiDockId);

    const wrong = await scan(inbound.scan.id, 'B-9999-0000').expect(409);
    expect((wrong.body as { message: string }).message).toContain(
      'is not the barcode of item',
    );
    // The label of box 1 does not belong to the task of box 2, which has no barcode.
    await scan(other.scan.id, barcode).expect(404);
    await scan(generateUlid(), barcode).expect(404);
    await scan(inbound.photo.id, barcode).expect(404);
    await photo(inbound.scan.id).expect(404);
    await photo(generateUlid()).expect(404);
    expect(
      await dockTaskModel.countDocuments({
        type: { $ne: 'SCAN_OUTBOUND' },
        status: 'COMPLETED',
      }),
    ).toBe(0);
    expect(keysQueued()).toEqual([]);

    // Repeating a completed task is allowed. It only checks the pair again: while the
    // photo is missing nothing is published and no pair is created.
    await scan(inbound.scan.id, barcode).expect(201);
    await scan(inbound.scan.id, barcode).expect(201);
    expect(keysQueued()).toEqual([]);
    const completed = (await photo(inbound.photo.id).expect(201))
      .body as DockActionResponse;
    expect(completed.pendingTasks.map((task) => task.type).sort()).toEqual([
      'PHOTO',
      'SCAN_OUTBOUND',
    ]);
    expect(keysQueued()).toEqual(['dock.item.handled']);
    // Repeating the photo stores no second file and creates no second pair; it publishes again.
    const again = (await photo(inbound.photo.id).expect(201))
      .body as DockActionResponse;
    expect(again.pendingTasks).toEqual([]);
    expect(keysQueued()).toEqual(['dock.item.handled', 'dock.item.handled']);
    expect(await dockTaskModel.countDocuments({ type: 'PHOTO' })).toBe(3);
    await drain();
    expect((await itemNow(b.box1)).status).toBe('AT_DOCK');
  }, 30_000);

  it('assigns a barcode once through the scan-in task, and a taken code leaves the item empty', async () => {
    const b = await book();
    await pickedUp(b);
    const inbound = await pair(b.box1, b.pickupRoute.id, hanoiDockId);
    const inbound2 = await pair(b.box2, b.pickupRoute.id, hanoiDockId);
    rabbit.publishEvent.mockClear();

    await assign(inbound.photo.id).expect(404);
    await assign(generateUlid()).expect(404);
    const first = (await assign(inbound.scan.id).expect(200)).body as {
      barcode: string;
    };
    expect(first.barcode).toMatch(/^B-\d{4,}-\d{4}$/);
    const again = (await assign(inbound.scan.id).expect(200)).body as {
      barcode: string;
    };
    expect(again.barcode).toBe(first.barcode);
    // The routes copy nothing: their rows show the barcode through the Item.
    const routes = await routeModel
      .find({ deletedAt: null, 'items.itemId': b.box1 })
      .lean<Route[]>();
    expect(routes.length).toBeGreaterThan(0);
    for (const route of routes) {
      const stored = route.items.filter((entry) => entry.itemId === b.box1);
      expect(stored.length).toBeGreaterThan(0);
      for (const row of stored) {
        expect(row).not.toHaveProperty('barcode');
      }
      const shown = (
        await http()
          .get(`/routes/${route.id}`)
          .set('Authorization', bearer(adminToken))
          .expect(200)
      ).body as {
        route: { items: { itemId: string; barcode: string | null }[] };
      };
      for (const row of shown.route.items.filter(
        (entry) => entry.itemId === b.box1,
      )) {
        expect(row.barcode).toBe(first.barcode);
      }
    }
    expect((await itemNow(b.box1)).barcode).toBe(first.barcode);
    expect((await itemNow(b.box2)).barcode).toBeUndefined();
    expect(rabbit.publishEvent).not.toHaveBeenCalled();

    const nextCode = first.barcode.replace(
      /^B-(\d+)-/,
      (_match, counter: string) =>
        `B-${String(Number(counter) + 1).padStart(counter.length, '0')}-`,
    );
    await itemModel.create({
      itemCode: 'T-9000-1126',
      barcode: nextCode,
      itemUnit: 'BOX',
      shipmentId: generateUlid(),
    });
    const conflict = await assign(inbound2.scan.id).expect(409);
    expect((conflict.body as { message: string }).message).toContain(
      'already registered',
    );
    expect((await itemNow(b.box2)).barcode).toBeUndefined();

    // A scan-out task may assign too; an item that already has a barcode keeps it.
    await handle(b.box1, b.pickupRoute.id, hanoiDockId, first.barcode);
    const outbound = await pair(b.box1, b.trunkRoute.id, hanoiDockId);
    const kept = await assign(outbound.scan.id).expect(200);
    expect((kept.body as { barcode: string }).barcode).toBe(first.barcode);
  }, 30_000);

  it('answers 400 for a photo request without a file', async () => {
    const b = await book();
    await pickedUp(b);
    const inbound = await pair(b.box1, b.pickupRoute.id, hanoiDockId);
    const response = await photo(inbound.photo.id, null).expect(400);
    expect((response.body as { message: string }).message).toBe(
      'photo is required: an image/jpeg or image/png file',
    );
    expect(
      await dockTaskModel.countDocuments({
        type: 'PHOTO',
        status: 'COMPLETED',
      }),
    ).toBe(0);
  });

  it('answers 503 before it writes anything when the broker is down', async () => {
    const b = await book();
    await pickedUp(b);
    const barcode = await labeled(b.box1, b.pickupRoute.id, hanoiDockId);
    const inbound = await pair(b.box1, b.pickupRoute.id, hanoiDockId);
    rabbit.down = true;

    await scan(inbound.scan.id, barcode).expect(503);
    await photo(inbound.photo.id).expect(503);
    await post('/dock-tasks/missing', operatorToken, {
      routeId: b.pickupRoute.id,
      locationId: hanoiDockId,
      itemId: b.box1,
      note: 'Not on the dock',
    }).expect(503);
    expect(
      await dockTaskModel.countDocuments({
        status: 'COMPLETED',
        type: { $ne: 'SCAN_OUTBOUND' },
      }),
    ).toBe(0);
    expect(existsSync(POD_DIR)).toBe(false);
    expect((await itemNow(b.box1)).status).toBe('IN_TRANSIT');

    const b2 = await book();
    await post('/dock-tasks/confirm', sysAdminToken, pickupBody(b2)).expect(
      503,
    );
    expect(
      await dockTaskModel.countDocuments({ routeId: b2.pickupRoute.id }),
    ).toBe(0);
  }, 30_000);

  it('answers 503 when a publish is not confirmed, and the repeated request goes through without duplicates', async () => {
    const b = await book();

    // Pickup: the first publish fails after the pair was created.
    rabbit.publishEvent.mockRejectedValueOnce(new Error('no confirm'));
    const failed = await post(
      '/dock-tasks/confirm',
      sysAdminToken,
      pickupBody(b),
    ).expect(503);
    expect((failed.body as { message: string }).message).toContain(
      'was not published',
    );
    expect(await dockTaskModel.countDocuments()).toBe(2);
    await post('/dock-tasks/confirm', sysAdminToken, pickupBody(b)).expect(201);
    expect(await dockTaskModel.countDocuments()).toBe(4);
    rabbit.queue = [];
    await post('/dock-tasks/confirm', sysAdminToken, pickupBody(b)).expect(201);
    await drain();
    expect((await itemNow(b.box1)).status).toBe('IN_TRANSIT');
    expect(await dockTaskModel.countDocuments()).toBe(4);

    // Photo: the task is saved, the publish fails, the repeat publishes.
    const barcode = await labeled(b.box1, b.pickupRoute.id, hanoiDockId);
    const inbound = await pair(b.box1, b.pickupRoute.id, hanoiDockId);
    await scan(inbound.scan.id, barcode).expect(201);
    rabbit.publishEvent.mockRejectedValueOnce(new Error('no confirm'));
    await photo(inbound.photo.id).expect(503);
    expect(
      (await dockTaskModel.findOne({ id: inbound.photo.id }).lean<DockTask>())!
        .status,
    ).toBe('COMPLETED');
    const tasksAfterFailure = await dockTaskModel.countDocuments();
    expect(tasksAfterFailure).toBe(6);
    expect(keysQueued()).toEqual([]);
    await photo(inbound.photo.id).expect(201);
    expect(keysQueued()).toEqual(['dock.item.handled']);
    expect(await dockTaskModel.countDocuments()).toBe(tasksAfterFailure);
    await drain();
    expect((await itemNow(b.box1)).status).toBe('AT_DOCK');
  }, 30_000);

  it('confirms a pickup or a delivery of a store stop, named by route, Location and type', async () => {
    const b = await book();
    await http().post('/dock-tasks/confirm').send(pickupBody(b)).expect(401);
    await post('/dock-tasks/confirm', operatorToken, pickupBody(b)).expect(403);
    // Only a SYS_ADMIN or an ADMIN confirms at a store; a DOCK_MANAGER does not.
    await post('/dock-tasks/confirm', managerToken, pickupBody(b)).expect(403);

    // The dock–dock route has a cross-dock at both stops: there is nothing to confirm.
    const none = await post('/dock-tasks/confirm', sysAdminToken, {
      routeId: b.trunkRoute.id,
      locationId: hanoiDockId,
      type: 'PICKUP',
    }).expect(409);
    expect((none.body as { message: string }).message).toContain(
      'is not a store',
    );
    // A stop the route does not have, an unknown route, and a bad body.
    await post('/dock-tasks/confirm', sysAdminToken, {
      ...pickupBody(b),
      type: 'DROPOFF',
    }).expect(404);
    await post('/dock-tasks/confirm', sysAdminToken, {
      ...pickupBody(b),
      routeId: generateUlid(),
    }).expect(404);
    await post('/dock-tasks/confirm', sysAdminToken, {
      routeId: b.pickupRoute.id,
    }).expect(400);
    await post('/dock-tasks/confirm', sysAdminToken, {
      ...pickupBody(b),
      type: 'TRANSIT',
    }).expect(400);
    expect(await dockTaskModel.countDocuments()).toBe(0);
    expect(rabbit.publishEvent).not.toHaveBeenCalled();

    // A PICKUP stop at a store is a pickup.
    const pickup = (
      await post('/dock-tasks/confirm', sysAdminToken, pickupBody(b)).expect(
        201,
      )
    ).body as DockActionResponse;
    expect(pickup.pendingTasks).toHaveLength(4);
    expect(pickup.completedTasks).toEqual([]);
  });

  it('lists the PENDING and COMPLETED tasks together, and rejects a status parameter', async () => {
    const b = await book();
    await pickedUp(b);
    const barcode = await labeled(b.box1, b.pickupRoute.id, hanoiDockId);
    const inbound = await pair(b.box1, b.pickupRoute.id, hanoiDockId);
    await scan(inbound.scan.id, barcode).expect(201);

    const url = `/dock-tasks?locationId=${hanoiDockId}&routeId=${b.pickupRoute.id}`;
    const rows = (
      await http()
        .get(url)
        .set('Authorization', bearer(operatorToken))
        .expect(200)
    ).body as DockTaskRowResponse[];
    expect(rows).toHaveLength(4);
    expect(rows.map((row) => row.status).sort()).toEqual([
      'COMPLETED',
      'PENDING',
      'PENDING',
      'PENDING',
    ]);

    const rejected = await http()
      .get(`${url}&status=PENDING`)
      .set('Authorization', bearer(operatorToken))
      .expect(400);
    expect((rejected.body as { message: string[] }).message).toContain(
      'property status should not exist',
    );
  });

  it('answers 409 when delivery is confirmed before the items were scanned out', async () => {
    const b = await book();
    await pickedUp(b);
    rabbit.publishEvent.mockClear();

    const response = await post(
      '/dock-tasks/confirm',
      sysAdminToken,
      deliveryBody(b),
    ).expect(409);
    expect((response.body as { message: string }).message).toContain(
      'must be IN_TRANSIT on its leg',
    );
    expect(
      await dockTaskModel.countDocuments({ routeId: b.dropoffRoute.id }),
    ).toBe(0);
    expect(rabbit.publishEvent).not.toHaveBeenCalled();
  });

  it('does not duplicate anything when a pickup is repeated, and refuses it once handled', async () => {
    const b = await book();
    await post('/dock-tasks/confirm', sysAdminToken, pickupBody(b)).expect(201);
    // Before the consumer ran, the items are still CREATED: the repeat publishes again
    // but creates no second pair.
    await post('/dock-tasks/confirm', sysAdminToken, pickupBody(b)).expect(201);
    expect(await dockTaskModel.countDocuments()).toBe(4);
    await drain();
    expect((await itemNow(b.box1)).status).toBe('IN_TRANSIT');
    expect(await dockTaskModel.countDocuments()).toBe(4);
    await post('/dock-tasks/confirm', sysAdminToken, pickupBody(b)).expect(409);
  });

  it('does not block scans at a stop the operator marked FAILED', async () => {
    const b = await book();
    await pickedUp(b);
    const barcode1 = await labeled(b.box1, b.pickupRoute.id, hanoiDockId);
    const barcode2 = await labeled(b.box2, b.pickupRoute.id, hanoiDockId);

    // The dock stop is failed by hand: the route has a result at every stop.
    const failed = await http()
      .put(`/routes/${b.pickupRoute.id}`)
      .set('Authorization', bearer(managerToken))
      .send({ failStops: [{ type: 'DROPOFF', locationId: hanoiDockId }] })
      .expect(200);
    expect((failed.body as { route: { status: string } }).route.status).toBe(
      'COMPLETED',
    );

    // Scans and photos still work, and the items still move; the stop stays FAILED.
    await handle(b.box1, b.pickupRoute.id, hanoiDockId, barcode1);
    await handle(b.box2, b.pickupRoute.id, hanoiDockId, barcode2);
    expect((await itemNow(b.box1)).status).toBe('AT_DOCK');
    expect((await itemNow(b.box2)).status).toBe('AT_DOCK');
    const route = await routeNow(b.pickupRoute.id);
    expect(stopStatuses(route)).toEqual(['COMPLETED', 'FAILED']);
    expect(route.status).toBe('COMPLETED');
    expect(
      route.stops[1].statusChangeLog.map((entry) => Object.keys(entry)[0]),
    ).toEqual(['pending', 'failed']);
    expect((await shipmentNow(b.legs.leg1)).status).toBe('COMPLETED');
  }, 30_000);

  it('returns the history of an item: pickup, scans and photos, delivery, oldest first', async () => {
    const b = await book();
    await pickedUp(b);
    const barcode = new Map<string, string>();
    for (const box of [b.box1, b.box2]) {
      barcode.set(box, await labeled(box, b.pickupRoute.id, hanoiDockId));
    }
    for (const box of [b.box1, b.box2]) {
      const code = barcode.get(box)!;
      await handle(box, b.pickupRoute.id, hanoiDockId, code);
      await handle(box, b.trunkRoute.id, hanoiDockId, code);
      await handle(box, b.trunkRoute.id, hcmcDockId, code);
      await handle(box, b.dropoffRoute.id, hcmcDockId, code);
    }
    await post('/dock-tasks/confirm', sysAdminToken, deliveryBody(b)).expect(
      201,
    );
    await drain();

    const history = (
      await http()
        .get(`/dock-tasks/history?itemId=${b.box1}`)
        .set('Authorization', bearer(operatorToken))
        .expect(200)
    ).body as ItemHistoryResponse;

    expect(history.item).toMatchObject({
      id: b.box1,
      status: 'DELIVERED',
      barcode: barcode.get(b.box1),
      shipmentId: b.root.id,
      shipmentCode: b.root.code,
    });
    expect(history.legs.map((leg) => leg.id)).toEqual([
      b.legs.leg1,
      b.legs.leg2,
      b.legs.leg3,
    ]);
    expect(history.legs[0]).toMatchObject({
      routeId: b.pickupRoute.id,
      routeNumber: b.pickupRoute.routeNumber,
    });
    expect(history.events.map((event) => event.type)).toEqual([
      'PICKED_UP',
      'SCANNED_IN',
      'PHOTO',
      'SCANNED_OUT',
      'PHOTO',
      'SCANNED_IN',
      'PHOTO',
      'SCANNED_OUT',
      'PHOTO',
      'DELIVERED',
    ]);
    const times = history.events.map((event) => Date.parse(event.at));
    expect(times).toEqual([...times].sort((left, right) => left - right));
    expect(history.events[0]).toMatchObject({
      location: { id: b.storeAId },
      routeId: b.pickupRoute.id,
      performedBy: null,
    });
    expect(history.events[1]).toMatchObject({
      location: { id: hanoiDockId, name: 'Hanoi Cross-Dock' },
      routeNumber: b.pickupRoute.routeNumber,
      performedBy: { id: operatorId, name: 'Test DOCK_OPERATOR' },
    });
    expect(history.events[9]).toMatchObject({
      location: { id: b.storeBId },
      routeId: b.dropoffRoute.id,
    });
  }, 60_000);

  it('shows MISSING with its note and FOUND once the missing task is resolved', async () => {
    const b = await book();
    await pickedUp(b);
    await post('/dock-tasks/missing', managerToken, {
      routeId: b.pickupRoute.id,
      locationId: hanoiDockId,
      itemId: b.box2,
      note: 'Not in the truck',
    }).expect(201);
    await drain();
    const history = async () =>
      (
        await http()
          .get(`/dock-tasks/history?itemId=${b.box2}`)
          .set('Authorization', bearer(managerToken))
          .expect(200)
      ).body as ItemHistoryResponse;

    // The pair closed by "mark missing" was never done, so it is no event.
    const lost = await history();
    expect(lost.item.status).toBe('EXCEPTION');
    expect(lost.events.map((event) => event.type)).toEqual([
      'PICKED_UP',
      'MISSING',
    ]);
    expect(lost.events[1]).toMatchObject({
      note: 'Not in the truck',
      location: { id: hanoiDockId },
    });

    await dockTaskModel.updateOne(
      { itemId: b.box2, type: DockTaskType.EXCEPTION },
      {
        $set: {
          'metadata.foundAt': new Date(),
          'metadata.foundBy': operatorId,
          'metadata.foundNote': 'Behind the pallet',
        },
      },
    );
    const found = await history();
    expect(found.events.map((event) => event.type)).toEqual([
      'PICKED_UP',
      'MISSING',
      'FOUND',
    ]);
    expect(found.events[2]).toMatchObject({
      note: 'Behind the pallet',
      performedBy: { id: operatorId, name: 'Test DOCK_OPERATOR' },
    });
  }, 30_000);

  it('answers 404, 400, 401 and 403 for the history of an item', async () => {
    const get = (query: string, token?: string) => {
      const call = http().get(`/dock-tasks/history${query}`);
      return token ? call.set('Authorization', bearer(token)) : call;
    };

    await get(`?itemId=${generateUlid()}`, operatorToken).expect(404);
    await get('?itemId=nope', operatorToken).expect(400);
    await get('', operatorToken).expect(400);
    await get(`?itemId=${generateUlid()}`).expect(401);
    // An ADMIN reads history like a SYS_ADMIN: an unknown item is 404.
    await get(`?itemId=${generateUlid()}`, adminToken).expect(404);
  });

  it('refuses to put two legs of one booking on one route, so an item never has two rows there', async () => {
    const b = await book();
    const leg2 = await shipmentNow(b.legs.leg2);
    await http()
      .put(`/routes/${b.pickupRoute.id}`)
      .set('Authorization', bearer(managerToken))
      .send({ addShipmentCodes: [leg2.code] })
      .expect(409);

    const pickupRoute = await routeNow(b.pickupRoute.id);
    expect(pickupRoute.shipmentIds).toEqual([b.legs.leg1]);
    expect(
      pickupRoute.items.filter((row) => row.itemId === b.box1),
    ).toHaveLength(1);
    expect((await routeNow(b.trunkRoute.id)).deletedAt).toBeNull();
  }, 30_000);

  it('carries the legs of two bookings on one route: a shared stop completes only when all its items are done', async () => {
    const b1 = await book();
    const b2 = await book();

    // Put the dock–dock leg of booking 2 onto the dock–dock route of booking 1.
    const merged = (
      await http()
        .put(`/routes/${b1.trunkRoute.id}`)
        .set('Authorization', bearer(managerToken))
        .send({ addShipmentCodes: [(await shipmentNow(b2.legs.leg2)).code] })
        .expect(200)
    ).body as {
      route: { id: string; shipmentIds: string[]; stops: unknown[] };
    };
    expect(merged.route.shipmentIds).toEqual([b1.legs.leg2, b2.legs.leg2]);
    expect(merged.route.stops).toHaveLength(2);
    expect((await routeNow(b2.trunkRoute.id)).deletedAt).not.toBeNull();
    const trunkId = b1.trunkRoute.id;

    // Both bookings go to dock A'; every item is scanned in there.
    await pickedUp(b1);
    await pickedUp(b2);
    const boxes = [
      { box: b1.box1, route: b1.pickupRoute.id },
      { box: b1.box2, route: b1.pickupRoute.id },
      { box: b2.box1, route: b2.pickupRoute.id },
      { box: b2.box2, route: b2.pickupRoute.id },
    ];
    const barcodes = new Map<string, string>();
    for (const { box, route } of boxes) {
      barcodes.set(box, await labeled(box, route, hanoiDockId));
      await handle(box, route, hanoiDockId, barcodes.get(box)!);
    }
    // The next pairs were created on the shared route, one per item.
    for (const { box } of boxes) {
      expect((await pair(box, trunkId, hanoiDockId)).count).toBe(2);
    }

    // Load at A': the PICKUP stop is PROCESSING until the fourth item is out.
    for (const [index, { box }] of boxes.entries()) {
      await handle(box, trunkId, hanoiDockId, barcodes.get(box)!);
      const route = await routeNow(trunkId);
      expect(route.stops[0].status).toBe(
        index === boxes.length - 1 ? 'COMPLETED' : 'PROCESSING',
      );
      expect(route.stops[1].status).toBe('PENDING');
    }
    expect((await itemNow(b2.box2)).currentLegId).toBe(b2.legs.leg2);
    expect((await shipmentNow(b1.legs.leg2)).status).toBe('IN_TRANSIT');
    expect((await shipmentNow(b2.legs.leg2)).status).toBe('IN_TRANSIT');

    // Unload at B': the DROPOFF stop completes with the last item, and so does the route.
    for (const [index, { box }] of boxes.entries()) {
      await handle(box, trunkId, hcmcDockId, barcodes.get(box)!);
      const route = await routeNow(trunkId);
      expect(route.stops[1].status).toBe(
        index === boxes.length - 1 ? 'COMPLETED' : 'PROCESSING',
      );
      expect(route.status).toBe(
        index === boxes.length - 1 ? 'COMPLETED' : 'IN_PROGRESS',
      );
    }
    const done = await routeNow(trunkId);
    expect(logKeys(done)).toEqual(['planned', 'inProgress', 'completed']);
    expect(done.stops.map((stop) => logKeys(stop))).toEqual([
      ['pending', 'processing', 'completed'],
      ['pending', 'processing', 'completed'],
    ]);
    for (const b of [b1, b2]) {
      expect((await shipmentNow(b.legs.leg2)).status).toBe('COMPLETED');
      expect((await shipmentNow(b.root.id)).status).toBe('AT_DOCK');
    }
  }, 120_000);

  // ---------- event time, and recovery after a crash ----------

  describe('event time and recovery', () => {
    const longAgo = () => new Date(Date.now() - 120_000);
    const iso = (date: Date) => date.toISOString();
    const whenOf = (entry: Record<string, unknown>) =>
      (Object.values(entry)[0] as { when: Date }).when;
    const recent = (task: DockTask) => task.completedAt!;
    const tasksService = () =>
      moduleRef.get(DockTasksService, { strict: false });
    /** The last event the fake broker recorded. */
    const lastEvent = () => rabbit.queue[rabbit.queue.length - 1].fields;
    const taskNow = async (id: string) =>
      (await dockTaskModel.findOne({ id }).lean<DockTask>())!;

    /**
     * The booking was made long ago: its starting log entries (created, planned, pending)
     * move back, so that an action completed "two minutes ago" is after them, as it would be.
     */
    async function bookedLongAgo(): Promise<Booked> {
      const b = await book();
      const earlier = (log: Record<string, { when: Date }>[]) =>
        log.map((entry) => {
          const [key, value] = Object.entries(entry)[0];
          return {
            [key]: { when: new Date(value.when.getTime() - 3_600_000) },
          };
        });
      for (const route of await routeModel.collection.find().toArray()) {
        await routeModel.collection.updateOne(
          { _id: route._id },
          {
            $set: {
              statusChangeLog: earlier(route.statusChangeLog),
              stops: route.stops.map((stop: { statusChangeLog: never[] }) => ({
                ...stop,
                statusChangeLog: earlier(stop.statusChangeLog),
              })),
            },
          },
        );
      }
      for (const shipment of await shipmentModel.collection.find().toArray()) {
        await shipmentModel.collection.updateOne(
          { _id: shipment._id },
          { $set: { statusChangeLog: earlier(shipment.statusChangeLog) } },
        );
      }
      return b;
    }

    /** A scan-in of box 1 at dock A' whose scan is done; the photo is still to do. */
    async function scannedIn() {
      const b = await book();
      await pickedUp(b);
      const barcode = await labeled(b.box1, b.pickupRoute.id, hanoiDockId);
      const inbound = await pair(b.box1, b.pickupRoute.id, hanoiDockId);
      await scan(inbound.scan.id, barcode).expect(201);
      return { b, barcode, inbound };
    }

    it('logs the time the action was completed, not the time it was processed', async () => {
      const b = await bookedLongAgo();
      const hourAgo = new Date(Date.now() - 1_800_000);
      await post('/dock-tasks/confirm', adminToken, pickupBody(b)).expect(201);
      // The queue was blocked for an hour: the events reach the consumer late.
      for (const event of rabbit.queue) {
        event.fields.completedAt = iso(hourAgo);
      }
      await drain();

      const route = await routeNow(b.pickupRoute.id);
      const storeStop = route.stops.find(
        (stop) => stop.locationId === b.storeAId,
      )!;
      expect(logKeys(storeStop)).toEqual(['pending', 'completed']);
      expect(whenOf(storeStop.statusChangeLog[1])).toEqual(hourAgo);
      const leg = await shipmentNow(b.legs.leg1);
      expect(logKeys(leg)).toEqual(['created', 'inTransit']);
      expect(whenOf(leg.statusChangeLog[1])).toEqual(hourAgo);
      expect(storeStop.actualWindow.from).toEqual(hourAgo);
    });

    it('sends the later completion time of a scan and its photo, and stamps both as published', async () => {
      const { inbound } = await scannedIn();
      await photo(inbound.photo.id).expect(201);

      const scanDone = await taskNow(inbound.scan.id);
      const photoDone = await taskNow(inbound.photo.id);
      expect(lastEvent()).toMatchObject({
        action: 'SCAN_INBOUND',
        completedAt: iso(recent(photoDone)),
      });
      expect(recent(photoDone) >= recent(scanDone)).toBe(true);
      expect(scanDone.publishedAt).toBeInstanceOf(Date);
      expect(photoDone.publishedAt).toBeInstanceOf(Date);
    });

    it('keeps the status log in time order in the database', async () => {
      const b = await book();
      await pickedUp(b);
      const route = (await routeModel.findOne({ id: b.pickupRoute.id }))!;
      const stop = route.stops[0];
      const last = Object.values(
        stop.statusChangeLog[stop.statusChangeLog.length - 1],
      )[0].when;
      // A late event: it happened before the last entry.
      setStatus(
        stop,
        DeliveryPointStatus.FAILED,
        new Date(last.getTime() - 60_000),
      );
      await route.save();

      const saved = (await routeModel
        .findOne({ id: b.pickupRoute.id })
        .lean<Route>())!;
      const times = saved.stops[0].statusChangeLog.map((entry) =>
        whenOf(entry).getTime(),
      );
      expect(times).toEqual([...times].sort((x, y) => x - y));
      expect(logKeys(saved.stops[0]).includes('failed')).toBe(true);
    });

    it('leaves a task unpublished when the publish fails, and publishes it again once', async () => {
      const { inbound } = await scannedIn();
      rabbit.publishEvent.mockRejectedValueOnce(new Error('no confirm'));
      await photo(inbound.photo.id).expect(503);

      expect((await taskNow(inbound.scan.id)).publishedAt).toBeNull();
      expect((await taskNow(inbound.photo.id)).publishedAt).toBeNull();
      // A request that is still running is left alone.
      expect(await tasksService().republishUnpublished()).toBe(0);
      expect(keysQueued()).toEqual([]);

      await dockTaskModel.updateMany(
        { id: { $in: [inbound.scan.id, inbound.photo.id] } },
        { $set: { completedAt: longAgo() } },
      );
      expect(await tasksService().republishUnpublished()).toBe(1);
      expect(keysQueued()).toEqual(['dock.item.handled']);
      expect(lastEvent()).toMatchObject({ action: 'SCAN_INBOUND' });
      expect((await taskNow(inbound.scan.id)).publishedAt).toBeInstanceOf(Date);
      expect((await taskNow(inbound.photo.id)).publishedAt).toBeInstanceOf(
        Date,
      );

      // A second run finds nothing, and nothing is created twice.
      const tasks = await dockTaskModel.countDocuments();
      rabbit.queue = [];
      expect(await tasksService().republishUnpublished()).toBe(0);
      expect(keysQueued()).toEqual([]);
      expect(await dockTaskModel.countDocuments()).toBe(tasks);
    }, 30_000);

    it('recovers an action that stopped before the next tasks were made and before it was published', async () => {
      const { b, inbound } = await scannedIn();
      // The API stopped right after the photo was saved: nothing else happened.
      const done = longAgo();
      await dockTaskModel.updateOne(
        { id: inbound.photo.id },
        { $set: { status: 'COMPLETED', completedAt: done } },
      );
      await dockTaskModel.updateOne(
        { id: inbound.scan.id },
        { $set: { completedAt: done } },
      );
      expect((await pair(b.box1, b.trunkRoute.id, hanoiDockId)).count).toBe(0);

      expect(await tasksService().republishUnpublished()).toBe(1);
      expect(lastEvent()).toMatchObject({
        action: 'SCAN_INBOUND',
        completedAt: iso((await taskNow(inbound.photo.id)).completedAt!),
      });
      // The next pair exists now, and the chain goes on as usual.
      expect((await pair(b.box1, b.trunkRoute.id, hanoiDockId)).count).toBe(2);
      await drain();
      expect((await itemNow(b.box1)).status).toBe('AT_DOCK');
    }, 30_000);

    it('does not publish old tasks that have no publishedAt field', async () => {
      const { inbound } = await scannedIn();
      await photo(inbound.photo.id).expect(201);
      rabbit.queue = [];
      // Tasks written before the field existed have no value at all.
      await dockTaskModel.collection.updateMany(
        {},
        { $unset: { publishedAt: '' }, $set: { completedAt: longAgo() } },
      );
      expect(await tasksService().republishUnpublished()).toBe(0);
      expect(keysQueued()).toEqual([]);
    });

    it('publishes a missing and a found item again after a failed publish', async () => {
      const b = await book();
      await pickedUp(b);
      const missingBody = {
        routeId: b.pickupRoute.id,
        locationId: hanoiDockId,
        itemId: b.box2,
        note: 'Not in the truck',
      };
      rabbit.publishEvent.mockRejectedValueOnce(new Error('no confirm'));
      await post('/dock-tasks/missing', managerToken, missingBody).expect(503);
      const missing = (await dockTaskModel
        .findOne({ itemId: b.box2, type: DockTaskType.EXCEPTION })
        .lean<DockTask>())!;
      expect(missing.publishedAt).toBeNull();

      const missedAt = longAgo();
      await dockTaskModel.updateOne(
        { id: missing.id },
        { $set: { completedAt: missedAt } },
      );
      expect(await tasksService().republishUnpublished()).toBe(1);
      expect(lastEvent()).toMatchObject({
        action: 'MISSING',
        taskId: missing.id,
        completedAt: iso(missedAt),
      });
      expect((await taskNow(missing.id)).publishedAt).toBeInstanceOf(Date);
      await drain();
      expect((await itemNow(b.box2)).status).toBe('EXCEPTION');

      // Found: the request is accepted, the publish fails.
      rabbit.publishEvent.mockRejectedValueOnce(new Error('no confirm'));
      await post('/dock-tasks/found', operatorToken, {
        routeId: b.pickupRoute.id,
        locationId: hanoiDockId,
        itemId: b.box2,
      }).expect(503);
      expect((await taskNow(missing.id)).publishedAt).toBeNull();
      const foundAt = longAgo();
      await dockTaskModel.updateOne(
        { id: missing.id },
        { $set: { 'metadata.foundAt': foundAt } },
      );
      expect(await tasksService().republishUnpublished()).toBe(1);
      expect(lastEvent()).toMatchObject({
        action: 'FOUND',
        taskId: missing.id,
        completedAt: iso(foundAt),
      });
      await drain();
      expect((await itemNow(b.box2)).status).toBe('AT_DOCK');
      expect(await tasksService().republishUnpublished()).toBe(0);
    }, 30_000);

    it('notes a store confirmation until it is published, and recovers it after a crash', async () => {
      const b = await bookedLongAgo();
      rabbit.publishEvent.mockRejectedValueOnce(new Error('no confirm'));
      await post('/dock-tasks/confirm', sysAdminToken, pickupBody(b)).expect(
        503,
      );
      const noted = async () =>
        (await routeNow(b.pickupRoute.id)).stops.find(
          (stop) => stop.locationId === b.storeAId,
        )!.confirmPendingAt;
      expect(await noted()).toBeInstanceOf(Date);
      // A request that is still running is left alone.
      expect(await tasksService().republishUnpublished()).toBe(0);

      const confirmedAt = longAgo();
      await routeModel.updateOne(
        { id: b.pickupRoute.id },
        { $set: { 'stops.$[stop].confirmPendingAt': confirmedAt } },
        { arrayFilters: [{ 'stop.locationId': b.storeAId }] },
      );
      expect(await tasksService().republishUnpublished()).toBe(1);
      expect(rabbit.queue).toHaveLength(2);
      for (const event of rabbit.queue) {
        expect(event.fields).toMatchObject({
          action: 'MANUAL_PICKUP',
          completedAt: iso(confirmedAt),
        });
      }
      expect(await noted()).toBeNull();
      await drain();
      expect((await itemNow(b.box1)).status).toBe('IN_TRANSIT');
      const stop = (await routeNow(b.pickupRoute.id)).stops.find(
        (candidate) => candidate.locationId === b.storeAId,
      )!;
      expect(
        whenOf(stop.statusChangeLog[stop.statusChangeLog.length - 1]),
      ).toEqual(confirmedAt);
      expect(await tasksService().republishUnpublished()).toBe(0);
    }, 30_000);

    it('clears the note of a confirmation that went through', async () => {
      const b = await book();
      await post('/dock-tasks/confirm', sysAdminToken, pickupBody(b)).expect(
        201,
      );
      const stop = (await routeNow(b.pickupRoute.id)).stops.find(
        (candidate) => candidate.locationId === b.storeAId,
      )!;
      expect(stop.confirmPendingAt).toBeNull();
    });
  });

  describe('docks of a user', () => {
    /** An operator and a manager who work at one dock only. */
    async function staffAt(...locationIds: string[]) {
      const operator = await tokenFor(moduleRef, UserRole.DOCK_OPERATOR);
      const manager = await tokenFor(moduleRef, UserRole.DOCK_MANAGER);
      await assignDocks(moduleRef, operator, ...locationIds);
      await assignDocks(moduleRef, manager, ...locationIds);
      return { operator, manager };
    }

    it('lets a user act only at their own docks, and writes nothing when refused', async () => {
      const b = await book();
      await pickedUp(b);
      const hanoi = await staffAt(hanoiDockId);
      const hcmc = await staffAt(hcmcDockId);
      const inbound = await pair(b.box1, b.pickupRoute.id, hanoiDockId);
      const tasksBefore = await dockTaskModel.countDocuments();
      rabbit.publishEvent.mockClear();

      // The operator of the other dock may not label, scan or photograph here.
      await assign(inbound.scan.id, hcmc.operator).expect(403);
      await scan(inbound.scan.id, 'X', hcmc.operator).expect(403);
      await http()
        .post('/dock-tasks/photo')
        .set('Authorization', bearer(hcmc.operator))
        .field('taskId', inbound.photo.id)
        .attach('photo', PHOTO, {
          filename: 'item.jpg',
          contentType: 'image/jpeg',
        })
        .expect(403);
      // Nor may either of them mark an item missing or found there.
      for (const token of [hcmc.operator, hcmc.manager]) {
        const body = {
          routeId: b.pickupRoute.id,
          locationId: hanoiDockId,
          itemId: b.box1,
          note: 'Not here',
        };
        const refused = await post('/dock-tasks/missing', token, body).expect(
          403,
        );
        expect((refused.body as { message: string }).message).toBe(
          'You are not assigned to this dock.',
        );
        await post('/dock-tasks/found', token, body).expect(403);
      }
      expect(await dockTaskModel.countDocuments()).toBe(tasksBefore);
      expect(rabbit.publishEvent).not.toHaveBeenCalled();

      // The operator of this dock may.
      await assign(inbound.scan.id, hanoi.operator).expect(200);
    }, 30_000);

    it('lists the tasks of a dock only for a user of that dock', async () => {
      const b = await book();
      await pickedUp(b);
      const hanoi = await staffAt(hanoiDockId);
      const url = (dockId: string) =>
        `/dock-tasks?locationId=${dockId}&routeId=${b.pickupRoute.id}`;
      const list = (dockId: string, token: string) =>
        http().get(url(dockId)).set('Authorization', bearer(token));

      for (const token of [hanoi.operator, hanoi.manager, sysAdminToken]) {
        await list(hanoiDockId, token).expect(200);
      }
      await list(hcmcDockId, hanoi.operator).expect(403);
      await list(hcmcDockId, hanoi.manager).expect(403);
      // A SYS_ADMIN is not limited to docks.
      await list(hcmcDockId, sysAdminToken).expect(200);
    });

    it('shows the history of an item only to a user of a dock it has been to', async () => {
      const b = await book();
      await pickedUp(b);
      const history = (token: string) =>
        http()
          .get(`/dock-tasks/history?itemId=${b.box1}`)
          .set('Authorization', bearer(token));
      const elsewhere = await locationModel.create({
        name: 'Da Nang Cross-Dock',
        type: LocationType.CROSS_DOCK,
        address: {
          addressLine1: '1 Dock Road',
          postalCode: '000000',
          province: 'Hanoi',
        },
      });
      const hanoi = await staffAt(hanoiDockId);
      const away = await staffAt(elsewhere.toObject().id);

      await history(hanoi.operator).expect(200);
      await history(hanoi.manager).expect(200);
      await history(away.operator).expect(403);
      await history(away.manager).expect(403);
      await history(sysAdminToken).expect(200);
    });

    it('lets a user with no dock do nothing, but a SYS_ADMIN everything', async () => {
      const b = await book();
      await pickedUp(b);
      const none = await staffAt();
      const inbound = await pair(b.box1, b.pickupRoute.id, hanoiDockId);

      await assign(inbound.scan.id, none.operator).expect(403);
      await http()
        .get(
          `/dock-tasks?locationId=${hanoiDockId}&routeId=${b.pickupRoute.id}`,
        )
        .set('Authorization', bearer(none.manager))
        .expect(403);
      await assign(inbound.scan.id, sysAdminToken).expect(200);
    });
  });

  describe('dock stats', () => {
    const stats = (locationId: string, token: string, days?: number) =>
      http()
        .get(
          `/dock-tasks/stats?locationId=${locationId}${days === undefined ? '' : `&days=${days}`}`,
        )
        .set('Authorization', bearer(token));
    const today = () => new Date().toISOString().slice(0, 10);

    /** Both boxes through dock A' (in and out); at dock B' box 1 is missing, box 2 is scanned in. */
    async function busyDay() {
      const b = await book();
      await pickedUp(b);
      for (const box of [b.box1, b.box2]) {
        const barcode = await labeled(box, b.pickupRoute.id, hanoiDockId);
        await handle(box, b.pickupRoute.id, hanoiDockId, barcode);
        await handle(box, b.trunkRoute.id, hanoiDockId, barcode);
      }
      await markMissing(b, b.trunkRoute.id, hcmcDockId, b.box1);
      await drain();
      const barcode2 = (await itemNow(b.box2)).barcode!;
      await handle(b.box2, b.trunkRoute.id, hcmcDockId, barcode2);
      return b;
    }

    it('counts the scans of each day, zeros included, and not a scan closed by "mark missing"', async () => {
      await busyDay();

      const hanoi = (await stats(hanoiDockId, managerToken).expect(200))
        .body as DockStatsResponse;
      expect(hanoi.days).toBe(14);
      expect(hanoi.daily).toHaveLength(14);
      expect(hanoi.daily[13]).toEqual({
        date: today(),
        scannedIn: 2,
        scannedOut: 2,
      });
      expect(hanoi.daily[0]).toEqual({
        date: hanoi.daily[0].date,
        scannedIn: 0,
        scannedOut: 0,
      });

      // At dock B' only box 2 was scanned in; the scan-in of the missing box 1 is not a scan.
      const hcmc = (await stats(hcmcDockId, adminToken, 3).expect(200))
        .body as DockStatsResponse;
      expect(hcmc.daily).toHaveLength(3);
      expect(hcmc.daily[2]).toEqual({
        date: today(),
        scannedIn: 1,
        scannedOut: 0,
      });
    });

    it('measures the stops of the dock that were worked on and completed', async () => {
      await busyDay();

      const hanoi = (await stats(hanoiDockId, managerToken).expect(200))
        .body as DockStatsResponse;
      // Dock A' has two stops with two items each: PENDING, PROCESSING, COMPLETED.
      expect(hanoi.handling.stops).toBe(2);
      expect(hanoi.handling.averageMinutes).toBeGreaterThanOrEqual(0);
      expect(hanoi.handling.longestMinutes).toBeGreaterThanOrEqual(
        hanoi.handling.averageMinutes!,
      );

      // Dock B' unloaded box 2 after box 1 was marked missing: one stop, worked on and done.
      const hcmc = (await stats(hcmcDockId, managerToken).expect(200))
        .body as DockStatsResponse;
      expect(hcmc.handling.stops).toBe(1);
      expect(hcmc.handling.averageMinutes).toBeGreaterThanOrEqual(0);
    });

    it('counts the items lost at the dock, then found again', async () => {
      const b = await busyDay();

      const lost = (await stats(hcmcDockId, managerToken).expect(200))
        .body as DockStatsResponse;
      expect(lost.losses).toEqual({ missing: 1, found: 0, stillMissing: 1 });
      expect(
        (
          (await stats(hanoiDockId, managerToken).expect(200))
            .body as DockStatsResponse
        ).losses,
      ).toEqual({ missing: 0, found: 0, stillMissing: 0 });

      await foundAgain(b.trunkRoute.id, hcmcDockId, b.box1).expect(201);
      await drain();
      const found = (await stats(hcmcDockId, managerToken).expect(200))
        .body as DockStatsResponse;
      expect(found.losses).toEqual({ missing: 1, found: 1, stillMissing: 0 });
    }, 60_000);

    it('is for a SYS_ADMIN, an ADMIN and the DOCK_MANAGER of that dock only', async () => {
      const elsewhere = await locationModel.create({
        name: 'Danang Cross-Dock',
        type: LocationType.CROSS_DOCK,
        address: {
          addressLine1: '1 Dock Road',
          postalCode: '000000',
          province: 'Da Nang',
        },
      });
      await stats(hanoiDockId, sysAdminToken).expect(200);
      await stats(hanoiDockId, adminToken).expect(200);
      await stats(hanoiDockId, operatorToken).expect(403);
      await stats(elsewhere.toObject().id, managerToken).expect(403);
      await http()
        .get(`/dock-tasks/stats?locationId=${hanoiDockId}`)
        .expect(401);
    });

    it('refuses a bad location id or a period that is not 1 to 90 days', async () => {
      await stats('not-a-ulid', managerToken).expect(400);
      await stats(hanoiDockId, managerToken, 0).expect(400);
      await stats(hanoiDockId, managerToken, 91).expect(400);
      await stats(hanoiDockId, managerToken, 90).expect(200);
    });
  });
});
