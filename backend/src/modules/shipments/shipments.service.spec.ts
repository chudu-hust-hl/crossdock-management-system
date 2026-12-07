import { BadRequestException } from '@nestjs/common';
import { DeliveryPointStatus } from '../../common/enums/delivery-point-status.enum';
import { DeliveryPointType } from '../../common/enums/delivery-point-type.enum';
import { generateUlid } from '../../common/utils/ulid.util';
import { ItemUnit } from '../items/enums/item-unit.enum';
import { WeightUnit } from '../items/enums/weight-unit.enum';
import { LocationStatus } from '../locations/enums/location-status.enum';
import { LocationType } from '../locations/enums/location-type.enum';
import { CreateShipmentDto } from './dto/create-shipment.dto';
import { ListShipmentsQueryDto } from './dto/list-shipments-query.dto';
import { toShipmentPageResponse } from './dto/shipment-summary-response.dto';
import { ShipmentStatus } from './enums/shipment-status.enum';
import { Shipment } from './schemas/shipment.schema';
import { ShipmentsController } from './shipments.controller';
import { ShipmentsService } from './shipments.service';

function query(fields: Partial<ListShipmentsQueryDto> = {}) {
  return Object.assign(new ListShipmentsQueryDto(), fields);
}

describe('ShipmentsService list query', () => {
  // The filter and sort builders use none of the injected dependencies.
  const unused = {} as never;
  const service = new ShipmentsService(
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
  );

  it('excludes soft-deleted Shipments when no filter is given', () => {
    expect(service.buildListFilter(query())).toEqual({ deletedAt: null });
  });

  it('combines every given filter, querying references by their ULID', () => {
    const locationId = generateUlid();

    expect(
      service.buildListFilter(
        query({
          status: ShipmentStatus.CREATED,
          code: 's-0001',
          customerName: 'abc',
          locationId,
        }),
      ),
    ).toEqual({
      deletedAt: null,
      status: 'CREATED',
      code: /s-0001/i,
      customerName: /abc/i,
      'deliveryInfos.locationId': locationId,
    });
  });

  it('selects root shipments, segments, or the segments of one parent', () => {
    const parentId = generateUlid();

    expect(service.buildListFilter(query({ isRoot: true }))).toMatchObject({
      parentId: null,
    });
    expect(service.buildListFilter(query({ isRoot: false }))).toMatchObject({
      parentId: { $ne: null },
    });
    expect(
      service.buildListFilter(query({ isRoot: false, parentId })),
    ).toMatchObject({ parentId });
  });

  it('rejects parentId together with isRoot=true', () => {
    expect(() =>
      service.buildListFilter(
        query({ isRoot: true, parentId: generateUlid() }),
      ),
    ).toThrow(BadRequestException);
  });

  it('sorts newest first by default, with the id as tie-breaker', () => {
    expect(service.buildListSort(query())).toEqual({
      createdAt: 'desc',
      id: 'desc',
    });
  });
});

