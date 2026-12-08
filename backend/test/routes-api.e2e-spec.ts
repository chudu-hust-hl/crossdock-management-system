import { INestApplication, ValidationPipe } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { Model } from 'mongoose';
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
import {
  ROUTE_CREATED_BY,
  ROUTE_DRIVER_NAME,
  ROUTE_VEHICLE_PLATE,
} from '../src/modules/routes/route-assignment.constants';
import { RouteSlot } from '../src/modules/routes/enums/route-slot.enum';
import { RouteStatus } from '../src/modules/routes/enums/route-status.enum';
import { Route } from '../src/modules/routes/schemas/route.schema';
import { RoutesModule } from '../src/modules/routes/routes.module';
import { ShipmentStatus } from '../src/modules/shipments/enums/shipment-status.enum';
import { Shipment } from '../src/modules/shipments/schemas/shipment.schema';
import { UserRole } from '../src/modules/users/enums/user-role.enum';
import { User } from '../src/modules/users/schemas/user.schema';
import { bearer, tokenFor } from './utils/test-auth';
import { testDatabaseImports } from './utils/test-database';

// Integration test: requires MongoDB at MONGODB_URI. Uses its own database,
// which is emptied before each test and dropped afterwards.
const TEST_DB_NAME = 'cross_dock_management_test_routes_api';

