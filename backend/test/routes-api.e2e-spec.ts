import { INestApplication, ValidationPipe } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Model } from 'mongoose';
import request from 'supertest';
import { App } from 'supertest/types';
import { DeliveryPointStatus } from '../src/common/enums/delivery-point-status.enum';
import { DeliveryPointType } from '../src/common/enums/delivery-point-type.enum';
import { generateUlid } from '../src/common/utils/ulid.util';
import { validationPipeOptions } from '../src/config/validation.config';
import { AuthModule } from '../src/modules/auth/auth.module';
import { DockTaskStatus } from '../src/modules/dock-tasks/enums/dock-task-status.enum';
import { DockTaskType } from '../src/modules/dock-tasks/enums/dock-task-type.enum';
import { DockTask } from '../src/modules/dock-tasks/schemas/dock-task.schema';
import { ItemUnit } from '../src/modules/items/enums/item-unit.enum';
import { WeightUnit } from '../src/modules/items/enums/weight-unit.enum';
import { Item } from '../src/modules/items/schemas/item.schema';
import { LocationType } from '../src/modules/locations/enums/location-type.enum';
import { Location } from '../src/modules/locations/schemas/location.schema';
import { RouteStatus } from '../src/modules/routes/enums/route-status.enum';
import { RoutePageResponse } from '../src/modules/routes/dto/route-summary-response.dto';
import { RouteViewResponse } from '../src/modules/routes/dto/route-view-response.dto';
import { RoutesModule } from '../src/modules/routes/routes.module';
import {
  ROUTE_CREATED_BY,
  ROUTE_DRIVER_NAME,
  ROUTE_VEHICLE_PLATE,
} from '../src/modules/routes/route-assignment.constants';
import { Route } from '../src/modules/routes/schemas/route.schema';
import { ShipmentStatus } from '../src/modules/shipments/enums/shipment-status.enum';
import { Shipment } from '../src/modules/shipments/schemas/shipment.schema';
import { UserRole } from '../src/modules/users/enums/user-role.enum';
import { User } from '../src/modules/users/schemas/user.schema';
import { addDock, assignDocks, bearer, tokenFor } from './utils/test-auth';
import { testDatabaseImports } from './utils/test-database';

// Integration test: requires MongoDB at MONGODB_URI. Uses its own database,
// which is emptied before each test and dropped afterwards.
const TEST_DB_NAME = 'cross_dock_management_test_routes_api';

const PICKUP = DeliveryPointType.PICKUP;
const DROPOFF = DeliveryPointType.DROPOFF;

type StopInput = {
  type: DeliveryPointType;
  locationId: string;
  shipmentIds: string[];
  status?: DeliveryPointStatus;
  appointment?: { from: Date; to: Date };
};