describe('ShipmentsService summary page', () => {
  const storeA = generateUlid();
  const storeB = generateUlid();
  const hub = generateUlid();
  const [item1, item2] = [generateUlid(), generateUlid()];

  function shipment(code: string, locationIds: string[]): Shipment {
    return {
      id: generateUlid(),
      code,
      parentId: null,
      childrenIds: [],
      customerName: 'Cong ty ABC',
      cost: 40500,
      status: ShipmentStatus.CREATED,
      deliveryInfos: locationIds.map((locationId, index) => ({
        sequence: index + 1,
        locationId,
        type:
          index === 0
            ? DeliveryPointType.PICKUP
            : index === locationIds.length - 1
              ? DeliveryPointType.DROPOFF
              : DeliveryPointType.TRANSIT,
        appointment: {
          from: new Date('2026-10-27T01:00:00Z'),
          to: new Date('2026-10-27T03:00:00Z'),
        },
        actualWindow: { from: null, to: null },
        status: DeliveryPointStatus.PENDING,
      })),
      deletedAt: null,
      createdAt: new Date('2026-10-01T00:00:00Z'),
      updatedAt: new Date('2026-10-01T00:00:00Z'),
    };
  }

  const routed = shipment('S-0001-1026', [storeA, hub, storeB]);
  const direct = shipment('S-0002-1026', [storeA, storeB]);

  const locationsService = {
    findSummariesByIds: jest.fn().mockResolvedValue([
      {
        id: storeA,
        name: 'Store A',
        type: LocationType.STORE,
        address: { province: 'Hanoi' },
      },
    ]),
  };
  const itemsService = {
    // In item code order, as `findSummariesByShipmentIds` returns them.
    findSummariesByShipmentIds: jest.fn().mockResolvedValue([
      {
        id: item1,
        itemCode: 'T-0001-1026',
        itemUnit: ItemUnit.BOX,
        weight: 2.5,
        weightUnit: WeightUnit.KG,
        shipmentId: routed.id,
      },
      {
        id: item2,
        itemCode: 'T-0002-1026',
        itemUnit: ItemUnit.PALLET,
        weight: 1,
        weightUnit: WeightUnit.KG,
        shipmentId: routed.id,
      },
    ]),
  };
  const unused = {} as never;
  const service = new ShipmentsService(
    unused,
    locationsService as never,
    itemsService as never,
    unused,
    unused,
    unused,
    unused,
  );

  beforeAll(() => {
    jest.spyOn(service, 'findAll').mockResolvedValue({
      items: [routed, direct],
      page: 1,
      limit: 20,
      total: 2,
    });
  });

  it('reads the stores and the Items of the whole page in one batch each', async () => {
    await service.findSummaryPage(query({ isRoot: true }));

    expect(locationsService.findSummariesByIds).toHaveBeenCalledTimes(1);
    expect(locationsService.findSummariesByIds).toHaveBeenCalledWith([
      storeA,
      storeB,
    ]);
    expect(itemsService.findSummariesByShipmentIds).toHaveBeenCalledTimes(1);
    expect(itemsService.findSummariesByShipmentIds).toHaveBeenCalledWith([
      routed.id,
      direct.id,
    ]);
  });

  it('maps each row to its stores, appointments, items and routing state', async () => {
    const page = toShipmentPageResponse(
      await service.findSummaryPage(query({ isRoot: true })),
    );

    expect(page).toMatchObject({ page: 1, limit: 20, total: 2 });
    expect(page.items[0]).toEqual({
      id: routed.id,
      code: 'S-0001-1026',
      status: 'CREATED',
      customerName: 'Cong ty ABC',
      cost: 40500,
      createdAt: routed.createdAt,
      origin: { id: storeA, name: 'Store A', type: 'STORE', province: 'Hanoi' },
      // Store B was not found: the id stays, the details are null.
      destination: { id: storeB, name: null, type: null, province: null },
      pickupAppointment: routed.deliveryInfos[0].appointment,
      dropoffAppointment: routed.deliveryInfos[2].appointment,
      items: [
        {
          id: item1,
          itemCode: 'T-0001-1026',
          itemUnit: 'BOX',
          weight: 2.5,
          weightUnit: 'KG',
        },
        {
          id: item2,
          itemCode: 'T-0002-1026',
          itemUnit: 'PALLET',
          weight: 1,
          weightUnit: 'KG',
        },
      ],
      routed: true,
    });
    expect(page.items[1]).toMatchObject({ routed: false, items: [] });
  });

  it('gives a leg without a PICKUP point no origin and an empty pickup window', () => {
    const leg = shipment('S-0003-1026', [hub, storeB]);
    leg.deliveryInfos[0].type = DeliveryPointType.TRANSIT;

    const page = toShipmentPageResponse({
      page: { items: [leg], page: 1, limit: 20, total: 1 },
      locations: [],
      items: [],
    });

    expect(page.items[0]).toMatchObject({
      origin: null,
      pickupAppointment: { from: null, to: null },
      destination: { id: storeB, name: null },
    });
  });
});

interface StoredShipment {
  id: string;
  code: string;
  parentId: string | null;
  childrenIds: string[];
  deliveryInfos: Shipment['deliveryInfos'];
  deletedAt: null;
  customerName?: string;
  cost?: number;
}

function matches(
  row: StoredShipment,
  filter: Record<string, unknown>,
): boolean {
  return Object.entries(filter).every(
    ([key, value]) => row[key as keyof StoredShipment] === value,
  );
}

function cloneShipment(row: StoredShipment): StoredShipment {
  return {
    ...row,
    childrenIds: [...row.childrenIds],
    deliveryInfos: row.deliveryInfos.map((info) => ({
      ...info,
      appointment: { ...info.appointment },
    })),
  };
}

