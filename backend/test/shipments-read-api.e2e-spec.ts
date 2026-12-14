import { INestApplication, ValidationPipe } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Model, Types } from 'mongoose';
import request from 'supertest';
import { App } from 'supertest/types';
import { generateUlid } from '../src/common/utils/ulid.util';
import { validationPipeOptions } from '../src/config/validation.config';
import { AuthModule } from '../src/modules/auth/auth.module';
import { Item } from '../src/modules/items/schemas/item.schema';
import { Location } from '../src/modules/locations/schemas/location.schema';
import { Metadata } from '../src/modules/metadata/schemas/metadata.schema';
import { ShipmentResponse } from '../src/modules/shipments/dto/shipment-response.dto';
import { ShipmentPageResponse } from '../src/modules/shipments/dto/shipment-summary-response.dto';
import { ShipmentViewResponse } from '../src/modules/shipments/dto/shipment-view-response.dto';
import { Shipment } from '../src/modules/shipments/schemas/shipment.schema';
import { ShipmentsModule } from '../src/modules/shipments/shipments.module';
import { UserRole } from '../src/modules/users/enums/user-role.enum';
import { bearer, tokenFor } from './utils/test-auth';
import { testDatabaseImports } from './utils/test-database';

// Integration test: requires MongoDB at MONGODB_URI. Uses its own database,
// which is emptied before each test and dropped afterwards.
const TEST_DB_NAME = 'cross_dock_management_test_shipments_read_api';

// Test rates for the booking used in the detail test; they take precedence over backend/.env.
process.env.PRICING_BASE_FEE = '20000';
process.env.PRICING_FEE_PER_ITEM = '5000';
process.env.PRICING_FEE_PER_KG = '3000';

// References are ULIDs; the Locations and Items do not need to exist for listing.
const STORE_A = generateUlid();
const STORE_B = generateUlid();
const CROSS_DOCK = generateUlid();

function stops(...locationIds: string[]) {
  return locationIds.map((locationId, index) => ({
    sequence: index + 1,
    locationId,
    type:
      index === 0
        ? 'PICKUP'
        : index === locationIds.length - 1
          ? 'DROPOFF'
          : 'TRANSIT',
  }));
}

