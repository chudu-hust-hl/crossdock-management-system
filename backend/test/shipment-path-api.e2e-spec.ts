import { INestApplication, ValidationPipe } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Model } from 'mongoose';
import request from 'supertest';
import { App } from 'supertest/types';
import { generateUlid } from '../src/common/utils/ulid.util';
import { validationPipeOptions } from '../src/config/validation.config';
import { AuthModule } from '../src/modules/auth/auth.module';
import { Item } from '../src/modules/items/schemas/item.schema';
import { LocationType } from '../src/modules/locations/enums/location-type.enum';
import { Location } from '../src/modules/locations/schemas/location.schema';
import { Metadata } from '../src/modules/metadata/schemas/metadata.schema';
import { Route } from '../src/modules/routes/schemas/route.schema';
import { Province } from '../src/modules/routing/schemas/province.schema';
import { ShipmentResponse } from '../src/modules/shipments/dto/shipment-response.dto';
import { ShipmentViewResponse } from '../src/modules/shipments/dto/shipment-view-response.dto';
import { Shipment } from '../src/modules/shipments/schemas/shipment.schema';
import { ShipmentsModule } from '../src/modules/shipments/shipments.module';
import { UserRole } from '../src/modules/users/enums/user-role.enum';
import { bearer, tokenFor } from './utils/test-auth';
import { testDatabaseImports } from './utils/test-database';

// Integration test: requires MongoDB at MONGODB_URI. Uses its own database,
// which is emptied before each test and dropped afterwards.
const TEST_DB_NAME = 'cross_dock_management_test_shipment_path_api';

// cost = 20000 + 5000 × items + 3000 × kg; these take precedence over backend/.env.
process.env.PRICING_BASE_FEE = '20000';
process.env.PRICING_FEE_PER_ITEM = '5000';
process.env.PRICING_FEE_PER_KG = '3000';

const PICKUP = {
  from: '2026-11-10T01:00:00.000Z',
  to: '2026-11-10T03:00:00.000Z',
};
const DROPOFF = {
  from: '2026-11-12T06:00:00.000Z',
  to: '2026-11-12T10:00:00.000Z',
};
function store(name: string, postalCode: string, province: string) {
  return {
    name,
    contactName: `${name} Contact`,
    address: { addressLine1: `1 ${name} Street`, postalCode, province },
  };
}

/**
 * A routed booking goes Store A (Hanoi) → Store B (Ho Chi Minh City). An unrouted one
 * uses two other stores whose province matches nothing, so routing stops.
 */
function booking(_barcodePrefix: string, routed: boolean) {
  const [pickupStore, dropoffStore] = routed
    ? [
        store('Store A', '100000', 'Hanoi'),
        store('Store B', '700000', 'Ho Chi Minh City'),
      ]
    : [
        store('Store C', '100001', 'Nowhere'),
        store('Store D', '700001', 'Nowhere'),
      ];
  return {
    customerName: 'Cong ty TNHH ABC',
    pickup: { location: pickupStore, appointment: PICKUP },
    dropoff: { location: dropoffStore, appointment: DROPOFF },
    items: [
      {
        itemUnit: 'BOX',
        description: 'Carton of books',
        weight: 2.5,
        weightUnit: 'KG',
      },
      {
        itemUnit: 'PALLET',
        weight: 1,
        weightUnit: 'KG',
      },
    ],
  };
}