/** An in-memory shipment collection that supports the calls `plan` and `bookRoot` make. */
function memoryShipments() {
  const rows: StoredShipment[] = [];
  const placed = new Map<string, 'dedicated' | 'trunk'>();
  const model = {
    create(doc: StoredShipment) {
      const stored: StoredShipment = {
        ...doc,
        parentId: doc.parentId ?? null,
        childrenIds: doc.childrenIds ?? [],
        deletedAt: null,
      };
      rows.push(stored);
      return { toObject: () => cloneShipment(stored) };
    },
    insertMany(docs: StoredShipment[]) {
      for (const doc of docs) {
        rows.push({
          ...doc,
          parentId: doc.parentId,
          childrenIds: doc.childrenIds ?? [],
          deletedAt: null,
        });
      }
      return docs;
    },
    findOne(filter: Record<string, unknown>) {
      const found = rows.find((row) => matches(row, filter));
      const doc = found
        ? {
            get childrenIds() {
              return found.childrenIds;
            },
            set childrenIds(ids: string[]) {
              found.childrenIds = ids;
            },
            save() {
              return undefined;
            },
            toObject: () => cloneShipment(found),
          }
        : null;
      return {
        lean: () => ({
          exec: () => (found ? cloneShipment(found) : null),
        }),
        then(
          onFulfilled: (value: typeof doc) => unknown,
          onRejected?: (error: unknown) => unknown,
        ) {
          return Promise.resolve(doc).then(onFulfilled, onRejected);
        },
      };
    },
    find(filter: Record<string, unknown>) {
      return {
        lean: () => ({
          exec: () =>
            rows.filter((row) => matches(row, filter)).map(cloneShipment),
        }),
      };
    },
  };
  const routing = {
    route: jest.fn((shipment: { id: string }) => {
      const root = rows.find((row) => row.id === shipment.id);
      if (!root) {
        throw new Error('missing root');
      }
      const pickup = root.deliveryInfos.find(
        (info) => info.type === DeliveryPointType.PICKUP,
      );
      const dropoff = root.deliveryInfos.find(
        (info) => info.type === DeliveryPointType.DROPOFF,
      );
      if (!pickup || !dropoff) {
        throw new Error('missing ends');
      }
      root.deliveryInfos = [
        { ...pickup, sequence: 1 },
        {
          sequence: 2,
          locationId: 'dock-hn',
          type: DeliveryPointType.TRANSIT,
          status: DeliveryPointStatus.PENDING,
          appointment: { from: null, to: null },
          actualWindow: { from: null, to: null },
        },
        {
          sequence: 3,
          locationId: 'dock-hp',
          type: DeliveryPointType.TRANSIT,
          status: DeliveryPointStatus.PENDING,
          appointment: { from: null, to: null },
          actualWindow: { from: null, to: null },
        },
        { ...dropoff, sequence: 4 },
      ];
      return { shipment: cloneShipment(root) };
    }),
  };
  const routes = {
    assignForBooking: jest.fn(
      (
        _root: StoredShipment,
        children: Array<{
          id: string;
          deliveryInfos: Shipment['deliveryInfos'];
        }>,
      ) => {
        for (const child of children) {
          if (placed.has(child.id)) {
            continue;
          }
          const ends = [...child.deliveryInfos].sort(
            (left, right) => left.sequence - right.sequence,
          );
          const docks = ends.filter((end) => end.locationId.startsWith('dock'));
          placed.set(child.id, docks.length === 2 ? 'trunk' : 'dedicated');
        }
      },
    ),
  };
  const locations = {
    resolveCandidate: jest.fn((candidate: { name: string }) => ({
      created: false,
      location: {
        id: candidate.name === 'Store A' ? 'store-a' : 'store-b',
        status: LocationStatus.ACTIVE,
      },
    })),
  };
  const items = { createMany: jest.fn().mockResolvedValue(undefined) };
  const metadata = {
    nextBusinessCode: jest.fn().mockResolvedValue('S-0001-1226'),
    nextBusinessCodes: jest.fn((_type: unknown, _now: unknown, count: number) =>
      Array.from(
        { length: count },
        (_, index) => `S-${String(index + 2).padStart(4, '0')}-1226`,
      ),
    ),
  };
  const cost = { calculate: jest.fn().mockReturnValue(10) };
  const service = new ShipmentsService(
    model as never,
    locations as never,
    items as never,
    metadata as never,
    cost as never,
    routing as never,
    routes as never,
  );
  return { rows, placed, routing, routes, items, service };
}

function seedRoot(rows: StoredShipment[]): string {
  const id = generateUlid();
  const window = {
    from: new Date('2026-10-27T01:00:00.000Z'),
    to: new Date('2026-10-27T05:00:00.000Z'),
  };
  rows.push({
    id,
    code: 'S-0001-1226',
    parentId: null,
    childrenIds: [],
    deletedAt: null,
    deliveryInfos: [
      {
        sequence: 1,
        locationId: 'store-a',
        type: DeliveryPointType.PICKUP,
        status: DeliveryPointStatus.PENDING,
        appointment: window,
        actualWindow: { from: null, to: null },
      },
      {
        sequence: 2,
        locationId: 'store-b',
        type: DeliveryPointType.DROPOFF,
        status: DeliveryPointStatus.PENDING,
        appointment: window,
        actualWindow: { from: null, to: null },
      },
    ],
  });
  return id;
}

