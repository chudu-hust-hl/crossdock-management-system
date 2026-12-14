import {
  INestApplication,
  ServiceUnavailableException,
  ValidationPipe,
} from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Model, Types } from 'mongoose';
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
import { ShipmentPageResponse } from '../src/modules/shipments/dto/shipment-summary-response.dto';
import { ShipmentViewResponse } from '../src/modules/shipments/dto/shipment-view-response.dto';
import { Shipment } from '../src/modules/shipments/schemas/shipment.schema';
import { ShipmentCostService } from '../src/modules/shipments/shipment-cost.service';
import { ShipmentsModule } from '../src/modules/shipments/shipments.module';
import { UserRole } from '../src/modules/users/enums/user-role.enum';
import { bearer, tokenFor } from './utils/test-auth';
import { testDatabaseImports } from './utils/test-database';

// Integration test: requires MongoDB at MONGODB_URI. Uses its own database,
// which is emptied before each test and dropped afterwards.
const TEST_DB_NAME = 'cross_dock_management_test_shipment_edits_api';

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

describe('Shipment summary, view and update API (integration)', () => {
  let app: INestApplication<App>;
  let shipmentModel: Model<Shipment>;
  let locationModel: Model<Location>;
  let itemModel: Model<Item>;
  let routeModel: Model<Route>;
  let provinceModel: Model<Province>;
  let models: Model<unknown>[];
  let hanoiDockId: string;
  let hcmcDockId: string;
  let moduleRef: TestingModule;
  let adminToken: string;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ...testDatabaseImports(TEST_DB_NAME),
        AuthModule,
        ShipmentsModule,
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    // AppModule registers this pipe globally; this test module does not import AppModule.
    app.useGlobalPipes(new ValidationPipe(validationPipeOptions));
    await app.init();

    shipmentModel = moduleRef.get(getModelToken(Shipment.name));
    locationModel = moduleRef.get(getModelToken(Location.name));
    itemModel = moduleRef.get(getModelToken(Item.name));
    routeModel = moduleRef.get(getModelToken(Route.name));
    provinceModel = moduleRef.get(getModelToken(Province.name));
    models = [Shipment, Location, Item, Metadata, Province, Route].map(
      (model) => moduleRef.get<Model<unknown>>(getModelToken(model.name)),
    );
    await Promise.all(models.map((model) => model.init()));
    adminToken = await tokenFor(moduleRef, UserRole.ADMIN);
  });

  beforeEach(async () => {
    await Promise.all(models.map((model) => model.deleteMany({})));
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
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await shipmentModel.db.dropDatabase();
    await app.close();
  });

  const http = () => request(app.getHttpServer());
  /** The booking writes need an ADMIN (or SYS_ADMIN) token. */
  const asAdmin = () => ({
    post: (url: string) =>
      http().post(url).set('Authorization', bearer(adminToken)),
    put: (url: string) =>
      http().put(url).set('Authorization', bearer(adminToken)),
  });

  async function book(
    barcodePrefix: string,
    routed = true,
  ): Promise<ShipmentResponse> {
    const response = await asAdmin()
      .post('/shipments/book')
      .send(booking(barcodePrefix, routed))
      .expect(201);
    return response.body as ShipmentResponse;
  }

  /** The ids of a booking's Items, in item code order. */
  async function itemIdsOf(shipmentId: string): Promise<string[]> {
    const items = await itemModel
      .find({ shipmentId })
      .sort({ itemCode: 1 })
      .lean();
    return items.map((item) => item.id);
  }

  /** The rows of one item on every route, as `GET /routes/:id` shows them. */
  async function routeRowsOf(itemId: string) {
    const routes = await routeModel.find().lean<Route[]>();
    const rows: Array<Record<string, unknown>> = [];
    for (const route of routes) {
      const body = (
        await http()
          .get(`/routes/${route.id}`)
          .set('Authorization', bearer(adminToken))
          .expect(200)
      ).body as {
        route: { items: Array<Record<string, unknown>> };
      };
      rows.push(...body.route.items.filter((row) => row.itemId === itemId));
    }
    return rows;
  }

  async function view(id: string): Promise<ShipmentViewResponse> {
    return (
      await http()
        .get(`/shipments/${id}`)
        .set('Authorization', bearer(adminToken))
        .expect(200)
    ).body as ShipmentViewResponse;
  }

  async function routesOf(viewBody: ShipmentViewResponse) {
    const [storeToHub, hubToHub, hubToStore] = viewBody.children;
    const routes = await routeModel.find().lean<Route[]>();
    const carrying = (childId: string) =>
      routes.find((route) => route.shipmentIds.includes(childId))!;
    return {
      pickupRoute: carrying(storeToHub.id),
      trunkRoute: carrying(hubToHub.id),
      dropoffRoute: carrying(hubToStore.id),
    };
  }

  const setStatus = (id: string, status: string) =>
    shipmentModel.updateOne({ id }, { $set: { status } });

  describe('GET /shipments (summaries)', () => {
    it('describes each booking by its stores, appointments and items', async () => {
      const routed = await book('R');
      const itemIds = await itemIdsOf(routed.id);
      const page = (
        await http()
          .get('/shipments')
          .set('Authorization', bearer(adminToken))
          .expect(200)
      ).body as ShipmentPageResponse;

      expect(page.total).toBe(1);
      expect(page.items[0]).toEqual({
        id: routed.id,
        code: routed.code,
        status: 'CREATED',
        customerName: 'Cong ty TNHH ABC',
        cost: 40500,
        createdAt: routed.createdAt,
        origin: {
          id: routed.deliveryInfos[0].locationId,
          name: 'Store A',
          type: 'STORE',
          province: 'Hanoi',
        },
        destination: {
          id: routed.deliveryInfos[3].locationId,
          name: 'Store B',
          type: 'STORE',
          province: 'Ho Chi Minh City',
        },
        pickupAppointment: PICKUP,
        dropoffAppointment: DROPOFF,
        items: [
          expect.objectContaining({
            id: itemIds[0],
            itemUnit: 'BOX',
            weight: 2.5,
            weightUnit: 'KG',
          }),
          expect.objectContaining({
            id: itemIds[1],
            itemUnit: 'PALLET',
          }),
        ],
        routed: true,
      });
      expect(page.items[0]).not.toHaveProperty('deliveryInfos');
    });

    it('reads the Locations and Items of a whole page in one query each', async () => {
      await book('R');
      await book('U', false);
      const locationFind = jest.spyOn(locationModel, 'find');
      const itemFind = jest.spyOn(itemModel, 'find');

      const page = (
        await http()
          .get('/shipments')
          .set('Authorization', bearer(adminToken))
          .expect(200)
      ).body as ShipmentPageResponse;

      expect(page.items.map((row) => row.routed)).toEqual([false, true]);
      expect(page.items.every((row) => row.items.length === 2)).toBe(true);
      expect(locationFind).toHaveBeenCalledTimes(1);
      expect(itemFind).toHaveBeenCalledTimes(1);
    });

    it('keeps a missing Location as its id with a null name', async () => {
      const routed = await book('R');
      await locationModel.updateOne(
        { id: routed.deliveryInfos[0].locationId },
        { $set: { deletedAt: new Date() } },
      );

      const page = (
        await http()
          .get('/shipments')
          .set('Authorization', bearer(adminToken))
          .expect(200)
      ).body as ShipmentPageResponse;

      expect(page.items[0].origin).toEqual({
        id: routed.deliveryInfos[0].locationId,
        name: null,
        type: null,
        province: null,
      });
      expect(page.items[0].destination?.name).toBe('Store B');
    });
  });

  describe('GET /shipments/:id (booking view)', () => {
    it('assembles the booking with its Locations, Items, legs and routes', async () => {
      const routed = await book('R');

      const body = await view(routed.id);

      expect(body.shipment).toEqual(routed);
      expect(body.children.map((child) => child.id)).toEqual(
        routed.childrenIds,
      );
      expect(body.children.map((child) => child.parentId)).toEqual([
        routed.id,
        routed.id,
        routed.id,
      ]);
      expect(body.items.map((item) => item.id)).toEqual(
        await itemIdsOf(routed.id),
      );
      expect(body.items[0]).toMatchObject({
        barcode: null,
        description: 'Carton of books',
        itemUnit: 'BOX',
        status: 'CREATED',
        currentLocationId: routed.deliveryInfos[0].locationId,
        shipmentId: routed.id,
      });
      expect(body.items[0]).not.toHaveProperty('currentLegId');
      expect(body.locations.map((location) => location.id).sort()).toEqual(
        routed.deliveryInfos.map((info) => info.locationId).sort(),
      );
      expect(body.locations[0]).toHaveProperty('address');
      expect(body.routes).toHaveLength(3);
      for (const route of body.routes) {
        expect(route.stops.map((stop) => stop.type)).toEqual([
          'PICKUP',
          'DROPOFF',
        ]);
        expect(route).not.toHaveProperty('slot');
        expect(route).not.toHaveProperty('fromLocationId');
        expect(route.statusChangeLog).toEqual([
          { planned: { when: expect.any(String) } },
        ]);
      }
      expect(
        body.routes.find((route) => route.stops[0].locationId === hanoiDockId)!
          .stops[1].locationId,
      ).toBe(hcmcDockId);
      expect(Object.keys(body.routes[0].items[0]).sort()).toEqual([
        'barcode',
        'description',
        'itemCode',
        'itemId',
        'itemUnit',
        'shipmentId',
        'weight',
        'weightUnit',
      ]);
    });

    it('lists only the rows of its own booking on each route', async () => {
      const first = await book('R');
      const second = await book('S');

      const body = await view(first.id);

      // Every leg has its own route: two rows each, all of this booking's legs.
      expect(body.routes).toHaveLength(3);
      for (const route of body.routes) {
        const full = await routeModel.findOne({ id: route.id }).lean<Route>();
        expect(full!.items).toHaveLength(2);
        expect(route.items).toHaveLength(2);
        expect(
          route.items.every((row) =>
            body.children.some((child) => child.id === row.shipmentId),
          ),
        ).toBe(true);
      }
      expect((await view(second.id)).routes).toHaveLength(3);
      expect(await routeModel.countDocuments()).toBe(6);
    });

    it('returns empty children and routes for a booking routing could not route', async () => {
      const direct = await book('U', false);

      const body = await view(direct.id);

      expect(body.children).toEqual([]);
      expect(body.routes).toEqual([]);
      expect(body.locations).toHaveLength(2);
    });

    it('answers a child id or an unknown id with 404, and a non-ULID with 400', async () => {
      const routed = await book('R');

      await http()
        .get(`/shipments/${routed.childrenIds[0]}`)
        .set('Authorization', bearer(adminToken))
        .expect(404);
      await http()
        .get(`/shipments/${generateUlid()}`)
        .set('Authorization', bearer(adminToken))
        .expect(404);
      const invalid = await http()
        .get(`/shipments/${new Types.ObjectId().toString()}`)
        .set('Authorization', bearer(adminToken))
        .expect(400);
      expect((invalid.body as { message: string[] }).message).toEqual([
        'id must be a ULID',
      ]);
    });
  });

  describe('PUT /shipments/:id', () => {
    const pickup = {
      from: '2026-11-11T01:00:00.000Z',
      to: '2026-11-11T02:30:00.000Z',
    };
    const dropoff = {
      from: '2026-11-13T07:00:00.000Z',
      to: '2026-11-13T09:00:00.000Z',
    };
    const asDates = (w: { from: string; to: string }) => ({
      from: new Date(w.from),
      to: new Date(w.to),
    });
    const put = (id: string, body: object) =>
      asAdmin().put(`/shipments/${id}`).send(body);
    const messageOf = (response: { body: unknown }) =>
      (response.body as { message: string | string[] }).message;

    describe('customer name only', () => {
      it('changes the name and nothing else; the response is the booking view', async () => {
        const routed = await book('R');

        const response = await put(routed.id, {
          customerName: '  Cong ty XYZ ',
        }).expect(200);
        const body = response.body as ShipmentViewResponse;

        expect(body).toEqual(await view(routed.id));
        expect(body.shipment).toMatchObject({
          id: routed.id,
          customerName: 'Cong ty XYZ',
          cost: routed.cost,
          deliveryInfos: routed.deliveryInfos,
        });
        expect(body.children).toHaveLength(3);
        expect(body.items).toHaveLength(2);
      });
    });

    describe('appointments only', () => {
      it('writes the windows to the root, the store legs and their dedicated routes', async () => {
        const routed = await book('R');
        const before = await routesOf(await view(routed.id));

        const response = await put(routed.id, { pickup, dropoff }).expect(200);
        const body = response.body as ShipmentViewResponse;

        expect(body.shipment.customerName).toBe('Cong ty TNHH ABC');
        expect(body.shipment.deliveryInfos.map((i) => i.appointment)).toEqual([
          pickup,
          { from: null, to: null },
          { from: null, to: null },
          dropoff,
        ]);
        const [storeToHub, hubToHub, hubToStore] = body.children;
        expect(storeToHub.deliveryInfos.map((i) => i.appointment)).toEqual([
          pickup,
          { from: null, to: null },
        ]);
        expect(hubToHub.deliveryInfos.map((i) => i.appointment)).toEqual([
          { from: null, to: null },
          { from: null, to: null },
        ]);
        expect(hubToStore.deliveryInfos.map((i) => i.appointment)).toEqual([
          { from: null, to: null },
          dropoff,
        ]);

        const after = await routesOf(body);
        expect(after.pickupRoute.appointment).toEqual(asDates(pickup));
        expect(after.pickupRoute.stops.map((s) => s.appointment)).toEqual([
          asDates(pickup),
          before.pickupRoute.stops[1].appointment,
        ]);
        expect(after.dropoffRoute.appointment).toEqual(asDates(dropoff));
        expect(after.dropoffRoute.stops[1].appointment).toEqual(
          asDates(dropoff),
        );
        for (const route of [after.pickupRoute, after.dropoffRoute]) {
          expect(route.actualWindow).toEqual({ from: null, to: null });
          expect(route.stops.map((s) => s.status)).toEqual([
            'PENDING',
            'PENDING',
          ]);
        }
      });

      it('leaves a dock–dock route untouched', async () => {
        const routed = await book('R');
        const { trunkRoute: before } = await routesOf(await view(routed.id));

        const body = (await put(routed.id, { pickup, dropoff }).expect(200))
          .body as ShipmentViewResponse;
        const { trunkRoute: after } = await routesOf(body);

        expect(after).toMatchObject({
          appointment: before.appointment,
          stops: before.stops,
          updatedAt: before.updatedAt,
        });
      });

      it('updates only the two root points of a booking that was not routed', async () => {
        const direct = await book('U', false);

        const body = (await put(direct.id, { pickup, dropoff }).expect(200))
          .body as ShipmentViewResponse;

        expect(body.shipment.deliveryInfos.map((i) => i.appointment)).toEqual([
          pickup,
          dropoff,
        ]);
        expect(await shipmentModel.countDocuments()).toBe(1);
      });
    });

    describe('items only', () => {
      it('saves the item and recalculates the cost; the routes show the new data at once', async () => {
        const routed = await book('R');
        const [firstId, itemId] = await itemIdsOf(routed.id);

        const response = await put(routed.id, {
          items: [
            {
              itemId,
              description: 'Pallet of paper',
              weight: 11,
              weightUnit: 'KG',
              dimensions: { length: 120, width: 100, height: 90, unit: 'CM' },
            },
          ],
        }).expect(200);
        const body = response.body as ShipmentViewResponse;

        // 20000 + 5000 × 2 + 3000 × (2.5 + 11) = 70500
        expect(body.shipment.cost).toBe(70500);
        expect(body.shipment.customerName).toBe('Cong ty TNHH ABC');
        expect(body.items[1]).toMatchObject({
          id: itemId,
          barcode: null,
          description: 'Pallet of paper',
          itemUnit: 'PALLET',
          weight: 11,
          weightUnit: 'KG',
          dimensions: { length: 120, width: 100, height: 90, unit: 'CM' },
        });

        // The routes store no item data: they read it from the Item.
        const stored = await routeModel.find().lean<Route[]>();
        for (const route of stored) {
          for (const row of route.items) {
            expect(Object.keys(row).sort()).toEqual(['itemId', 'shipmentId']);
          }
        }
        const rows = await routeRowsOf(itemId);
        expect(rows).toHaveLength(3);
        for (const row of rows) {
          expect(row).toMatchObject({
            itemCode: body.items[1].itemCode,
            description: 'Pallet of paper',
            itemUnit: 'PALLET',
            weight: 11,
            weightUnit: 'KG',
          });
        }
        const untouched = await routeRowsOf(firstId);
        expect(untouched).toHaveLength(3);
        expect(untouched.every((row) => row.weight === 2.5)).toBe(true);
      });

      it('changes several items at once and prices them together', async () => {
        const routed = await book('R');
        const [firstId, secondId] = await itemIdsOf(routed.id);

        const body = (
          await put(routed.id, {
            items: [
              { itemId: firstId, weight: 4, weightUnit: 'KG' },
              { itemId: secondId, weight: 6, weightUnit: 'KG' },
            ],
          }).expect(200)
        ).body as ShipmentViewResponse;

        // 20000 + 5000 × 2 + 3000 × (4 + 6) = 60000
        expect(body.shipment.cost).toBe(60000);
        expect(body.items.map((item) => item.weight)).toEqual([4, 6]);
      });

      it('removes the description from the item with null; the routes show none either', async () => {
        const routed = await book('R');
        const [itemId] = await itemIdsOf(routed.id);

        const body = (
          await put(routed.id, {
            items: [{ itemId, description: null, itemUnit: 'BAG' }],
          }).expect(200)
        ).body as ShipmentViewResponse;

        expect(body.items[0]).not.toHaveProperty('description');
        expect(body.items[0]).toMatchObject({ itemUnit: 'BAG', weight: 2.5 });
        expect(body.shipment.cost).toBe(routed.cost);
        const rows = await routeRowsOf(itemId);
        expect(rows.map((row) => [row.itemUnit, row.description])).toEqual([
          ['BAG', null],
          ['BAG', null],
          ['BAG', null],
        ]);
      });
    });

    describe('customer, appointments and items together', () => {
      it('applies all three parts and answers with the updated view', async () => {
        const routed = await book('R');
        const [itemId] = await itemIdsOf(routed.id);

        const response = await put(routed.id, {
          customerName: 'Cong ty ALL',
          pickup,
          dropoff,
          items: [{ itemId, weight: 10, weightUnit: 'KG' }],
        }).expect(200);
        const body = response.body as ShipmentViewResponse;

        expect(body).toEqual(await view(routed.id));
        expect(body.shipment.customerName).toBe('Cong ty ALL');
        // 20000 + 5000 × 2 + 3000 × (10 + 1) = 63000
        expect(body.shipment.cost).toBe(63000);
        expect(body.shipment.deliveryInfos.map((i) => i.appointment)).toEqual([
          pickup,
          { from: null, to: null },
          { from: null, to: null },
          dropoff,
        ]);
        expect(body.items[0].weight).toBe(10);
        const { pickupRoute, dropoffRoute } = await routesOf(body);
        expect(pickupRoute.appointment).toEqual(asDates(pickup));
        expect(dropoffRoute.appointment).toEqual(asDates(dropoff));
      });
    });

    describe('rejected requests', () => {
      it('answers 400 for an empty body, and changes nothing', async () => {
        const routed = await book('R');

        const response = await put(routed.id, {}).expect(400);

        expect(messageOf(response)).toEqual([
          'Send at least one of customerName, pickup and dropoff, items',
        ]);
        expect((await view(routed.id)).shipment).toEqual(routed);
      });

      it.each([
        [
          'a pickup without a drop-off',
          { pickup },
          'pickup and dropoff must be sent together',
        ],
        [
          'a drop-off without a pickup',
          { dropoff },
          'pickup and dropoff must be sent together',
        ],
        [
          'an empty pickup window',
          { pickup: { from: pickup.from, to: pickup.from }, dropoff },
          'pickup.from must be before pickup.to',
        ],
        [
          'a pickup that ends after the drop-off starts',
          { pickup: { from: pickup.from, to: dropoff.to }, dropoff },
          'pickup.to must not be later than dropoff.from',
        ],
      ])(
        'rejects %s with 400, and changes nothing',
        async (_case, body, text) => {
          const routed = await book('R');

          const response = await put(routed.id, {
            customerName: 'Never saved',
            ...body,
          }).expect(400);

          expect(messageOf(response)).toEqual(expect.arrayContaining([text]));
          expect((await view(routed.id)).shipment).toEqual(routed);
        },
      );

      it('rejects a repeated itemId with 400', async () => {
        const routed = await book('R');
        const [itemId] = await itemIdsOf(routed.id);

        const response = await put(routed.id, {
          items: [
            { itemId, weight: 3, weightUnit: 'KG' },
            { itemId, weight: 4, weightUnit: 'KG' },
          ],
        }).expect(400);

        expect(messageOf(response)).toEqual([
          'items must not repeat an itemId',
        ]);
        const item = await itemModel.findOne({ id: itemId }).lean();
        expect(item!.weight).toBe(2.5);
      });

      it.each([
        [
          'a blank name',
          { customerName: ' ' },
          'customerName should not be empty',
        ],
        ['an empty items list', { items: [] }, 'items should not be empty'],
        [
          'an item without itemId',
          { items: [{ weight: 5, weightUnit: 'KG' }] },
          'items.0.itemId must be a ULID',
        ],
        [
          'a barcode',
          { items: [{ itemId: generateUlid(), barcode: 'NEW' }] },
          'items.0.property barcode should not exist',
        ],
        [
          'a weight without its unit',
          { items: [{ itemId: generateUlid(), weight: 5 }] },
          'items.0.weightUnit must be one of the following values: KG, LB',
        ],
        [
          'another field',
          { customerName: 'X', cost: 1 },
          'property cost should not exist',
        ],
      ])('rejects %s with 400', async (_case, body, text) => {
        const routed = await book('R');

        const response = await put(routed.id, body).expect(400);

        expect(messageOf(response)).toEqual(expect.arrayContaining([text]));
      });

      it('answers 404 for an item of another booking and writes nothing else', async () => {
        const routed = await book('R');
        const other = await book('O', false);
        const [otherItemId] = await itemIdsOf(other.id);

        const response = await put(routed.id, {
          customerName: 'Never saved',
          pickup,
          dropoff,
          items: [{ itemId: otherItemId, weight: 5, weightUnit: 'KG' }],
        }).expect(404);

        expect(messageOf(response)).toBe(
          `Item ${otherItemId} is not on booking ${routed.code}`,
        );
        const item = await itemModel.findOne({ id: otherItemId }).lean();
        expect(item!.weight).toBe(2.5);
        expect((await view(routed.id)).shipment).toEqual(routed);
      });

      it('answers 404 for a child id', async () => {
        const routed = await book('R');

        await put(routed.childrenIds[0], { customerName: 'X' }).expect(404);
      });

      it('answers 400 for an id that is not a ULID', async () => {
        const response = await put(new Types.ObjectId().toString(), {
          customerName: 'X',
        }).expect(400);

        expect(messageOf(response)).toEqual(['id must be a ULID']);
      });

      it.each([
        ['IN_TRANSIT', { customerName: 'X' }],
        ['CANCELLED', { pickup, dropoff }],
        ['AT_DOCK', { items: [{ weight: 9, weightUnit: 'KG' }] }],
      ])(
        'answers 409 when the booking is %s, and changes nothing',
        async (status, body) => {
          const routed = await book('R');
          const [itemId] = await itemIdsOf(routed.id);
          await setStatus(routed.id, status);
          const sent =
            'items' in body ? { items: [{ itemId, ...body.items[0] }] } : body;

          const response = await put(routed.id, sent).expect(409);

          expect(messageOf(response)).toBe(
            `Booking ${routed.code} is ${status}; the booking can no longer be edited`,
          );
          const root = await shipmentModel.findOne({ id: routed.id }).lean();
          expect(root!.customerName).toBe('Cong ty TNHH ABC');
          expect(root!.deliveryInfos[0].appointment.from).toEqual(
            new Date(PICKUP.from),
          );
          const item = await itemModel.findOne({ id: itemId }).lean();
          expect(item!.weight).toBe(2.5);
        },
      );

      it('answers 503 when pricing is not configured, and writes nothing', async () => {
        const routed = await book('R');
        const [itemId] = await itemIdsOf(routed.id);
        jest
          .spyOn(moduleRef.get(ShipmentCostService), 'calculate')
          .mockImplementation(() => {
            throw new ServiceUnavailableException('pricing');
          });

        await put(routed.id, {
          customerName: 'Never saved',
          pickup,
          dropoff,
          items: [{ itemId, weight: 9, weightUnit: 'KG' }],
        }).expect(503);

        expect((await view(routed.id)).shipment).toEqual(routed);
        const item = await itemModel.findOne({ id: itemId }).lean();
        expect(item!.weight).toBe(2.5);
      });
    });

    it('needs a token of a SYS_ADMIN or ADMIN: 401 without one, 403 for a dock role', async () => {
      const routed = await book('R');
      const operatorToken = await tokenFor(moduleRef, UserRole.DOCK_OPERATOR);
      const sysAdminToken = await tokenFor(moduleRef, UserRole.SYS_ADMIN);

      await http()
        .put(`/shipments/${routed.id}`)
        .send({ customerName: 'X' })
        .expect(401);
      const forbidden = await http()
        .put(`/shipments/${routed.id}`)
        .set('Authorization', bearer(operatorToken))
        .send({ customerName: 'X' })
        .expect(403);
      expect((forbidden.body as { message: string }).message).toBe(
        'Requires one of the roles: SYS_ADMIN, ADMIN',
      );
      await http()
        .put(`/shipments/${routed.id}`)
        .set('Authorization', bearer(sysAdminToken))
        .send({ customerName: 'Cong ty SYS' })
        .expect(200);

      expect((await view(routed.id)).shipment.customerName).toBe('Cong ty SYS');
    });

    it('no longer has the separate appointments and item endpoints', async () => {
      const routed = await book('R');
      const [itemId] = await itemIdsOf(routed.id);

      await put(`${routed.id}/appointments`, { pickup, dropoff }).expect(404);
      await put(`${routed.id}/items/${itemId}`, { weight: 5 }).expect(404);
    });
  });
});