describe('Shipments read API (integration)', () => {
  let app: INestApplication<App>;
  let shipmentModel: Model<Shipment>;
  let models: Model<unknown>[];
  let rootId: string;
  let deletedId: string;
  let legId: string;
  let adminToken: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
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
    models = [Shipment, Location, Item, Metadata].map((model) =>
      moduleRef.get<Model<unknown>>(getModelToken(model.name)),
    );
    await Promise.all(models.map((model) => model.init()));
    adminToken = await tokenFor(moduleRef, UserRole.ADMIN);
  });

  /** Creates a Shipment with a fixed `createdAt`, so that sorting by it is predictable. */
  async function seed(
    fields: Record<string, unknown>,
    createdAt: string,
  ): Promise<string> {
    const shipment = await shipmentModel.create(fields);
    await shipmentModel.collection.updateOne(
      { id: shipment.id },
      { $set: { createdAt: new Date(createdAt) } },
    );
    return shipment.id;
  }

  // Two bookings (roots), two legs of the first booking, and one deleted booking.
  beforeEach(async () => {
    await Promise.all(models.map((model) => model.deleteMany({})));
    rootId = await seed(
      {
        code: 'S-0001-1026',
        customerName: 'Cong ty TNHH ABC',
        cost: 40500,
        deliveryInfos: stops(STORE_A, STORE_B),
      },
      '2026-10-01T00:00:00Z',
    );
    await seed(
      {
        code: 'S-0002-1026',
        customerName: 'Cong ty XYZ',
        cost: 25000,
        status: 'IN_TRANSIT',
        deliveryInfos: stops(STORE_A, CROSS_DOCK, STORE_B),
      },
      '2026-10-02T00:00:00Z',
    );
    legId = await seed(
      {
        code: 'S-0003-1026',
        parentId: rootId,
        status: 'IN_TRANSIT',
        deliveryInfos: stops(STORE_A, CROSS_DOCK),
      },
      '2026-10-03T00:00:00Z',
    );
    await seed(
      {
        code: 'S-0004-1026',
        parentId: rootId,
        deliveryInfos: stops(CROSS_DOCK, STORE_B),
      },
      '2026-10-04T00:00:00Z',
    );
    deletedId = await seed(
      {
        code: 'S-0005-1026',
        customerName: 'Cong ty ABC (deleted)',
        cost: 30000,
        deliveryInfos: stops(STORE_A, STORE_B),
        deletedAt: new Date(),
      },
      '2026-10-05T00:00:00Z',
    );
  });

  afterAll(async () => {
    await shipmentModel.db.dropDatabase();
    await app.close();
  });

  function get(path: string) {
    return request(app.getHttpServer())
      .get(path)
      .set('Authorization', bearer(adminToken));
  }

  async function list(query: string) {
    const response = await get(`/shipments${query}`).expect(200);
    return response.body as ShipmentPageResponse;
  }

  const codes = (page: ShipmentPageResponse) =>
    page.items.map((shipment) => shipment.code);

  it('needs a token to read shipments', async () => {
    const request_ = request(app.getHttpServer());
    await request_.get('/shipments').expect(401);
    await request_.get('/shipments/01M5HJ2FXJ9RYWMT6YT7YX9KH7').expect(401);
  });

  describe('GET /shipments', () => {
    it('lists the bookings only, newest first, without legs or deleted ones', async () => {
      const page = await list('');

      expect(page).toMatchObject({ page: 1, limit: 20, total: 2 });
      expect(codes(page)).toEqual(['S-0002-1026', 'S-0001-1026']);
      expect(page.items[0]).not.toHaveProperty('_id');
      expect(page.items[0]).not.toHaveProperty('deletedAt');
    });

    it.each([
      ['?status=IN_TRANSIT', ['S-0002-1026']],
      ['?status=CREATED', ['S-0001-1026']],
      ['?code=s-0001', ['S-0001-1026']],
      ['?customerName=abc', ['S-0001-1026']],
      ['?customerName=cong ty&status=IN_TRANSIT', ['S-0002-1026']],
    ])('filters with %s', async (query, expected) => {
      const page = await list(query);

      expect(codes(page)).toEqual(expected);
      expect(page.total).toBe(expected.length);
    });

    it('pages through the results and reports the total on every page', async () => {
      const first = await list('?limit=1');
      const second = await list('?limit=1&page=2');

      expect(first).toMatchObject({ page: 1, limit: 1, total: 2 });
      expect(codes(first)).toEqual(['S-0002-1026']);
      expect(second).toMatchObject({ page: 2, limit: 1, total: 2 });
      expect(codes(second)).toEqual(['S-0001-1026']);
    });

    it.each([
      ['no shipment matches', '?customerName=nobody', 0],
      ['only a deleted shipment matches', '?code=S-0005', 0],
      ['only a leg matches', '?code=S-0003', 0],
      ['the page is past the last one', '?page=5', 2],
    ])('returns an empty page when %s', async (_case, query, total) => {
      const page = await list(query);

      expect(page.items).toEqual([]);
      expect(page.total).toBe(total);
    });

    it.each([
      [
        'an unknown status',
        '?status=LOST',
        'status must be one of the following values: CREATED, IN_TRANSIT, AT_DOCK, DELIVERED, CANCELLED, EXCEPTION',
      ],
      ['limit 0', '?limit=0', 'limit must not be less than 1'],
      [
        'an unknown parameter',
        '?origin=Hanoi',
        'property origin should not exist',
      ],
      ...[
        'itemId',
        'isRoot',
        'parentId',
        'locationId',
        'sortBy',
        'sortOrder',
      ].map(
        (name) =>
          [
            `the removed ${name} parameter`,
            `?${name}=x`,
            `property ${name} should not exist`,
          ] as [string, string, string],
      ),
    ])('rejects %s with 400', async (_case, query, message) => {
      const response = await get(`/shipments${query}`).expect(400);

      expect((response.body as { message: string[] }).message).toContain(
        message,
      );
    });
  });

  describe('GET /shipments/:id', () => {
    it('returns the booking view with ULID references only', async () => {
      const response = await get(`/shipments/${rootId}`).expect(200);
      const view = response.body as ShipmentViewResponse;

      expect(view.shipment).toMatchObject({
        id: rootId,
        code: 'S-0001-1026',
        parentId: null,
        customerName: 'Cong ty TNHH ABC',
        cost: 40500,
        status: 'CREATED',
      });
      expect(
        view.shipment.deliveryInfos.map((info) => info.locationId),
      ).toEqual([STORE_A, STORE_B]);
      expect(view.shipment).not.toHaveProperty('_id');
      expect(view).toMatchObject({
        locations: [],
        items: [],
        children: [],
        routes: [],
      });
    });

    it('returns a booked shipment exactly as the booking returned it', async () => {
      const booked = await request(app.getHttpServer())
        .post('/shipments/book')
        .set('Authorization', bearer(adminToken))
        .send({
          customerName: 'Cong ty Booking',
          pickup: {
            location: {
              name: 'Store A',
              contactName: 'Nguyen Van A',
              address: { addressLine1: '1 Street', postalCode: '100000' },
            },
            appointment: {
              from: '2026-10-27T08:00:00+07:00',
              to: '2026-10-27T10:00:00+07:00',
            },
          },
          dropoff: {
            location: {
              name: 'Store B',
              contactName: 'Tran Thi B',
              address: { addressLine1: '2 Street', postalCode: '700000' },
            },
            appointment: {
              from: '2026-10-29T13:00:00+07:00',
              to: '2026-10-29T17:00:00+07:00',
            },
          },
          items: [{ itemUnit: 'BAG', weight: 1, weightUnit: 'KG' }],
        })
        .expect(201);
      const { routingStoppedReason, ...bookedShipment } =
        booked.body as ShipmentResponse & { routingStoppedReason?: string };

      const response = await get(`/shipments/${bookedShipment.id}`).expect(200);
      const view = response.body as ShipmentViewResponse;

      // The reason is only on the booking response. The stored shipment matches otherwise.
      expect(routingStoppedReason).toBe(
        'pickup has no province; dropoff has no province',
      );
      expect(view.shipment).toEqual(bookedShipment);
      expect(view.items).toHaveLength(1);
      expect(view.items[0]).toMatchObject({
        shipmentId: bookedShipment.id,
        itemUnit: 'BAG',
      });
      expect(view.locations).toHaveLength(2);
    });

    it('returns 404 for an unknown, soft-deleted, or child shipment', async () => {
      const unknown = await get(`/shipments/${generateUlid()}`).expect(404);
      await get(`/shipments/${deletedId}`).expect(404);
      await get(`/shipments/${legId}`).expect(404);

      expect((unknown.body as { message: string }).message).toMatch(
        /^Booking [0-9A-Z]{26} not found$/,
      );
    });

    it('returns 400 for an id that is not a ULID, e.g. a MongoDB ObjectId', async () => {
      const response = await get(
        `/shipments/${new Types.ObjectId().toString()}`,
      ).expect(400);

      expect((response.body as { message: string[] }).message).toEqual([
        'id must be a ULID',
      ]);
    });

    it('no longer has a /view path', async () => {
      await get(`/shipments/${rootId}/view`).expect(404);
    });
  });
});