describe('Shipment path API (integration)', () => {
  let app: INestApplication<App>;
  let shipmentModel: Model<Shipment>;
  let locationModel: Model<Location>;
  let routeModel: Model<Route>;
  let models: Model<unknown>[];
  let dockA: string;
  let dockB: string;
  let dockC: string;
  let moduleRef: TestingModule;
  let adminToken: string;
  let managerToken: string;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ...testDatabaseImports(TEST_DB_NAME),
        AuthModule,
        ShipmentsModule,
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(validationPipeOptions));
    await app.init();
    shipmentModel = moduleRef.get(getModelToken(Shipment.name));
    locationModel = moduleRef.get(getModelToken(Location.name));
    routeModel = moduleRef.get(getModelToken(Route.name));
    models = [Shipment, Location, Item, Metadata, Province, Route].map(
      (model) => moduleRef.get<Model<unknown>>(getModelToken(model.name)),
    );
    await Promise.all(models.map((model) => model.init()));
    adminToken = await tokenFor(moduleRef, UserRole.ADMIN);
    managerToken = await tokenFor(moduleRef, UserRole.DOCK_MANAGER);
  });

  beforeEach(async () => {
    await Promise.all(models.map((model) => model.deleteMany({})));
    const docks = await locationModel.create(
      ['Dock A', 'Dock B', 'Dock C'].map((name) => ({
        name,
        type: LocationType.CROSS_DOCK,
        address: {
          addressLine1: '1 Dock Road',
          postalCode: '000000',
          province: name,
        },
      })),
    );
    [dockA, dockB, dockC] = docks.map((dock) => dock.toObject().id);
  });

  afterAll(async () => {
    await shipmentModel.db.dropDatabase();
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  /** An unrouted booking: its stores match no province, so it has no legs. */
  async function book(): Promise<ShipmentResponse> {
    const response = await http()
      .post('/shipments/book')
      .set('Authorization', bearer(adminToken))
      .send(booking('x', false))
      .expect(201);
    return response.body as ShipmentResponse;
  }

  const setDocks = (
    id: string,
    dockLocationIds: string[],
    token = adminToken,
  ) =>
    http()
      .put(`/shipments/${id}/path`)
      .set('Authorization', bearer(token))
      .send({ dockLocationIds });

  const pathOf = (view: ShipmentViewResponse) =>
    [...view.shipment.deliveryInfos]
      .sort((left, right) => left.sequence - right.sequence)
      .map((info) => `${info.type}:${info.locationId}`);

  it('adds docks to an unrouted booking: legs and one route each', async () => {
    const root = await book();
    expect(root.childrenIds).toEqual([]);

    const view = (await setDocks(root.id, [dockA, dockB]).expect(200))
      .body as ShipmentViewResponse;
    expect(pathOf(view).map((point) => point.split(':')[0])).toEqual([
      'PICKUP',
      'TRANSIT',
      'TRANSIT',
      'DROPOFF',
    ]);
    expect(view.shipment.deliveryInfos.map((info) => info.sequence)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(view.children).toHaveLength(3);
    expect(view.shipment.childrenIds).toEqual(view.children.map((c) => c.id));
    expect(view.routes).toHaveLength(3);
    expect(view.lockedPoints).toBe(1);
    for (const leg of view.children) {
      expect(leg.parentId).toBe(root.id);
      expect(leg.status).toBe('CREATED');
    }
    expect(
      view.children.map((leg) =>
        leg.deliveryInfos.map((info) => info.locationId),
      ),
    ).toEqual([
      [view.shipment.deliveryInfos[0].locationId, dockA],
      [dockA, dockB],
      [dockB, view.shipment.deliveryInfos[3].locationId],
    ]);
  });

  it('moves and removes docks: stale legs and their routes go, kept legs stay', async () => {
    const root = await book();
    const first = (await setDocks(root.id, [dockA, dockB]).expect(200))
      .body as ShipmentViewResponse;
    const keptLeg = first.children[0].id;

    // [A, B] -> [A, C]: the first leg stays, the other two are replaced.
    const second = (await setDocks(root.id, [dockA, dockC]).expect(200))
      .body as ShipmentViewResponse;
    expect(second.children).toHaveLength(3);
    expect(second.children[0].id).toBe(keptLeg);
    expect(second.children[1].id).not.toBe(first.children[1].id);
    expect(await routeModel.countDocuments({ deletedAt: null })).toBe(3);
    const gone = await shipmentModel
      .find({ id: { $in: [first.children[1].id, first.children[2].id] } })
      .lean();
    expect(gone.every((leg) => leg.deletedAt)).toBe(true);

    // No docks: no legs and no routes, the two stores stay.
    const empty = (await setDocks(root.id, []).expect(200))
      .body as ShipmentViewResponse;
    expect(empty.children).toEqual([]);
    expect(empty.shipment.childrenIds).toEqual([]);
    expect(pathOf(empty)).toHaveLength(2);
    expect(await routeModel.countDocuments({ deletedAt: null })).toBe(0);
  });

  it('keeps the part of the path that has started', async () => {
    const root = await book();
    const view = (await setDocks(root.id, [dockA, dockB]).expect(200))
      .body as ShipmentViewResponse;
    await shipmentModel.updateOne(
      { id: view.children[0].id },
      { $set: { status: 'IN_TRANSIT' } },
    );
    const shown = (
      await http()
        .get(`/shipments/${root.id}`)
        .set('Authorization', bearer(adminToken))
        .expect(200)
    ).body as ShipmentViewResponse;
    expect(shown.lockedPoints).toBe(2);

    // The first dock is where the started leg ends: it cannot move or go.
    await setDocks(root.id, [dockB, dockA]).expect(409);
    await setDocks(root.id, []).expect(409);
    // After it, anything goes.
    const changed = (await setDocks(root.id, [dockA, dockC, dockB]).expect(200))
      .body as ShipmentViewResponse;
    expect(changed.children).toHaveLength(4);
    expect(changed.children[0].id).toBe(view.children[0].id);
    expect(changed.children[0].status).toBe('IN_TRANSIT');
  });

  it('keeps a leg whose route has left PLANNED', async () => {
    const root = await book();
    const view = (await setDocks(root.id, [dockA]).expect(200))
      .body as ShipmentViewResponse;
    await routeModel.updateOne(
      { shipmentIds: view.children[0].id },
      { $set: { status: 'IN_PROGRESS' } },
    );
    await setDocks(root.id, [dockB]).expect(409);
    await setDocks(root.id, [dockA]).expect(200);
  });

  it('refuses what is not a booking or not a cross-dock, and a dock twice', async () => {
    const root = await book();
    const store = await locationModel.create({
      name: 'A store',
      type: LocationType.STORE,
      address: { addressLine1: '1 Road', postalCode: '1', province: 'X' },
    });
    await setDocks(root.id, [store.toObject().id]).expect(409);
    await setDocks(root.id, [generateUlid()]).expect(404);
    await setDocks(root.id, [dockA, dockA]).expect(400);
    await setDocks(generateUlid(), [dockA]).expect(404);
    const view = (await setDocks(root.id, [dockA]).expect(200))
      .body as ShipmentViewResponse;
    await setDocks(view.children[0].id, [dockB]).expect(404);
    await http().put(`/shipments/${root.id}/path`).send({}).expect(401);
    await setDocks(root.id, [dockA], managerToken).expect(403);
    await http()
      .put(`/shipments/${root.id}/path`)
      .set('Authorization', bearer(adminToken))
      .send({})
      .expect(400);
    expect(
      (await shipmentModel.findOne({ id: root.id }).lean())?.childrenIds,
    ).toHaveLength(2);
  });
});