describe('Routes API (integration)', () => {
  let app: INestApplication<App>;
  let moduleRef: TestingModule;
  let routeModel: Model<Route>;
  let shipmentModel: Model<Shipment>;
  let locationModel: Model<Location>;
  let itemModel: Model<Item>;
  let dockTaskModel: Model<DockTask>;
  let models: Model<unknown>[];
  let managerToken: string;
  let adminToken: string;
  let routeCounter = 0;
  let legCounter = 0;

  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [...testDatabaseImports(TEST_DB_NAME), AuthModule, RoutesModule],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(validationPipeOptions));
    await app.init();

    routeModel = moduleRef.get(getModelToken(Route.name));
    shipmentModel = moduleRef.get(getModelToken(Shipment.name));
    locationModel = moduleRef.get(getModelToken(Location.name));
    itemModel = moduleRef.get(getModelToken(Item.name));
    dockTaskModel = moduleRef.get(getModelToken(DockTask.name));
    models = [Route, Shipment, Location, Item, DockTask, User].map((model) =>
      moduleRef.get<Model<unknown>>(getModelToken(model.name)),
    );
    await Promise.all(models.map((model) => model.init()));
    managerToken = await tokenFor(moduleRef, UserRole.DOCK_MANAGER);
    adminToken = await tokenFor(moduleRef, UserRole.ADMIN);
  });

  afterAll(async () => {
    await routeModel.db.dropDatabase();
    await app.close();
  });

  beforeEach(async () => {
    // The manager works at every Location a test creates; see `makeLocation`.
    await assignDocks(moduleRef, managerToken);
    routeCounter = 0;
    legCounter = 0;
    await Promise.all(
      (
        [
          routeModel,
          shipmentModel,
          locationModel,
          itemModel,
          dockTaskModel,
        ] as Model<unknown>[]
      ).map((model) => model.deleteMany({})),
    );
  });

  // ---------- helpers ----------

  async function makeLocation(
    name: string,
    type: LocationType,
    province: string,
  ): Promise<Location> {
    const location = await locationModel.create({
      name,
      type,
      address: { addressLine1: '1 Dai Co Viet', province, postalCode: '10000' },
    });
    await addDock(moduleRef, managerToken, location.toObject().id);
    return location;
  }

  async function makeItem(
    itemCode: string,
    shipmentId: string,
    description?: string,
  ): Promise<Item> {
    return itemModel.create({
      itemCode,
      shipmentId,
      barcode: itemCode.replace(/^T-/, 'B-'),
      ...(description && { description }),
      itemUnit: ItemUnit.BOX,
      weight: 2.5,
      weightUnit: WeightUnit.KG,
    });
  }

  function point(
    sequence: number,
    locationId: string,
    type: DeliveryPointType,
  ) {
    return {
      sequence,
      locationId,
      type,
      appointment: { from: null, to: null },
      actualWindow: { from: null, to: null },
      status: 'PENDING',
    };
  }

  /** A booking (root shipment) with its items; legs are made with `makeLeg`. */
  async function makeBooking(n: number, childrenIds: string[] = []) {
    const root = (
      await shipmentModel.create({
        code: `S-${String(n).padStart(4, '0')}-1126`,
        customerName: `Customer ${n}`,
        cost: 1000,
        childrenIds,
      })
    ).toObject();
    const items = [
      await makeItem(`T-${n}001-1126`, root.id, 'A box of tea'),
      await makeItem(`T-${n}002-1126`, root.id),
    ];
    await shipmentModel.updateOne(
      { id: root.id },
      { itemIds: items.map((item) => item.id) },
    );
    return { root: { ...root, itemIds: items.map((item) => item.id) }, items };
  }

  async function makeLeg(input: {
    parentId: string;
    from: Location;
    to: Location;
    status?: ShipmentStatus;
  }): Promise<Shipment> {
    legCounter += 1;
    // Like booking: a new leg carries every Item of its root.
    const root = await shipmentModel
      .findOne({ id: input.parentId })
      .lean<Shipment>();
    return shipmentModel.create({
      code: `S-9${String(legCounter).padStart(3, '0')}-1126`,
      parentId: input.parentId,
      itemIds: root?.itemIds ?? [],
      status: input.status ?? ShipmentStatus.CREATED,
      deliveryInfos: [
        point(1, input.from.id, DeliveryPointType.TRANSIT),
        point(2, input.to.id, DeliveryPointType.TRANSIT),
      ],
    });
  }

  async function makeRoute(input: {
    stops: StopInput[];
    items?: Item[];
    status?: RouteStatus;
    appointmentFrom?: string;
    deletedAt?: Date;
  }): Promise<Route> {
    routeCounter += 1;
    const shipmentIds = [
      ...new Set(input.stops.flatMap((stop) => stop.shipmentIds)),
    ];
    const from = new Date(input.appointmentFrom ?? '2026-11-18T01:00:00.000Z');
    return routeModel.create({
      routeNumber: `R-${String(routeCounter).padStart(4, '0')}-1126`,
      driverName: ROUTE_DRIVER_NAME,
      vehiclePlate: ROUTE_VEHICLE_PLATE,
      createdBy: ROUTE_CREATED_BY,
      status: input.status ?? RouteStatus.PLANNED,
      shipmentIds,
      stops: input.stops.map((stop, index) => ({
        ...point(index + 1, stop.locationId, stop.type),
        shipmentIds: stop.shipmentIds,
        ...(stop.status && { status: stop.status }),
        ...(stop.appointment && { appointment: stop.appointment }),
      })),
      items: (input.items ?? []).flatMap((item) =>
        shipmentIds.map((shipmentId) => ({ itemId: item.id, shipmentId })),
      ),
      appointment: { from, to: new Date(from.getTime() + 4 * 3600 * 1000) },
      ...(input.deletedAt && { deletedAt: input.deletedAt }),
    });
  }

  /** A route that carries one leg: PICKUP at its first point, DROPOFF at its second. */
  async function routeFor(
    leg: Shipment,
    from: Location,
    to: Location,
    items: Item[],
    extra: { status?: RouteStatus; appointmentFrom?: string } = {},
  ): Promise<Route> {
    return makeRoute({
      stops: [
        { type: PICKUP, locationId: from.id, shipmentIds: [leg.id] },
        { type: DROPOFF, locationId: to.id, shipmentIds: [leg.id] },
      ],
      items,
      ...extra,
    });
  }

  async function makeTask(input: {
    taskNumber: string;
    routeId: string;
    locationId: string;
    shipmentId?: string;
    status?: DockTaskStatus;
    deletedAt?: Date;
  }): Promise<void> {
    await dockTaskModel.create({
      taskNumber: input.taskNumber,
      itemId: generateUlid(),
      shipmentId: input.shipmentId ?? generateUlid(),
      routeId: input.routeId,
      locationId: input.locationId,
      type: DockTaskType.SCAN_INBOUND,
      ...(input.status && { status: input.status }),
      ...(input.deletedAt && { deletedAt: input.deletedAt }),
    });
  }

  /**
   * Four docks and two routes: R1 carries leg L1 (Hai Phong to Ha Noi) of booking 1,
   * R2 carries leg L2 (Hung Yen to Ninh Binh) of booking 2.
   */
  async function world() {
    const hp = await makeLocation('Hai Phong', LocationType.CROSS_DOCK, 'HP');
    const hy = await makeLocation('Hung Yen', LocationType.CROSS_DOCK, 'HY');
    const hn = await makeLocation('Ha Noi', LocationType.CROSS_DOCK, 'HN');
    const nb = await makeLocation('Ninh Binh', LocationType.CROSS_DOCK, 'NB');
    const one = await makeBooking(1);
    const two = await makeBooking(2);
    const l1 = await makeLeg({ parentId: one.root.id, from: hp, to: hn });
    const l2 = await makeLeg({ parentId: two.root.id, from: hy, to: nb });
    const r1 = await routeFor(l1, hp, hn, one.items);
    const r2 = await routeFor(l2, hy, nb, two.items);
    return { hp, hy, hn, nb, one, two, l1, l2, r1, r2 };
  }

  const put = (id: string, body: object, token = managerToken) =>
    http().put(`/routes/${id}`).set('Authorization', bearer(token)).send(body);

  const view = async (id: string) =>
    (
      await http()
        .get(`/routes/${id}`)
        .set('Authorization', bearer(adminToken))
        .expect(200)
    ).body as RouteViewResponse;

  const stored = (id: string) => routeModel.findOne({ id }).lean<Route>();

  /** Every route as stored, to prove that a rejected request wrote nothing. */
  async function snapshot(): Promise<string> {
    const routes = await routeModel.find().sort({ id: 1 }).lean();
    const tasks = await dockTaskModel.countDocuments();
    return JSON.stringify({ routes, tasks });
  }

  const shape = (route: RouteViewResponse['route']) =>
    route.stops.map((stop) => [stop.sequence, stop.type, stop.locationId]);

  // ---------- GET /routes ----------

  describe('GET /routes', () => {
    it('lists non-deleted routes with their stops, filters and paging', async () => {
      const { hp, hn, nb, one, l1 } = await world();
      const missingId = generateUlid();
      const sameFrom = '2026-11-17T01:00:00.000Z';
      await routeModel.deleteMany({});
      routeCounter = 0;
      const first = await routeFor(l1, hp, hn, one.items, {
        appointmentFrom: sameFrom,
      });
      const second = await routeFor(l1, hp, nb, one.items, {
        appointmentFrom: sameFrom,
      });
      await routeFor(l1, hp, hn, one.items, {
        status: RouteStatus.IN_PROGRESS,
        appointmentFrom: '2026-11-18T01:00:00.000Z',
      });
      await makeRoute({
        stops: [
          { type: PICKUP, locationId: missingId, shipmentIds: [l1.id] },
          { type: DROPOFF, locationId: nb.id, shipmentIds: [l1.id] },
        ],
        appointmentFrom: '2026-11-19T11:00:00.000Z',
      });
      await routeFor(l1, hp, hn, one.items, {
        appointmentFrom: '2026-11-16T01:00:00.000Z',
      }).then((route) =>
        routeModel.updateOne({ id: route.id }, { deletedAt: new Date() }),
      );

      const listed = await http()
        .get('/routes')
        .set('Authorization', bearer(adminToken))
        .expect(200);
      const page = listed.body as RoutePageResponse;
      expect(page).toMatchObject({ page: 1, limit: 20, total: 4 });
      expect(page.items.map((row) => row.routeNumber)).toEqual([
        'R-0001-1126',
        'R-0002-1126',
        'R-0003-1126',
        'R-0004-1126',
      ]);
      expect(first.id < second.id).toBe(true);
      expect(page.items[0]).toMatchObject({
        shipmentCount: 1,
        driverName: ROUTE_DRIVER_NAME,
        stops: [
          {
            sequence: 1,
            type: 'PICKUP',
            locationId: hp.id,
            locationName: 'Hai Phong',
            locationType: 'CROSS_DOCK',
            province: 'HP',
            status: 'PENDING',
            pendingTaskCount: 0,
          },
          {
            sequence: 2,
            type: 'DROPOFF',
            locationId: hn.id,
            locationName: 'Ha Noi',
            status: 'PENDING',
          },
        ],
      });
      expect(page.items[0]).not.toHaveProperty('from');
      expect(page.items[0]).not.toHaveProperty('slot');
      expect(page.items[3].stops[0]).toMatchObject({
        locationId: missingId,
        locationName: null,
        locationType: null,
        province: null,
      });

      const planned = await http()
        .get('/routes?status=PLANNED')
        .set('Authorization', bearer(adminToken))
        .expect(200);
      expect((planned.body as RoutePageResponse).total).toBe(3);

      const byNumber = await http()
        .get('/routes?routeNumber=r-0001')
        .set('Authorization', bearer(adminToken))
        .expect(200);
      expect(
        (byNumber.body as RoutePageResponse).items.map((r) => r.routeNumber),
      ).toEqual(['R-0001-1126']);

      const paged = await http()
        .get('/routes?limit=2&page=2')
        .set('Authorization', bearer(adminToken))
        .expect(200);
      expect(
        (paged.body as RoutePageResponse).items.map((r) => r.routeNumber),
      ).toEqual(['R-0003-1126', 'R-0004-1126']);
    });

    it('filters by a stop Location and its type, for a dock screen', async () => {
      const { hp, hy, hn, nb, one, two, l1, l2 } = await world();
      await routeModel.deleteMany({});
      const toHn = await routeFor(l1, hp, hn, one.items);
      const fromHn = await routeFor(l2, hn, nb, two.items, {
        appointmentFrom: '2026-11-19T01:00:00.000Z',
      });
      await routeFor(l2, hy, nb, two.items, {
        appointmentFrom: '2026-11-20T01:00:00.000Z',
      });

      const at = async (query: string) =>
        (
          (
            await http()
              .get(`/routes?${query}`)
              .set('Authorization', bearer(adminToken))
              .expect(200)
          ).body as RoutePageResponse
        ).items.map((row) => row.id);

      expect(await at(`stopLocationId=${hn.id}`)).toEqual([toHn.id, fromHn.id]);
      expect(await at(`stopLocationId=${hn.id}&stopType=DROPOFF`)).toEqual([
        toHn.id,
      ]);
      expect(await at(`stopLocationId=${hn.id}&stopType=PICKUP`)).toEqual([
        fromHn.id,
      ]);
      expect(await at(`stopLocationId=${hp.id}&stopType=DROPOFF`)).toEqual([]);
      expect(await at(`stopType=PICKUP`)).toHaveLength(3);
      expect(await at(`stopLocationId=${generateUlid()}`)).toEqual([]);
      expect(
        await at(`stopLocationId=${hn.id}&stopType=PICKUP&status=COMPLETED`),
      ).toEqual([]);
    });

    it('rejects a bad id, a bad type and the removed parameters', async () => {
      for (const query of [
        'stopLocationId=nope',
        'stopType=TRANSIT',
        'direction=INBOUND',
        `fromLocationId=${generateUlid()}`,
        `toLocationId=${generateUlid()}`,
        'slot=MORNING',
        'serviceDate=2026-11-18',
        'nope=1',
      ]) {
        await http()
          .get(`/routes?${query}`)
          .set('Authorization', bearer(adminToken))
          .expect(400);
      }
    });

    it('counts only non-deleted PENDING tasks of this route, per Location, in each stop', async () => {
      const { hp, hn, r1, r2 } = await world();
      await makeTask({
        taskNumber: '0001-1126',
        routeId: r1.id,
        locationId: hp.id,
      });
      await makeTask({
        taskNumber: '0002-1126',
        routeId: r1.id,
        locationId: hp.id,
      });
      await makeTask({
        taskNumber: '0003-1126',
        routeId: r1.id,
        locationId: hp.id,
        status: DockTaskStatus.COMPLETED,
      });
      await makeTask({
        taskNumber: '0004-1126',
        routeId: r1.id,
        locationId: hp.id,
        deletedAt: new Date(),
      });
      await makeTask({
        taskNumber: '0005-1126',
        routeId: r2.id,
        locationId: hp.id,
      });

      const page = (
        await http()
          .get('/routes')
          .set('Authorization', bearer(adminToken))
          .expect(200)
      ).body as RoutePageResponse;
      const row = (id: string) => page.items.find((item) => item.id === id)!;

      expect(row(r1.id).stops.map((stop) => stop.pendingTaskCount)).toEqual([
        2, 0,
      ]);
      expect(row(r1.id).stops[1].locationId).toBe(hn.id);
      expect(row(r2.id).stops.map((stop) => stop.pendingTaskCount)).toEqual([
        0, 0,
      ]);
    });
  });

  // ---------- GET /routes/:id ----------

  describe('GET /routes/:id', () => {
    it('returns the stops with their log, the items, the legs and no warning', async () => {
      const { hp, hn, one, l1, r1 } = await world();
      // A row that names an item that does not exist is left out of the answer.
      await routeModel.updateOne(
        { id: r1.id },
        {
          $push: {
            items: { itemId: generateUlid(), shipmentId: l1.id },
          },
        },
      );

      const body = await view(r1.id);

      expect(body.route).toMatchObject({
        id: r1.id,
        routeNumber: 'R-0001-1126',
        status: 'PLANNED',
        shipmentIds: [l1.id],
      });
      expect(body.route).not.toHaveProperty('fromLocationId');
      expect(body.route.statusChangeLog).toEqual([
        { planned: { when: expect.any(String) } },
      ]);
      expect(body.route.stops).toEqual([
        expect.objectContaining({
          sequence: 1,
          type: 'PICKUP',
          locationId: hp.id,
          shipmentIds: [l1.id],
          status: 'PENDING',
          statusChangeLog: [{ pending: { when: expect.any(String) } }],
        }),
        expect.objectContaining({
          sequence: 2,
          type: 'DROPOFF',
          locationId: hn.id,
        }),
      ]);
      expect(body.route.items).toHaveLength(2);
      expect(body.route.items[0]).toEqual({
        itemId: one.items[0].id,
        shipmentId: l1.id,
        itemCode: one.items[0].itemCode,
        barcode: one.items[0].barcode,
        description: 'A box of tea',
        itemUnit: 'BOX',
        weight: 2.5,
        weightUnit: 'KG',
      });
      expect(body.locations.map((location) => location.name)).toEqual([
        'Hai Phong',
        'Ha Noi',
      ]);
      expect(body.shipments).toEqual([
        {
          id: l1.id,
          code: l1.code,
          status: 'CREATED',
          parentId: one.root.id,
          customerName: 'Customer 1',
          itemCount: 2,
          lastStop: null,
        },
      ]);
      expect(body.warnings).toEqual([]);

      await http()
        .get('/routes/not-a-ulid')
        .set('Authorization', bearer(adminToken))
        .expect(400);
      await http()
        .get(`/routes/${generateUlid()}`)
        .set('Authorization', bearer(adminToken))
        .expect(404);
    });

    it('lists a Location once when it is both a PICKUP and a DROPOFF stop', async () => {
      const { hp, hn, one, l1 } = await world();
      const route = await makeRoute({
        stops: [
          { type: PICKUP, locationId: hp.id, shipmentIds: [l1.id] },
          { type: DROPOFF, locationId: hn.id, shipmentIds: [l1.id] },
          { type: PICKUP, locationId: hn.id, shipmentIds: [] },
        ],
        items: one.items,
      });

      const body = await view(route.id);

      expect(body.route.stops).toHaveLength(3);
      expect(body.locations.map((location) => location.id)).toEqual([
        hp.id,
        hn.id,
      ]);
    });

    it('warns, without blocking, when a leg leaves before the previous hop arrives', async () => {
      const hp = await makeLocation('Hai Phong', LocationType.CROSS_DOCK, 'HP');
      const hn = await makeLocation('Ha Noi', LocationType.CROSS_DOCK, 'HN');
      const nb = await makeLocation('Ninh Binh', LocationType.CROSS_DOCK, 'NB');
      const { root, items } = await makeBooking(1);
      const first = await makeLeg({ parentId: root.id, from: hp, to: hn });
      const second = await makeLeg({ parentId: root.id, from: hn, to: nb });
      await shipmentModel.updateOne(
        { id: root.id },
        { childrenIds: [first.id, second.id] },
      );
      const arrival = {
        from: new Date('2026-11-18T01:00:00.000Z'),
        to: new Date('2026-11-18T05:00:00.000Z'),
      };
      await makeRoute({
        stops: [
          { type: PICKUP, locationId: hp.id, shipmentIds: [first.id] },
          {
            type: DROPOFF,
            locationId: hn.id,
            shipmentIds: [first.id],
            appointment: arrival,
          },
        ],
        items,
      });
      const early = await makeRoute({
        stops: [
          {
            type: PICKUP,
            locationId: hn.id,
            shipmentIds: [second.id],
            appointment: {
              from: new Date('2026-11-18T03:00:00.000Z'),
              to: new Date('2026-11-18T04:00:00.000Z'),
            },
          },
          { type: DROPOFF, locationId: nb.id, shipmentIds: [second.id] },
        ],
        items,
      });

      const warned = await view(early.id);
      expect(warned.warnings).toHaveLength(1);
      expect(warned.warnings[0]).toContain('previous leg');

      await routeModel.updateOne(
        { id: early.id },
        {
          $set: {
            'stops.0.appointment.from': new Date('2026-11-18T06:00:00.000Z'),
          },
        },
      );
      expect((await view(early.id)).warnings).toEqual([]);
    });
  });

  // ---------- PUT /routes/:id ----------

  describe('PUT /routes/:id', () => {
    it('builds the rows of an added leg from leg.itemIds, not from Item.shipmentId', async () => {
      const { l2, two, r1 } = await world();
      // The leg carries only one of the booking's two Items.
      await shipmentModel.updateOne(
        { id: l2.id },
        { itemIds: [two.items[0].id] },
      );

      const body = (
        await put(r1.id, { addShipmentCodes: [l2.code] }).expect(200)
      ).body as RouteViewResponse;

      const rows = body.route.items
        .filter((row) => row.shipmentId === l2.id)
        .map((row) => row.itemId);
      expect(rows).toEqual([two.items[0].id]);
    });

    it('adds an unrelated leg, takes it off its route and lets the stops be put in order', async () => {
      const { hp, hy, hn, nb, l1, l2, one, two, r1, r2 } = await world();

      const body = (
        await put(r1.id, {
          addShipmentCodes: [l2.code],
          stopOrder: [
            { type: 'PICKUP', locationId: hp.id },
            { type: 'PICKUP', locationId: hy.id },
            { type: 'DROPOFF', locationId: hn.id },
            { type: 'DROPOFF', locationId: nb.id },
          ],
        }).expect(200)
      ).body as RouteViewResponse;

      expect(shape(body.route)).toEqual([
        [1, 'PICKUP', hp.id],
        [2, 'PICKUP', hy.id],
        [3, 'DROPOFF', hn.id],
        [4, 'DROPOFF', nb.id],
      ]);
      expect(body.route.shipmentIds).toEqual([l1.id, l2.id]);
      expect(body.route.stops.map((stop) => stop.shipmentIds)).toEqual([
        [l1.id],
        [l2.id],
        [l1.id],
        [l2.id],
      ]);
      expect(body.route.stops.map((stop) => stop.status)).toEqual([
        'PENDING',
        'PENDING',
        'PENDING',
        'PENDING',
      ]);
      expect(body.route.stops[1].statusChangeLog).toEqual([
        { pending: { when: expect.any(String) } },
      ]);
      expect(body.route.status).toBe('PLANNED');
      expect(body.route.statusChangeLog).toHaveLength(1);
      expect(
        body.route.items.map((row) => [row.itemId, row.shipmentId]),
      ).toEqual([
        ...one.items.map((item) => [item.id, l1.id]),
        ...two.items.map((item) => [item.id, l2.id]),
      ]);
      expect(body.shipments.map((shipment) => shipment.id)).toEqual([
        l1.id,
        l2.id,
      ]);

      const old = await stored(r2.id);
      expect(old!.deletedAt).not.toBeNull();
      expect(old!.shipmentIds).toEqual([]);
      expect(old!.items).toEqual([]);
      // The same view comes back from GET.
      expect(await view(r1.id)).toEqual(body);
    });

    it('refuses a leg whose booking already has a leg on the route, and writes nothing', async () => {
      const { hn, nb, one, l1, r1, r2 } = await world();
      const sibling = await makeLeg({
        parentId: one.root.id,
        from: hn,
        to: nb,
      });
      const siblingRoute = await routeFor(sibling, hn, nb, one.items);
      const before = await snapshot();

      // A leg of booking one is already on r1.
      const refused = await put(r1.id, {
        addShipmentCodes: [sibling.code],
      }).expect(409);
      expect(JSON.stringify(refused.body)).toContain(sibling.code);
      expect(JSON.stringify(refused.body)).toContain(l1.code);
      // Two legs of booking one added in the same request, to a route of booking two.
      const together = await put(r2.id, {
        addShipmentCodes: [l1.code, sibling.code],
      }).expect(409);
      expect(JSON.stringify(together.body)).toContain(
        `Shipments ${l1.code} and ${sibling.code} are legs of the same booking`,
      );
      expect(await snapshot()).toBe(before);
      expect((await stored(siblingRoute.id))!.deletedAt).toBeNull();

      // Once the leg of booking one leaves r1 in the same request, its sibling may join.
      const body = (
        await put(r1.id, {
          addShipmentCodes: [sibling.code],
          removeShipmentIds: [l1.id],
        }).expect(200)
      ).body as RouteViewResponse;
      expect(body.route.shipmentIds).toEqual([sibling.id]);
      expect((await stored(siblingRoute.id))!.deletedAt).not.toBeNull();
    });

    it('places the stops of a new leg at the end when no order is sent', async () => {
      const { hp, hy, hn, nb, l2, r1 } = await world();

      const body = (
        await put(r1.id, { addShipmentCodes: [l2.code] }).expect(200)
      ).body as RouteViewResponse;

      expect(shape(body.route)).toEqual([
        [1, 'PICKUP', hp.id],
        [2, 'DROPOFF', hn.id],
        [3, 'PICKUP', hy.id],
        [4, 'DROPOFF', nb.id],
      ]);
    });

    it('lets legs with the same pick or drop Location share one stop', async () => {
      const { hp, hn, nb, l1, r1 } = await world();
      const three = await makeBooking(3);
      const l3 = await makeLeg({ parentId: three.root.id, from: hp, to: nb });
      await routeFor(l3, hp, nb, three.items);
      const four = await makeBooking(4);
      const l4 = await makeLeg({ parentId: four.root.id, from: hp, to: hn });
      const r4 = await routeFor(l4, hp, hn, four.items);

      const body = (
        await put(r1.id, { addShipmentCodes: [l3.code, l4.code] }).expect(200)
      ).body as RouteViewResponse;

      expect(shape(body.route)).toEqual([
        [1, 'PICKUP', hp.id],
        [2, 'DROPOFF', hn.id],
        [3, 'DROPOFF', nb.id],
      ]);
      expect(body.route.stops[0].shipmentIds).toEqual([l1.id, l3.id, l4.id]);
      expect(body.route.stops[1].shipmentIds).toEqual([l1.id, l4.id]);
      expect(body.route.stops[2].shipmentIds).toEqual([l3.id]);
      expect((await stored(r4.id))!.deletedAt).not.toBeNull();
      expect(await routeModel.countDocuments({ deletedAt: null })).toBe(2);
    });

    it('keeps the route of the leg that leaves, without the stop nobody uses', async () => {
      const { hp, hy, hn, nb, l1, l2 } = await world();
      const source = await makeRoute({
        stops: [
          { type: PICKUP, locationId: hp.id, shipmentIds: [l1.id] },
          { type: PICKUP, locationId: hy.id, shipmentIds: [l2.id] },
          { type: DROPOFF, locationId: hn.id, shipmentIds: [l1.id] },
          { type: DROPOFF, locationId: nb.id, shipmentIds: [l2.id] },
        ],
      });
      const target = await routeFor(
        await makeLeg({
          parentId: (await makeBooking(3)).root.id,
          from: hn,
          to: nb,
        }),
        hn,
        nb,
        [],
      );

      const moved = (
        await put(target.id, { addShipmentCodes: [l2.code] }).expect(200)
      ).body as RouteViewResponse;

      expect(moved.route.shipmentIds).toHaveLength(2);
      const left = await stored(source.id);
      expect(left!.deletedAt).toBeNull();
      expect(left!.shipmentIds).toEqual([l1.id]);
      expect(
        left!.stops.map((stop) => [stop.sequence, stop.type, stop.locationId]),
      ).toEqual([
        [1, 'PICKUP', hp.id],
        [2, 'DROPOFF', hn.id],
      ]);
    });

    it('takes a leg off and gives it a route of its own again', async () => {
      const { hp, hy, hn, nb, one, two, l1, l2 } = await world();
      const shared = await makeRoute({
        stops: [
          { type: PICKUP, locationId: hp.id, shipmentIds: [l1.id] },
          { type: PICKUP, locationId: hy.id, shipmentIds: [l2.id] },
          { type: DROPOFF, locationId: hn.id, shipmentIds: [l1.id] },
          { type: DROPOFF, locationId: nb.id, shipmentIds: [l2.id] },
        ],
      });
      await routeModel.updateOne(
        { id: shared.id },
        {
          items: [
            ...one.items.map((item) => ({
              itemId: item.id,
              shipmentId: l1.id,
            })),
            ...two.items.map((item) => ({
              itemId: item.id,
              shipmentId: l2.id,
            })),
          ],
        },
      );
      await routeModel.deleteMany({ id: { $ne: shared.id } });

      const body = (
        await put(shared.id, { removeShipmentIds: [l2.id] }).expect(200)
      ).body as RouteViewResponse;

      expect(shape(body.route)).toEqual([
        [1, 'PICKUP', hp.id],
        [2, 'DROPOFF', hn.id],
      ]);
      expect(body.route.shipmentIds).toEqual([l1.id]);
      expect(body.route.items.every((row) => row.shipmentId === l1.id)).toBe(
        true,
      );

      const own = await routeModel
        .find({ shipmentIds: l2.id, deletedAt: null })
        .lean<Route[]>();
      expect(own).toHaveLength(1);
      expect(own[0].id).not.toBe(shared.id);
      expect(own[0].status).toBe('PLANNED');
      expect(
        own[0].stops.map((stop) => [
          stop.type,
          stop.locationId,
          stop.shipmentIds,
        ]),
      ).toEqual([
        ['PICKUP', hy.id, [l2.id]],
        ['DROPOFF', nb.id, [l2.id]],
      ]);
      expect(own[0].items.map((row) => row.itemId).sort()).toEqual(
        two.items.map((item) => item.id).sort(),
      );
      expect(own[0].statusChangeLog).toEqual([
        { planned: { when: expect.any(Date) } },
      ]);
    });

    it('refuses to take off the only leg of a route, and writes nothing', async () => {
      const { l1, r1 } = await world();
      const before = await snapshot();

      const refused = await put(r1.id, { removeShipmentIds: [l1.id] }).expect(
        409,
      );

      expect(JSON.stringify(refused.body)).toContain(l1.code);
      expect(JSON.stringify(refused.body)).toContain('without a leg');
      expect(await snapshot()).toBe(before);
      expect((await stored(r1.id))!.deletedAt).toBeNull();
    });

    it('moves the only leg of a route by adding it to another route, and drops the old route', async () => {
      const { l1, l2, r1, r2 } = await world();

      const body = (
        await put(r2.id, { addShipmentCodes: [l1.code] }).expect(200)
      ).body as RouteViewResponse;

      expect(body.route.shipmentIds).toEqual([l2.id, l1.id]);
      expect((await stored(r1.id))!.deletedAt).not.toBeNull();
      const carrying = await routeModel
        .find({ shipmentIds: l1.id, deletedAt: null })
        .lean<Route[]>();
      expect(carrying.map((route) => route.id)).toEqual([r2.id]);
    });

    it('puts the stops in a new order, and rejects an order that is not exactly the stops', async () => {
      const { hp, hy, hn, nb, l1, l2 } = await world();
      const route = await makeRoute({
        stops: [
          { type: PICKUP, locationId: hp.id, shipmentIds: [l1.id] },
          { type: DROPOFF, locationId: hn.id, shipmentIds: [l1.id] },
          { type: PICKUP, locationId: hy.id, shipmentIds: [l2.id] },
          { type: DROPOFF, locationId: nb.id, shipmentIds: [l2.id] },
        ],
      });
      const order = [
        { type: 'PICKUP', locationId: hy.id },
        { type: 'PICKUP', locationId: hp.id },
        { type: 'DROPOFF', locationId: nb.id },
        { type: 'DROPOFF', locationId: hn.id },
      ];

      const before = await snapshot();
      await put(route.id, { stopOrder: order.slice(0, 3) }).expect(400);
      await put(route.id, {
        stopOrder: [...order.slice(0, 3), order[0]],
      }).expect(400);
      await put(route.id, {
        stopOrder: [
          { type: 'DROPOFF', locationId: hn.id },
          { type: 'PICKUP', locationId: hp.id },
          { type: 'PICKUP', locationId: hy.id },
          { type: 'DROPOFF', locationId: nb.id },
        ],
      }).expect(400);
      expect(await snapshot()).toBe(before);

      const body = (await put(route.id, { stopOrder: order }).expect(200))
        .body as RouteViewResponse;
      expect(shape(body.route)).toEqual([
        [1, 'PICKUP', hy.id],
        [2, 'PICKUP', hp.id],
        [3, 'DROPOFF', nb.id],
        [4, 'DROPOFF', hn.id],
      ]);
      expect(body.route.stops[0].shipmentIds).toEqual([l2.id]);
    });

    it('asks for stopOrder when the new leg cannot be placed in order by itself', async () => {
      const { hp, hy, hn, nb, l1, l2 } = await world();
      const route = await makeRoute({
        stops: [
          { type: PICKUP, locationId: hp.id, shipmentIds: [l1.id] },
          { type: DROPOFF, locationId: hn.id, shipmentIds: [l1.id] },
          { type: PICKUP, locationId: hy.id, shipmentIds: [l2.id] },
          { type: DROPOFF, locationId: nb.id, shipmentIds: [l2.id] },
        ],
      });
      // Booking 5's leg is picked up at Hung Yen (stop 3) and dropped at Ha Noi (stop 2).
      const five = await makeBooking(5);
      const l5 = await makeLeg({ parentId: five.root.id, from: hy, to: hn });
      await routeFor(l5, hy, hn, five.items);
      const before = await snapshot();

      const conflict = await put(route.id, {
        addShipmentCodes: [l5.code],
      }).expect(409);
      expect((conflict.body as { message: string[] }).message).toContain(
        'Send stopOrder to put the stops in an order that works',
      );
      expect(await snapshot()).toBe(before);

      const fixed = (
        await put(route.id, {
          addShipmentCodes: [l5.code],
          stopOrder: [
            { type: 'PICKUP', locationId: hp.id },
            { type: 'PICKUP', locationId: hy.id },
            { type: 'DROPOFF', locationId: hn.id },
            { type: 'DROPOFF', locationId: nb.id },
          ],
        }).expect(200)
      ).body as RouteViewResponse;
      expect(fixed.route.stops[1].shipmentIds).toEqual([l2.id, l5.id]);
    });

    describe('failStops', () => {
      it('marks a stop FAILED and moves the route on without touching legs or items', async () => {
        const { hp, hn, l1, one, r1 } = await world();

        const first = (
          await put(r1.id, {
            failStops: [{ type: 'DROPOFF', locationId: hn.id }],
          }).expect(200)
        ).body as RouteViewResponse;

        expect(first.route.stops.map((stop) => stop.status)).toEqual([
          'PENDING',
          'FAILED',
        ]);
        expect(first.route.stops[1].statusChangeLog).toEqual([
          { pending: { when: expect.any(String) } },
          { failed: { when: expect.any(String) } },
        ]);
        expect(first.route.status).toBe('IN_PROGRESS');
        expect(first.route.statusChangeLog).toEqual([
          { planned: { when: expect.any(String) } },
          { inProgress: { when: expect.any(String) } },
        ]);
        expect(
          (await shipmentModel.findOne({ id: l1.id }).lean())!.status,
        ).toBe('CREATED');
        expect(
          await itemModel.countDocuments({
            id: { $in: one.items.map((item) => item.id) },
            status: 'CREATED',
          }),
        ).toBe(2);

        const second = (
          await put(r1.id, {
            failStops: [{ type: 'PICKUP', locationId: hp.id }],
          }).expect(200)
        ).body as RouteViewResponse;
        expect(second.route.status).toBe('COMPLETED');
        expect(
          second.route.statusChangeLog.map((entry) => Object.keys(entry)[0]),
        ).toEqual(['planned', 'inProgress', 'completed']);
        expect((await stored(r1.id))!.actualWindow.to).not.toBeNull();
      });

      it('fails both stops in one request and logs each change once', async () => {
        const { hp, hn, r1 } = await world();

        const body = (
          await put(r1.id, {
            failStops: [
              { type: 'PICKUP', locationId: hp.id },
              { type: 'DROPOFF', locationId: hn.id },
            ],
          }).expect(200)
        ).body as RouteViewResponse;

        expect(body.route.status).toBe('COMPLETED');
        for (const stop of body.route.stops) {
          expect(
            stop.statusChangeLog.map((entry) => Object.keys(entry)[0]),
          ).toEqual(['pending', 'failed']);
        }
      });

      it('works on a route that is IN_PROGRESS, and rejects a stop that is already finished', async () => {
        const { hp, hn, l1, one } = await world();
        const route = await makeRoute({
          stops: [
            {
              type: PICKUP,
              locationId: hp.id,
              shipmentIds: [l1.id],
              status: DeliveryPointStatus.COMPLETED,
            },
            { type: DROPOFF, locationId: hn.id, shipmentIds: [l1.id] },
          ],
          items: one.items,
          status: RouteStatus.IN_PROGRESS,
        });
        const before = await snapshot();

        await put(route.id, {
          failStops: [{ type: 'PICKUP', locationId: hp.id }],
        }).expect(409);
        await put(route.id, {
          failStops: [{ type: 'PICKUP', locationId: hn.id }],
        }).expect(404);
        expect(await snapshot()).toBe(before);

        const body = (
          await put(route.id, {
            failStops: [{ type: 'DROPOFF', locationId: hn.id }],
          }).expect(200)
        ).body as RouteViewResponse;
        expect(body.route.status).toBe('COMPLETED');
        await put(route.id, {
          failStops: [{ type: 'DROPOFF', locationId: hn.id }],
        }).expect(409);
      });
    });

    describe('rejected requests write nothing', () => {
      it('answers 400 for an empty body, a shipment added and removed, repeated codes and a bad id', async () => {
        const { l1, l2, r1 } = await world();
        const before = await snapshot();

        await put(r1.id, {}).expect(400);
        await put(r1.id, {
          addShipmentCodes: [l1.code],
          removeShipmentIds: [l1.id],
        }).expect(400);
        await put(r1.id, { addShipmentCodes: [l2.code, l2.code] }).expect(400);
        await put(r1.id, { addShipmentCodes: [42] }).expect(400);
        await put(r1.id, { addShipmentCodes: [] }).expect(400);
        await put(r1.id, {
          stopOrder: [{ type: 'TRANSIT', locationId: l1.id }],
        }).expect(400);
        await put(r1.id, { unknown: true }).expect(400);
        await put('not-a-ulid', { addShipmentCodes: [l2.code] }).expect(400);
        expect(await snapshot()).toBe(before);
      });

      it('answers 404 for an unknown route or shipment code', async () => {
        const { r1 } = await world();
        const before = await snapshot();

        await put(generateUlid(), { failStops: [] }).expect(400);
        await put(generateUlid(), {
          addShipmentCodes: ['S-0000-0000'],
        }).expect(404);
        const unknown = await put(r1.id, {
          addShipmentCodes: ['S-0000-0000'],
        }).expect(404);
        expect((unknown.body as { message: string }).message).toBe(
          'Shipment S-0000-0000 not found',
        );
        expect(await snapshot()).toBe(before);
      });

      it('answers 409 when the route is not PLANNED', async () => {
        const { l2, r1 } = await world();
        for (const status of [
          RouteStatus.IN_PROGRESS,
          RouteStatus.COMPLETED,
          RouteStatus.CANCELLED,
        ]) {
          await routeModel.updateOne({ id: r1.id }, { status });
          const before = await snapshot();
          await put(r1.id, { addShipmentCodes: [l2.code] }).expect(409);
          await put(r1.id, { removeShipmentIds: [l2.id] }).expect(409);
          expect(await snapshot()).toBe(before);
        }
      });

      it('answers 409 for a shipment that is not CREATED, is a booking, or is already on the route', async () => {
        const { hp, hn, l1, r1 } = await world();
        const three = await makeBooking(3);
        const moving = await makeLeg({
          parentId: three.root.id,
          from: hp,
          to: hn,
          status: ShipmentStatus.IN_TRANSIT,
        });
        const before = await snapshot();

        await put(r1.id, { addShipmentCodes: [moving.code] }).expect(409);
        await put(r1.id, { addShipmentCodes: [three.root.code] }).expect(409);
        await put(r1.id, { addShipmentCodes: [l1.code] }).expect(409);
        expect(await snapshot()).toBe(before);
      });

      it('answers 409 for a leg with a dock task, and for a leg on a route that is not PLANNED', async () => {
        const { hp, l2, r1, r2 } = await world();
        await makeTask({
          taskNumber: '0001-1126',
          routeId: r2.id,
          locationId: hp.id,
          shipmentId: l2.id,
        });
        const before = await snapshot();
        await put(r1.id, { addShipmentCodes: [l2.code] }).expect(409);
        await put(r2.id, { removeShipmentIds: [l2.id] }).expect(409);
        expect(await snapshot()).toBe(before);

        await dockTaskModel.deleteMany({});
        await routeModel.updateOne(
          { id: r2.id },
          { status: RouteStatus.IN_PROGRESS },
        );
        const again = await snapshot();
        await put(r1.id, { addShipmentCodes: [l2.code] }).expect(409);
        expect(await snapshot()).toBe(again);
      });

      it('names the shipment by code in the message of a rejected request', async () => {
        const { hp, hn, l2, r1, r2 } = await world();
        const three = await makeBooking(3);
        const moving = await makeLeg({
          parentId: three.root.id,
          from: hp,
          to: hn,
          status: ShipmentStatus.IN_TRANSIT,
        });
        const message = async (body: object) =>
          ((await put(r1.id, body).expect(409)).body as { message: string })
            .message;

        expect(await message({ addShipmentCodes: [moving.code] })).toBe(
          `Shipment ${moving.code} is IN_TRANSIT, not CREATED`,
        );
        expect(
          await message({ addShipmentCodes: [three.root.code] }),
        ).toContain(`Shipment ${three.root.code} is a booking`);
        expect(await message({ removeShipmentIds: [l2.id] })).toBe(
          `Shipment ${l2.code} is not on route ${r1.routeNumber}`,
        );
        await makeTask({
          taskNumber: '0001-1126',
          routeId: r2.id,
          locationId: hp.id,
          shipmentId: l2.id,
        });
        expect(await message({ addShipmentCodes: [l2.code] })).toBe(
          `Shipment ${l2.code} already has a dock task`,
        );
      });

      it('answers 409 for a leg to remove that is not on the route', async () => {
        const { l2, r1 } = await world();
        const before = await snapshot();

        await put(r1.id, { removeShipmentIds: [l2.id] }).expect(409);
        expect(await snapshot()).toBe(before);
      });
    });

    it('needs a token of a SYS_ADMIN, an ADMIN or a DOCK_MANAGER', async () => {
      const { l2, r1 } = await world();
      const before = await snapshot();

      await http()
        .put(`/routes/${r1.id}`)
        .send({ addShipmentCodes: [l2.code] })
        .expect(401);
      const operatorToken = await tokenFor(moduleRef, UserRole.DOCK_OPERATOR);
      await put(r1.id, { addShipmentCodes: [l2.code] }, operatorToken).expect(
        403,
      );
      expect(await snapshot()).toBe(before);
    });

    it('no longer has POST /routes/:id/shipments', async () => {
      const { l2, r1 } = await world();

      await http()
        .post(`/routes/${r1.id}/shipments`)
        .set('Authorization', bearer(managerToken))
        .send({ shipmentIds: [l2.id] })
        .expect(404);
    });
  });

  // ---------- docks of a user ----------

  describe('docks of a user', () => {
    /** A user with this role who works at these docks only. */
    async function userAt(role: UserRole, ...locationIds: string[]) {
      const token = await tokenFor(moduleRef, role);
      await assignDocks(moduleRef, token, ...locationIds);
      return token;
    }
    const list = (token?: string) => {
      const call = http().get('/routes');
      return token ? call.set('Authorization', bearer(token)) : call;
    };

    it('needs a token to read routes', async () => {
      const { r1 } = await world();

      await list().expect(401);
      await http().get(`/routes/${r1.id}`).expect(401);
    });

    it('lists only the routes with a stop at one of the docks of the user', async () => {
      const { hp, hy, nb, r1, r2 } = await world();

      for (const role of [UserRole.DOCK_MANAGER, UserRole.DOCK_OPERATOR]) {
        const atHp = (await list(await userAt(role, hp.id)).expect(200))
          .body as RoutePageResponse;
        expect(atHp.items.map((route) => route.id)).toEqual([r1.id]);
        expect(atHp.total).toBe(1);

        // Two docks, two routes; a dock without a route, none.
        const both = (await list(await userAt(role, hp.id, nb.id)).expect(200))
          .body as RoutePageResponse;
        expect(both.items.map((route) => route.id).sort()).toEqual(
          [r1.id, r2.id].sort(),
        );
        const hyOnly = (await list(await userAt(role, hy.id)).expect(200))
          .body as RoutePageResponse;
        expect(hyOnly.items.map((route) => route.id)).toEqual([r2.id]);
        const none = (await list(await userAt(role)).expect(200))
          .body as RoutePageResponse;
        expect(none).toMatchObject({ items: [], total: 0 });
      }
      // A filter cannot reach past the docks of the user.
      const filtered = (
        await http()
          .get(`/routes?stopLocationId=${nb.id}`)
          .set(
            'Authorization',
            bearer(await userAt(UserRole.DOCK_MANAGER, hp.id)),
          )
          .expect(200)
      ).body as RoutePageResponse;
      expect(filtered.items).toEqual([]);

      // An ADMIN and a SYS_ADMIN see every route.
      for (const role of [UserRole.ADMIN, UserRole.SYS_ADMIN]) {
        const all = (await list(await userAt(role)).expect(200))
          .body as RoutePageResponse;
        expect(all.total).toBe(2);
      }
    });

    it('shows the detail of a route only to a user of one of its docks', async () => {
      const { hp, hn, r1, r2 } = await world();
      const get = (id: string, token: string) =>
        http().get(`/routes/${id}`).set('Authorization', bearer(token));

      for (const dock of [hp, hn]) {
        await get(r1.id, await userAt(UserRole.DOCK_OPERATOR, dock.id)).expect(
          200,
        );
      }
      const refused = await get(
        r2.id,
        await userAt(UserRole.DOCK_OPERATOR, hp.id),
      ).expect(403);
      expect((refused.body as { message: string }).message).toBe(
        'You are not assigned to this dock.',
      );
      await get(r2.id, await userAt(UserRole.ADMIN)).expect(200);
    });

    it('lets a DOCK_MANAGER change only a route that stops at one of their docks', async () => {
      const { hp, hy, l2, r1, r2 } = await world();
      const manager = await userAt(UserRole.DOCK_MANAGER, hp.id);
      const before = await snapshot();

      await put(
        r2.id,
        { failStops: [{ type: 'PICKUP', locationId: hy.id }] },
        manager,
      ).expect(403);
      expect(await snapshot()).toBe(before);

      await put(r1.id, { addShipmentCodes: [l2.code] }, manager).expect(200);
      expect((await stored(r1.id))!.shipmentIds).toContain(l2.id);
      // A SYS_ADMIN changes any route.
      await put(
        r1.id,
        { removeShipmentIds: [l2.id] },
        await userAt(UserRole.SYS_ADMIN),
      ).expect(200);
    });
  });
});