describe('ShipmentsService plan', () => {
  it('routes the root, creates the children, and puts each child on one PLANNED route', async () => {
    const { rows, placed, routing, service } = memoryShipments();
    const id = seedRoot(rows);

    const planned = await service.plan(id);

    const root = rows.find((row) => row.id === id)!;
    const children = rows.filter((row) => row.parentId === id);
    expect(routing.route).toHaveBeenCalledTimes(1);
    expect(
      root.deliveryInfos.filter(
        (info) => info.type === DeliveryPointType.TRANSIT,
      ),
    ).toHaveLength(2);
    expect(children).toHaveLength(3);
    expect(root.childrenIds).toEqual(children.map((child) => child.id));
    expect(planned.shipment.childrenIds).toEqual(root.childrenIds);
    expect(
      [...placed.values()].filter((kind) => kind === 'dedicated'),
    ).toHaveLength(2);
    expect(
      [...placed.values()].filter((kind) => kind === 'trunk'),
    ).toHaveLength(1);
    expect(placed.size).toBe(3);

    await service.plan(id);

    expect(routing.route).toHaveBeenCalledTimes(1);
    expect(rows.filter((row) => row.parentId === id)).toHaveLength(3);
    expect(
      root.deliveryInfos.filter(
        (info) => info.type === DeliveryPointType.TRANSIT,
      ),
    ).toHaveLength(2);
    expect(placed.size).toBe(3);
  });

  it('leaves the two delivery infos and creates no route when routing cannot choose hubs', async () => {
    const { rows, placed, routing, routes, service } = memoryShipments();
    const id = seedRoot(rows);
    routing.route.mockReset();
    routing.route.mockImplementation((shipment: { id: string }) => ({
      shipment: rows.find((row) => row.id === shipment.id)!,
      routingStoppedReason: 'pickup province has no ACTIVE cross-dock',
    }));

    const planned = await service.plan(id);

    expect(planned.routingStoppedReason).toBe(
      'pickup province has no ACTIVE cross-dock',
    );
    expect(rows.find((row) => row.id === id)!.deliveryInfos).toHaveLength(2);
    expect(rows.filter((row) => row.parentId === id)).toHaveLength(0);
    expect(routes.assignForBooking).not.toHaveBeenCalled();
    expect(placed.size).toBe(0);
  });

  it('routes inside create() and does not publish', async () => {
    const { routing, items, service } = memoryShipments();
    const window = {
      from: new Date('2026-10-27T01:00:00.000Z'),
      to: new Date('2026-10-27T05:00:00.000Z'),
    };
    const dto: CreateShipmentDto = {
      customerName: 'Acme',
      pickup: {
        location: {
          name: 'Store A',
          contactName: 'An',
          address: {
            addressLine1: '1 Hang Bai',
            province: 'Ha Noi',
            postalCode: '10000',
          },
        },
        appointment: window,
      },
      dropoff: {
        location: {
          name: 'Store B',
          contactName: 'Binh',
          address: {
            addressLine1: '2 Le Loi',
            province: 'Hai Phong',
            postalCode: '18000',
          },
        },
        appointment: window,
      },
      items: [
        { itemUnit: ItemUnit.BOX, weight: 2.5, weightUnit: WeightUnit.KG },
      ],
    };

    const booked = await service.create(dto);

    expect(routing.route).toHaveBeenCalledTimes(1);
    expect(
      booked.shipment.deliveryInfos.some(
        (info) => info.type === DeliveryPointType.TRANSIT,
      ),
    ).toBe(true);
    expect(booked.routingStoppedReason).toBeUndefined();
    expect(items.createMany.mock.calls[0][0][0]).not.toHaveProperty('barcode');
    // Every item remembers its booking, and has no leg yet.
    expect(items.createMany.mock.calls[0][0][0]).toMatchObject({
      shipmentId: booked.shipment.id,
    });
    expect(items.createMany.mock.calls[0][0][0]).not.toHaveProperty(
      'currentLegId',
    );
    expect(service).not.toHaveProperty('rabbit');
  });

  it('POST /shipments/book calls create and nothing else', async () => {
    const shipments = {
      create: jest.fn().mockResolvedValue({
        shipment: {
          id: 'root',
          code: 'S-0001-1226',
          parentId: null,
          childrenIds: [],
          deliveryInfos: [],
          status: ShipmentStatus.CREATED,
        },
      }),
    };
    const controller = new ShipmentsController(
      shipments as never,
      {} as never,
      {} as never,
    );

    const booked = await controller.create({
      customerName: 'Acme',
    } as CreateShipmentDto);

    expect(shipments.create).toHaveBeenCalledTimes(1);
    expect(booked.id).toBe('root');
    expect(booked.routingStoppedReason).toBeUndefined();
    expect(controller).not.toHaveProperty('rabbit');
  });
});