describe('Routes API (integration)', () => {
  let app: INestApplication<App>;
  let routeModel: Model<Route>;
  let shipmentModel: Model<Shipment>;
  let locationModel: Model<Location>;
  let itemModel: Model<Item>;
  let dockTaskModel: Model<DockTask>;
  let models: Model<unknown>[];
  let managerToken: string;
  let adminToken: string;

  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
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

  async function makeLocation(
    name: string,
    type: LocationType,
    province: string,
  ): Promise<Location> {
    return locationModel.create({
      name,
      type,
      address: { addressLine1: '1 Dai Co Viet', province, postalCode: '10000' },
    });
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

  async function makeChild(input: {
    code: string;
    parentId: string;
    fromLocationId: string;
    toLocationId: string;
    status?: ShipmentStatus;
  }): Promise<Shipment> {
    return shipmentModel.create({
      code: input.code,
      parentId: input.parentId,
      status: input.status ?? ShipmentStatus.CREATED,
      deliveryInfos: [
        point(1, input.fromLocationId, DeliveryPointType.TRANSIT),
        point(2, input.toLocationId, DeliveryPointType.TRANSIT),
      ],
    });
  }

  async function makeRoute(input: {
    routeNumber: string;
    fromLocationId: string;
    toLocationId: string;
    shipmentIds?: string[];
    status?: RouteStatus;
    serviceDate?: string;
    slot?: RouteSlot;
    appointmentFrom?: string;
    items?: Route['items'];
    fromStatus?: DeliveryPointStatus;
    toStatus?: DeliveryPointStatus;
    deletedAt?: Date;
  }): Promise<Route> {
    const shipmentIds = input.shipmentIds ?? [];
    return routeModel.create({
      routeNumber: input.routeNumber,
      fromLocationId: input.fromLocationId,
      toLocationId: input.toLocationId,
      driverName: ROUTE_DRIVER_NAME,
      vehiclePlate: ROUTE_VEHICLE_PLATE,
      createdBy: ROUTE_CREATED_BY,
      status: input.status ?? RouteStatus.PLANNED,
      shipmentIds,
      stops: [
        {
          ...point(1, input.fromLocationId, DeliveryPointType.TRANSIT),
          ...(input.fromStatus && { status: input.fromStatus }),
          shipmentIds: [...shipmentIds],
        },
        {
          ...point(2, input.toLocationId, DeliveryPointType.TRANSIT),
          ...(input.toStatus && { status: input.toStatus }),
          shipmentIds: [...shipmentIds],
        },
      ],
      items: input.items ?? [],
      ...(input.serviceDate != null && { serviceDate: input.serviceDate }),
      ...(input.slot != null && { slot: input.slot }),
      appointment: {
        from: new Date(input.appointmentFrom ?? '2026-11-18T01:00:00.000Z'),
        to: new Date(
          new Date(
            input.appointmentFrom ?? '2026-11-18T01:00:00.000Z',
          ).getTime() +
            4 * 60 * 60 * 1000,
        ),
      },
      ...(input.deletedAt && { deletedAt: input.deletedAt }),
    });
  }

  it('lists non-deleted routes with filters, paging, and a missing location', async () => {
    const hanoi = await makeLocation(
      'Hanoi Dock',
      LocationType.CROSS_DOCK,
      'Hanoi',
    );
    const danang = await makeLocation(
      'Da Nang Dock',
      LocationType.CROSS_DOCK,
      'Da Nang',
    );
    const missingId = generateUlid();
    const sameFrom = '2026-11-17T01:00:00.000Z';
    const earlier = await makeRoute({
      routeNumber: 'R-0001-1126',
      fromLocationId: hanoi.id,
      toLocationId: danang.id,
      serviceDate: '2026-11-17',
      slot: RouteSlot.MORNING,
      appointmentFrom: sameFrom,
    });
    const laterSameTime = await makeRoute({
      routeNumber: 'R-0002-1126',
      fromLocationId: hanoi.id,
      toLocationId: danang.id,
      serviceDate: '2026-11-17',
      slot: RouteSlot.EVENING,
      appointmentFrom: sameFrom,
    });
    await makeRoute({
      routeNumber: 'R-0003-1126',
      fromLocationId: hanoi.id,
      toLocationId: danang.id,
      status: RouteStatus.IN_PROGRESS,
      serviceDate: '2026-11-18',
      slot: RouteSlot.MORNING,
      appointmentFrom: '2026-11-18T01:00:00.000Z',
    });
    await makeRoute({
      routeNumber: 'R-0004-1126',
      fromLocationId: missingId,
      toLocationId: danang.id,
      serviceDate: '2026-11-19',
      slot: RouteSlot.EVENING,
      appointmentFrom: '2026-11-19T11:00:00.000Z',
    });
    await makeRoute({
      routeNumber: 'R-0005-1126',
      fromLocationId: hanoi.id,
      toLocationId: danang.id,
      deletedAt: new Date(),
      appointmentFrom: '2026-11-16T01:00:00.000Z',
    });

    const listed = await http().get('/routes').expect(200);
    expect(listed.body).toMatchObject({ page: 1, limit: 20, total: 4 });
    expect(
      listed.body.items.map((row: { routeNumber: string }) => row.routeNumber),
    ).toEqual(['R-0001-1126', 'R-0002-1126', 'R-0003-1126', 'R-0004-1126']);
    expect(listed.body.items[0].id < listed.body.items[1].id).toBe(true);
    expect(earlier.id < laterSameTime.id).toBe(true);
    expect(listed.body.items[0]).toMatchObject({
      shipmentCount: 0,
      serviceDate: '2026-11-17',
      slot: 'MORNING',
      from: {
        id: hanoi.id,
        name: 'Hanoi Dock',
        type: 'CROSS_DOCK',
        province: 'Hanoi',
      },
      to: {
        id: danang.id,
        name: 'Da Nang Dock',
        type: 'CROSS_DOCK',
        province: 'Da Nang',
      },
    });
    expect(listed.body.items[3].from).toEqual({
      id: missingId,
      name: null,
      type: null,
      province: null,
      stopStatus: 'PENDING',
      pendingTaskCount: 0,
    });

    const planned = await http().get('/routes?status=PLANNED').expect(200);
    expect(planned.body.total).toBe(3);
    expect(
      planned.body.items.every(
        (row: { status: string }) => row.status === 'PLANNED',
      ),
    ).toBe(true);

    const byNumber = await http().get('/routes?routeNumber=r-0001').expect(200);
    expect(
      byNumber.body.items.map(
        (row: { routeNumber: string }) => row.routeNumber,
      ),
    ).toEqual(['R-0001-1126']);

    const byDate = await http()
      .get('/routes?serviceDate=2026-11-18')
      .expect(200);
    expect(
      byDate.body.items.map((row: { routeNumber: string }) => row.routeNumber),
    ).toEqual(['R-0003-1126']);

    const bySlot = await http().get('/routes?slot=EVENING').expect(200);
    expect(
      bySlot.body.items.map((row: { routeNumber: string }) => row.routeNumber),
    ).toEqual(['R-0002-1126', 'R-0004-1126']);

    await http().get('/routes?nope=1').expect(400);
  });

  it('returns the route with stop names and the root customer', async () => {
    const from = await makeLocation(
      'Hanoi Dock',
      LocationType.CROSS_DOCK,
      'Hanoi',
    );
    const to = await makeLocation(
      'Da Nang Dock',
      LocationType.CROSS_DOCK,
      'Da Nang',
    );
    const root = (
      await shipmentModel.create({
        code: 'S-0001-1126',
        customerName: 'Cong ty ABC',
        cost: 1000,
      })
    ).toObject();
    const item = await makeItem('T-0001-1126', root.id, 'A box of tea');
    await makeItem('T-0002-1126', root.id);
    const child = await makeChild({
      code: 'S-0002-1126',
      parentId: root.id,
      fromLocationId: from.id,
      toLocationId: to.id,
    });
    const route = await makeRoute({
      routeNumber: 'R-0001-1126',
      fromLocationId: from.id,
      toLocationId: to.id,
      shipmentIds: [child.id, generateUlid()],
      serviceDate: '2026-11-18',
      slot: RouteSlot.MORNING,
      // The second row names an item that does not exist: it is left out of the answer.
      items: [
        { itemId: item.id, shipmentId: child.id },
        { itemId: generateUlid(), shipmentId: child.id },
      ],
    });

    const response = await http().get(`/routes/${route.id}`).expect(200);
    expect(response.body.route).toMatchObject({
      id: route.id,
      routeNumber: 'R-0001-1126',
      fromLocationId: from.id,
      toLocationId: to.id,
    });
    expect(response.body.route.items).toEqual([
      {
        itemId: item.id,
        shipmentId: child.id,
        itemCode: 'T-0001-1126',
        barcode: 'B-0001-1126',
        description: 'A box of tea',
        itemUnit: 'BOX',
        weight: 2.5,
        weightUnit: 'KG',
      },
    ]);
    expect(response.body.locations).toEqual([
      expect.objectContaining({
        id: from.id,
        name: 'Hanoi Dock',
        type: 'CROSS_DOCK',
        address: expect.objectContaining({ province: 'Hanoi' }),
      }),
      expect.objectContaining({
        id: to.id,
        name: 'Da Nang Dock',
        type: 'CROSS_DOCK',
        address: expect.objectContaining({ province: 'Da Nang' }),
      }),
    ]);
    expect(response.body.shipments).toEqual([
      {
        id: child.id,
        code: 'S-0002-1126',
        status: 'CREATED',
        parentId: root.id,
        customerName: 'Cong ty ABC',
        itemCount: 2,
        lastStop: null,
      },
    ]);

    // The last stop is the drop-off of the root shipment.
    await shipmentModel.updateOne(
      { id: root.id },
      {
        $set: {
          deliveryInfos: [
            {
              sequence: 1,
              locationId: to.id,
              type: 'DROPOFF',
              status: 'PENDING',
              appointment: { from: null, to: null },
              actualWindow: { from: null, to: null },
            },
          ],
        },
      },
    );
    const withLastStop = await http().get(`/routes/${route.id}`).expect(200);
    expect(withLastStop.body.shipments[0].lastStop).toMatchObject({
      id: to.id,
      name: 'Da Nang Dock',
      address: expect.objectContaining({ province: 'Da Nang' }),
    });

    await http().get('/routes/not-a-ulid').expect(400);
    await http().get(`/routes/${generateUlid()}`).expect(404);
  });

  it('lists candidates that share the two ends and are not already on the route', async () => {
    const from = await makeLocation('A', LocationType.CROSS_DOCK, 'Hanoi');
    const to = await makeLocation('B', LocationType.CROSS_DOCK, 'Da Nang');
    const other = await makeLocation('C', LocationType.CROSS_DOCK, 'Hue');
    const root = (
      await shipmentModel.create({
        code: 'S-0001-1126',
        customerName: 'Cong ty ABC',
        cost: 1000,
      })
    ).toObject();
    await makeItem('T-0001-1126', root.id);
    await makeItem('T-0002-1126', root.id);
    const already = await makeChild({
      code: 'S-0002-1126',
      parentId: root.id,
      fromLocationId: from.id,
      toLocationId: to.id,
    });
    const differentEnds = await makeChild({
      code: 'S-0003-1126',
      parentId: root.id,
      fromLocationId: from.id,
      toLocationId: other.id,
    });
    const movable = await makeChild({
      code: 'S-0004-1126',
      parentId: root.id,
      fromLocationId: from.id,
      toLocationId: to.id,
    });
    const route = await makeRoute({
      routeNumber: 'R-0001-1126',
      fromLocationId: from.id,
      toLocationId: to.id,
      shipmentIds: [already.id],
    });
    await makeRoute({
      routeNumber: 'R-0002-1126',
      fromLocationId: from.id,
      toLocationId: to.id,
      shipmentIds: [movable.id],
      serviceDate: '2026-11-19',
      slot: RouteSlot.MORNING,
    });

    const response = await http()
      .get(`/routes/${route.id}/candidates`)
      .expect(200);
    expect(response.body).toEqual([
      {
        id: movable.id,
        code: 'S-0004-1126',
        parentCode: 'S-0001-1126',
        customerName: 'Cong ty ABC',
        itemCount: 2,
      },
    ]);
    expect(response.body.map((row: { id: string }) => row.id)).not.toContain(
      already.id,
    );
    expect(response.body.map((row: { id: string }) => row.id)).not.toContain(
      differentEnds.id,
    );

    const empty = await makeRoute({
      routeNumber: 'R-0003-1126',
      fromLocationId: other.id,
      toLocationId: from.id,
      serviceDate: '2026-11-20',
      slot: RouteSlot.EVENING,
    });
    await http().get(`/routes/${empty.id}/candidates`).expect(200).expect([]);
    await http().get(`/routes/${generateUlid()}/candidates`).expect(404);
  });

  it('moves a child, soft-deletes the emptied route, and carries its item rows over', async () => {
    const from = await makeLocation('A', LocationType.CROSS_DOCK, 'Hanoi');
    const to = await makeLocation('B', LocationType.CROSS_DOCK, 'Da Nang');
    const root = (
      await shipmentModel.create({
        code: 'S-0001-1126',
        customerName: 'Cong ty ABC',
        cost: 1000,
      })
    ).toObject();
    const item = await makeItem('T-0001-1126', root.id, 'A box of tea');
    const child = await makeChild({
      code: 'S-0002-1126',
      parentId: root.id,
      fromLocationId: from.id,
      toLocationId: to.id,
    });
    const source = await makeRoute({
      routeNumber: 'R-0001-1126',
      fromLocationId: from.id,
      toLocationId: to.id,
      shipmentIds: [child.id],
      serviceDate: '2026-11-18',
      slot: RouteSlot.MORNING,
      items: [{ itemId: item.id, shipmentId: child.id }],
    });
    const target = await makeRoute({
      routeNumber: 'R-0002-1126',
      fromLocationId: from.id,
      toLocationId: to.id,
      serviceDate: '2026-11-19',
      slot: RouteSlot.EVENING,
    });

    const response = await http()
      .post(`/routes/${target.id}/shipments`)
      .set('Authorization', bearer(managerToken))
      .send({ shipmentIds: [child.id] })
      .expect(200);

    expect(response.body.route.shipmentIds).toEqual([child.id]);
    expect(response.body.route.stops).toHaveLength(2);
    expect(response.body.route.stops[0]).toMatchObject({
      sequence: 1,
      locationId: from.id,
      shipmentIds: [child.id],
    });
    expect(response.body.route.stops[1]).toMatchObject({
      sequence: 2,
      locationId: to.id,
      shipmentIds: [child.id],
    });
    expect(response.body.route.driverName).toBe(ROUTE_DRIVER_NAME);
    expect(response.body.route.vehiclePlate).toBe(ROUTE_VEHICLE_PLATE);
    expect(response.body.shipments).toEqual([
      expect.objectContaining({
        id: child.id,
        customerName: 'Cong ty ABC',
        itemCount: 1,
      }),
    ]);

    // The stored row only says which item travels on which leg.
    const stored = await routeModel.findOne({ id: target.id }).lean();
    expect(stored?.items).toEqual([{ itemId: item.id, shipmentId: child.id }]);
    // The item's own data is read from the Item.
    expect(response.body.route.items).toEqual([
      {
        itemId: item.id,
        shipmentId: child.id,
        itemCode: 'T-0001-1126',
        barcode: 'B-0001-1126',
        description: 'A box of tea',
        itemUnit: 'BOX',
        weight: 2.5,
        weightUnit: 'KG',
      },
    ]);

    const emptied = await routeModel.findOne({ id: source.id }).lean();
    expect(emptied?.shipmentIds).toEqual([]);
    expect(emptied?.items).toEqual([]);
    expect(emptied?.deletedAt).toBeInstanceOf(Date);
    expect(emptied?.stops.every((stop) => stop.shipmentIds.length === 0)).toBe(
      true,
    );

    const still = await shipmentModel.findOne({ id: child.id }).lean();
    expect(still).toMatchObject({
      status: 'CREATED',
      parentId: root.id,
    });
    expect(await dockTaskModel.countDocuments()).toBe(0);
  });

  it('rejects the move when the route is not PLANNED', async () => {
    const { target, child, source } = await plannedPair(
      RouteStatus.IN_PROGRESS,
    );
    await http()
      .post(`/routes/${target.id}/shipments`)
      .set('Authorization', bearer(managerToken))
      .send({ shipmentIds: [child.id] })
      .expect(409);
    await expectUnchanged(source.id, target.id, child.id);
  });

  it('rejects the move when the child is not CREATED', async () => {
    const { target, child, source } = await plannedPair(
      RouteStatus.PLANNED,
      ShipmentStatus.IN_TRANSIT,
    );
    await http()
      .post(`/routes/${target.id}/shipments`)
      .set('Authorization', bearer(managerToken))
      .send({ shipmentIds: [child.id] })
      .expect(409);
    await expectUnchanged(source.id, target.id, child.id);
  });

  it('rejects the move when the child already has a dock task', async () => {
    const { target, child, source, item, from } = await plannedPair();
    await dockTaskModel.create({
      taskNumber: '0001-1126',
      itemId: item.id,
      shipmentId: child.id,
      routeId: source.id,
      locationId: from.id,
      type: DockTaskType.SCAN_INBOUND,
    });
    await http()
      .post(`/routes/${target.id}/shipments`)
      .set('Authorization', bearer(managerToken))
      .send({ shipmentIds: [child.id] })
      .expect(409);
    await expectUnchanged(source.id, target.id, child.id);
  });

  it('rejects the move for an ADMIN', async () => {
    const { target, child, source } = await plannedPair();
    await http()
      .post(`/routes/${target.id}/shipments`)
      .set('Authorization', bearer(adminToken))
      .send({ shipmentIds: [child.id] })
      .expect(403);
    await expectUnchanged(source.id, target.id, child.id);
  });

  async function plannedPair(
    targetStatus: RouteStatus = RouteStatus.PLANNED,
    childStatus: ShipmentStatus = ShipmentStatus.CREATED,
  ) {
    const from = await makeLocation('A', LocationType.CROSS_DOCK, 'Hanoi');
    const to = await makeLocation('B', LocationType.CROSS_DOCK, 'Da Nang');
    const root = (
      await shipmentModel.create({
        code: 'S-0009-1126',
        customerName: 'Cong ty ABC',
        cost: 1000,
      })
    ).toObject();
    const item = await makeItem('T-0009-1126', root.id, 'Tea');
    const child = await makeChild({
      code: 'S-0010-1126',
      parentId: root.id,
      fromLocationId: from.id,
      toLocationId: to.id,
      status: childStatus,
    });
    const source = await makeRoute({
      routeNumber: 'R-0008-1126',
      fromLocationId: from.id,
      toLocationId: to.id,
      shipmentIds: [child.id],
      serviceDate: '2026-11-18',
      slot: RouteSlot.MORNING,
    });
    const target = await makeRoute({
      routeNumber: 'R-0009-1126',
      fromLocationId: from.id,
      toLocationId: to.id,
      status: targetStatus,
      serviceDate: '2026-11-19',
      slot: RouteSlot.EVENING,
    });
    return { from, to, item, child, source, target };
  }

  async function expectUnchanged(
    sourceId: string,
    targetId: string,
    childId: string,
  ): Promise<void> {
    const source = await routeModel.findOne({ id: sourceId }).lean();
    const target = await routeModel.findOne({ id: targetId }).lean();
    expect(source?.deletedAt).toBeNull();
    expect(source?.shipmentIds).toEqual([childId]);
    expect(target?.shipmentIds).toEqual([]);
  }
  async function makeTask(input: {
    taskNumber: string;
    routeId: string;
    locationId: string;
    status?: DockTaskStatus;
    deletedAt?: Date;
  }): Promise<void> {
    await dockTaskModel.create({
      taskNumber: input.taskNumber,
      itemId: generateUlid(),
      shipmentId: generateUlid(),
      routeId: input.routeId,
      locationId: input.locationId,
      type: DockTaskType.SCAN_INBOUND,
      ...(input.status && { status: input.status }),
      ...(input.deletedAt && { deletedAt: input.deletedAt }),
    });
  }

  describe('a dock asks for the routes at one of its ends', () => {
    it('lists a dock–dock route outbound at its origin and inbound at its destination', async () => {
      const origin = await makeLocation(
        'Hanoi Dock',
        LocationType.CROSS_DOCK,
        'Hanoi',
      );
      const destination = await makeLocation(
        'Hai Phong Dock',
        LocationType.CROSS_DOCK,
        'Hai Phong',
      );
      const trunk = await makeRoute({
        routeNumber: 'R-0001-1126',
        fromLocationId: origin.id,
        toLocationId: destination.id,
        fromStatus: DeliveryPointStatus.PROCESSING,
        toStatus: DeliveryPointStatus.PENDING,
        shipmentIds: [generateUlid()],
        serviceDate: '2026-11-18',
        slot: RouteSlot.MORNING,
        appointmentFrom: '2026-11-18T01:00:00.000Z',
      });

      const outbound = await http()
        .get('/routes')
        .query({ fromLocationId: origin.id })
        .expect(200);
      expect(outbound.body).toMatchObject({ page: 1, limit: 20, total: 1 });
      expect(outbound.body.items).toEqual([
        expect.objectContaining({
          id: trunk.id,
          routeNumber: 'R-0001-1126',
          serviceDate: '2026-11-18',
          slot: RouteSlot.MORNING,
          shipmentCount: 1,
          from: expect.objectContaining({
            id: origin.id,
            stopStatus: DeliveryPointStatus.PROCESSING,
            pendingTaskCount: 0,
          }),
          to: expect.objectContaining({
            id: destination.id,
            name: 'Hai Phong Dock',
            type: LocationType.CROSS_DOCK,
            province: 'Hai Phong',
            stopStatus: DeliveryPointStatus.PENDING,
          }),
        }),
      ]);

      const inbound = await http()
        .get('/routes')
        .query({ toLocationId: destination.id })
        .expect(200);
      expect(inbound.body.items.map((row: { id: string }) => row.id)).toEqual([
        trunk.id,
      ]);
      // A dock is not both ends: the origin has nothing inbound.
      const none = await http()
        .get('/routes')
        .query({ toLocationId: origin.id })
        .expect(200);
      expect(none.body).toMatchObject({ total: 0, items: [] });
    });

    it('lists a store–dock route inbound at its dock, without a dock–dock slot', async () => {
      const store = await makeLocation(
        'Bac Bo Store',
        LocationType.STORE,
        'Hanoi',
      );
      const dock = await makeLocation(
        'Hanoi Dock',
        LocationType.CROSS_DOCK,
        'Hanoi',
      );
      const dedicated = await makeRoute({
        routeNumber: 'R-0002-1126',
        fromLocationId: store.id,
        toLocationId: dock.id,
        fromStatus: DeliveryPointStatus.COMPLETED,
        appointmentFrom: '2026-11-18T02:00:00.000Z',
      });

      const inbound = await http()
        .get('/routes')
        .query({ toLocationId: dock.id })
        .expect(200);
      expect(inbound.body.items).toEqual([
        expect.objectContaining({
          id: dedicated.id,
          from: expect.objectContaining({
            id: store.id,
            name: 'Bac Bo Store',
            type: LocationType.STORE,
            stopStatus: DeliveryPointStatus.COMPLETED,
          }),
          to: expect.objectContaining({
            id: dock.id,
            stopStatus: DeliveryPointStatus.PENDING,
          }),
        }),
      ]);
      expect(inbound.body.items[0]).not.toHaveProperty('serviceDate');
      expect(inbound.body.items[0]).not.toHaveProperty('slot');

      const outbound = await http()
        .get('/routes')
        .query({ fromLocationId: dock.id })
        .expect(200);
      expect(outbound.body).toMatchObject({ total: 0, items: [] });
    });

    it('combines the end with the other filters, pages and sorts by appointment', async () => {
      const dock = await makeLocation(
        'Hanoi Dock',
        LocationType.CROSS_DOCK,
        'Hanoi',
      );
      const store = await makeLocation(
        'Bac Bo Store',
        LocationType.STORE,
        'Hanoi',
      );
      const other = await makeLocation(
        'Hue Dock',
        LocationType.CROSS_DOCK,
        'Hue',
      );
      const late = await makeRoute({
        routeNumber: 'R-0001-1126',
        fromLocationId: other.id,
        toLocationId: dock.id,
        serviceDate: '2026-11-19',
        slot: RouteSlot.EVENING,
        appointmentFrom: '2026-11-19T10:00:00.000Z',
      });
      const early = await makeRoute({
        routeNumber: 'R-0002-1126',
        fromLocationId: store.id,
        toLocationId: dock.id,
        status: RouteStatus.IN_PROGRESS,
        appointmentFrom: '2026-11-18T01:00:00.000Z',
      });
      const middle = await makeRoute({
        routeNumber: 'R-0003-1126',
        fromLocationId: other.id,
        toLocationId: dock.id,
        serviceDate: '2026-11-18',
        slot: RouteSlot.MORNING,
        appointmentFrom: '2026-11-18T05:00:00.000Z',
      });
      await makeRoute({
        routeNumber: 'R-0004-1126',
        fromLocationId: other.id,
        toLocationId: dock.id,
        appointmentFrom: '2026-11-18T00:00:00.000Z',
        deletedAt: new Date('2026-11-01T00:00:00.000Z'),
      });
      await makeRoute({
        routeNumber: 'R-0005-1126',
        fromLocationId: other.id,
        toLocationId: other.id,
        appointmentFrom: '2026-11-18T00:30:00.000Z',
      });
      const ids = (body: unknown) =>
        (body as { items: { id: string }[] }).items.map((row) => row.id);

      const all = await http()
        .get('/routes')
        .query({ toLocationId: dock.id })
        .expect(200);
      expect(all.body.total).toBe(3);
      expect(ids(all.body)).toEqual([early.id, middle.id, late.id]);

      const planned = await http()
        .get('/routes')
        .query({ toLocationId: dock.id, status: RouteStatus.PLANNED })
        .expect(200);
      expect(ids(planned.body)).toEqual([middle.id, late.id]);
      const byNumber = await http()
        .get('/routes')
        .query({ toLocationId: dock.id, routeNumber: 'r-0003' })
        .expect(200);
      expect(ids(byNumber.body)).toEqual([middle.id]);
      const byDate = await http()
        .get('/routes')
        .query({ toLocationId: dock.id, serviceDate: '2026-11-19' })
        .expect(200);
      expect(ids(byDate.body)).toEqual([late.id]);
      const bySlot = await http()
        .get('/routes')
        .query({ toLocationId: dock.id, slot: RouteSlot.MORNING })
        .expect(200);
      expect(ids(bySlot.body)).toEqual([middle.id]);

      const secondPage = await http()
        .get('/routes')
        .query({ toLocationId: dock.id, page: 2, limit: 2 })
        .expect(200);
      expect(secondPage.body).toMatchObject({ page: 2, limit: 2, total: 3 });
      expect(ids(secondPage.body)).toEqual([late.id]);

      // Both ends at once keep only the routes with exactly those two ends.
      const both = await http()
        .get('/routes')
        .query({ fromLocationId: store.id, toLocationId: dock.id })
        .expect(200);
      expect(ids(both.body)).toEqual([early.id]);
    });

    it('counts only non-deleted PENDING tasks, per route and per end, in one grouped query', async () => {
      const origin = await makeLocation(
        'Hanoi Dock',
        LocationType.CROSS_DOCK,
        'Hanoi',
      );
      const destination = await makeLocation(
        'Hai Phong Dock',
        LocationType.CROSS_DOCK,
        'Hai Phong',
      );
      const store = await makeLocation(
        'Bac Bo Store',
        LocationType.STORE,
        'Hanoi',
      );
      const trunk = await makeRoute({
        routeNumber: 'R-0001-1126',
        fromLocationId: origin.id,
        toLocationId: destination.id,
        serviceDate: '2026-11-18',
        slot: RouteSlot.MORNING,
        shipmentIds: [generateUlid(), generateUlid()],
        appointmentFrom: '2026-11-18T03:00:00.000Z',
      });
      const dedicated = await makeRoute({
        routeNumber: 'R-0002-1126',
        fromLocationId: store.id,
        toLocationId: destination.id,
        toStatus: DeliveryPointStatus.PROCESSING,
        appointmentFrom: '2026-11-18T01:00:00.000Z',
      });
      const removed = new Date('2026-11-01T00:00:00.000Z');
      for (const [number, routeId, locationId, status, deletedAt] of [
        ['0001-1126', trunk.id, origin.id, undefined, undefined],
        ['0002-1126', trunk.id, origin.id, undefined, undefined],
        ['0003-1126', trunk.id, origin.id, DockTaskStatus.COMPLETED, undefined],
        ['0004-1126', trunk.id, origin.id, undefined, removed],
        ['0005-1126', trunk.id, destination.id, undefined, undefined],
        ['0006-1126', dedicated.id, store.id, undefined, undefined],
        [
          '0007-1126',
          dedicated.id,
          destination.id,
          DockTaskStatus.COMPLETED,
          undefined,
        ],
      ] as const) {
        await makeTask({
          taskNumber: number,
          routeId,
          locationId,
          status,
          deletedAt,
        });
      }

      const queries: string[] = [];
      const previous = mongoose.get('debug');
      mongoose.set('debug', (collection: string, method: string) => {
        queries.push(`${collection}.${method}`);
      });
      let inbound: request.Response;
      try {
        inbound = await http()
          .get('/routes')
          .query({ toLocationId: destination.id })
          .expect(200);
      } finally {
        mongoose.set('debug', previous);
      }

      const byId = new Map(
        (
          inbound.body.items as {
            id: string;
            from: { pendingTaskCount: number };
            to: { pendingTaskCount: number };
          }[]
        ).map((row) => [row.id, row]),
      );
      expect(byId.get(trunk.id)).toMatchObject({
        from: { pendingTaskCount: 2 },
        to: { pendingTaskCount: 1 },
      });
      expect(byId.get(dedicated.id)).toMatchObject({
        from: { pendingTaskCount: 1 },
        to: { pendingTaskCount: 0 },
      });
      expect(queries.filter((query) => query === 'locations.find')).toEqual([
        'locations.find',
      ]);
      expect(queries.filter((query) => query.startsWith('dock_tasks'))).toEqual(
        ['dock_tasks.aggregate'],
      );
    });

    it('answers an unknown end with an empty page, and rejects a bad id or the old parameters', async () => {
      const empty = await http()
        .get('/routes')
        .query({ toLocationId: generateUlid() })
        .expect(200);
      expect(empty.body).toMatchObject({ total: 0, items: [] });
      await http()
        .get('/routes')
        .query({ toLocationId: 'not-a-ulid' })
        .expect(400);
      await http()
        .get('/routes')
        .query({ fromLocationId: 'not-a-ulid' })
        .expect(400);
      const direction = await http()
        .get('/routes')
        .query({ toLocationId: generateUlid(), direction: 'inbound' })
        .expect(400);
      expect(JSON.stringify(direction.body)).toContain(
        'property direction should not exist',
      );
      await http().get(`/docks/${generateUlid()}/routes`).expect(404);
    });
  });
});
