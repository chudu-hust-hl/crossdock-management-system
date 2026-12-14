import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { DeliveryPointStatus } from '../../common/enums/delivery-point-status.enum';
import { DeliveryPointType } from '../../common/enums/delivery-point-type.enum';
import { generateUlid } from '../../common/utils/ulid.util';
import { UserRole } from '../users/enums/user-role.enum';
import { ItemStatus } from '../items/enums/item-status.enum';
import { LocationType } from '../locations/enums/location-type.enum';
import { DockEventType } from '../messaging/dock-event-type.enum';
import { MISSING_ERROR_CODE } from '../messaging/messaging.constants';
import { Route } from '../routes/schemas/route.schema';
import { ShipmentStatus } from '../shipments/enums/shipment-status.enum';
import { ItemHistoryEventType } from './dto/item-history-response.dto';
import { DockTaskStatus } from './enums/dock-task-status.enum';
import { DockTaskType } from './enums/dock-task-type.enum';
import { historyEvents, ItemHistoryService } from './item-history.service';
import { DockTask } from './schemas/dock-task.schema';

const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 8, minute));

describe('item history', () => {
  const itemId = generateUlid();
  const routeId = generateUlid();
  const leg1 = generateUlid();
  const leg2 = generateUlid();
  const store = generateUlid();
  const dock = generateUlid();
  const user = generateUlid();

  function task(fields: Partial<DockTask>): DockTask {
    return {
      id: generateUlid(),
      type: DockTaskType.SCAN_INBOUND,
      status: DockTaskStatus.COMPLETED,
      itemId,
      shipmentId: leg1,
      routeId,
      locationId: dock,
      inboundLegId: null,
      outboundLegId: null,
      performedBy: user,
      completedAt: at(10),
      deletedAt: null,
      ...fields,
    } as DockTask;
  }

  function route(stops: Partial<Route['stops'][number]>[]): Route {
    return {
      id: routeId,
      routeNumber: 'R-0001-1126',
      shipmentIds: [leg1, leg2],
      stops: stops.map((stop, index) => ({
        sequence: index + 1,
        shipmentIds: [leg1],
        status: DeliveryPointStatus.PENDING,
        statusChangeLog: [],
        ...stop,
      })),
    } as unknown as Route;
  }

  const sources = (tasks: DockTask[], routes: Route[] = []) => ({
    tasks,
    routes,
    legIds: new Set([leg1, leg2]),
    storeIds: new Set([store]),
  });

  it('lists scans and photos as they were done, oldest first, with their legs', () => {
    const events = historyEvents(
      sources([
        task({
          type: DockTaskType.SCAN_OUTBOUND,
          shipmentId: leg2,
          outboundLegId: leg2,
          completedAt: at(30),
        }),
        task({
          type: DockTaskType.SCAN_INBOUND,
          inboundLegId: leg1,
          completedAt: at(20),
        }),
        task({ type: DockTaskType.PHOTO, completedAt: at(21) }),
        task({ type: DockTaskType.PHOTO, status: DockTaskStatus.PENDING }),
      ]),
    );

    expect(events.map((event) => event.type)).toEqual([
      ItemHistoryEventType.SCANNED_IN,
      ItemHistoryEventType.PHOTO,
      ItemHistoryEventType.SCANNED_OUT,
    ]);
    expect(events.map((event) => event.legId)).toEqual([leg1, leg1, leg2]);
    expect(events[0]).toMatchObject({
      locationId: dock,
      routeId,
      performedBy: user,
    });
  });

  it('does not count a pair that "mark missing" closed', () => {
    const closed = { metadata: { reason: DockEventType.MISSING } };
    const events = historyEvents(
      sources([
        task({ type: DockTaskType.SCAN_INBOUND, ...closed }),
        task({ type: DockTaskType.PHOTO, ...closed }),
      ]),
    );

    expect(events).toEqual([]);
  });

  it('leaves out the scan tasks an older version wrote for a store pickup or delivery', () => {
    const events = historyEvents(
      sources([
        task({
          type: DockTaskType.SCAN_OUTBOUND,
          metadata: { reason: DockEventType.MANUAL_PICKUP },
        }),
        task({
          type: DockTaskType.SCAN_INBOUND,
          metadata: { reason: DockEventType.MANUAL_DELIVERY },
        }),
      ]),
    );

    expect(events).toEqual([]);
  });

  it('reads the pickup and the delivery from the completed store stops', () => {
    const done = (key: string, minute: number) => ({
      status: DeliveryPointStatus.COMPLETED,
      statusChangeLog: [
        { pending: { when: at(0) } },
        { [key]: { when: at(minute) } },
      ],
    });
    const events = historyEvents(
      sources(
        [],
        [
          route([
            {
              type: DeliveryPointType.PICKUP,
              locationId: store,
              ...done('completed', 5),
            },
            {
              type: DeliveryPointType.DROPOFF,
              locationId: dock,
              ...done('completed', 6),
            },
            {
              type: DeliveryPointType.DROPOFF,
              locationId: store,
              ...done('completed', 50),
            },
          ]),
        ],
      ),
    );

    expect(events.map((event) => [event.type, event.at])).toEqual([
      [ItemHistoryEventType.PICKED_UP, at(5)],
      [ItemHistoryEventType.DELIVERED, at(50)],
    ]);
    expect(events[0].performedBy).toBeNull();
  });

  it('skips a store stop that is not completed, or where the item was marked missing', () => {
    const pickup = {
      type: DeliveryPointType.PICKUP,
      locationId: store,
      status: DeliveryPointStatus.COMPLETED,
      statusChangeLog: [{ completed: { when: at(5) } }],
    };
    const pending = {
      ...pickup,
      status: DeliveryPointStatus.PROCESSING,
    };
    const missing = task({
      type: DockTaskType.EXCEPTION,
      errorCode: MISSING_ERROR_CODE,
      locationId: store,
    });

    expect(historyEvents(sources([], [route([pending])]))).toEqual([]);
    expect(
      historyEvents(sources([missing], [route([pickup])])).map(
        (event) => event.type,
      ),
    ).toEqual([ItemHistoryEventType.MISSING]);
  });

  it('shows MISSING with its note, and FOUND once the task is resolved', () => {
    const lost = task({
      type: DockTaskType.EXCEPTION,
      errorCode: MISSING_ERROR_CODE,
      errorMessage: 'Not in the truck',
      inboundLegId: leg1,
      completedAt: at(40),
    });
    const resolved = task({
      ...lost,
      metadata: {
        foundAt: at(70),
        foundBy: user,
        foundNote: 'Behind the pallet',
      },
    });

    const open = historyEvents(sources([lost]));
    const events = historyEvents(sources([resolved]));

    expect(open.map((event) => event.type)).toEqual([
      ItemHistoryEventType.MISSING,
    ]);
    expect(events.map((event) => [event.type, event.at, event.note])).toEqual([
      [ItemHistoryEventType.MISSING, at(40), 'Not in the truck'],
      [ItemHistoryEventType.FOUND, at(70), 'Behind the pallet'],
    ]);
    expect(events[1]).toMatchObject({ performedBy: user, legId: leg1 });
  });

  describe('ItemHistoryService.find', () => {
    const item = {
      id: itemId,
      itemCode: 'T-0001-1126',
      itemUnit: 'BOX',
      status: ItemStatus.AT_DOCK,
      currentLocationId: dock,
      shipmentId: generateUlid(),
    };
    const root = { id: item.shipmentId, code: 'S-0001-1126' };
    const legOf = (id: string, code: string, from: string, to: string) => ({
      id,
      code,
      status: ShipmentStatus.CREATED,
      itemIds: [itemId],
      deliveryInfos: [
        { sequence: 2, locationId: to },
        { sequence: 1, locationId: from },
      ],
    });
    const anotherDock = generateUlid();
    const admin = { id: user, roles: [UserRole.SYS_ADMIN], locationIds: [] };
    const operatorAt = (...locationIds: string[]) => ({
      id: user,
      roles: [UserRole.DOCK_OPERATOR],
      locationIds,
    });

    function service(findItem = () => Promise.resolve(item)) {
      const dockTaskModel = {
        find: jest.fn().mockReturnValue({
          lean: () => ({
            exec: () =>
              Promise.resolve([
                task({ type: DockTaskType.SCAN_INBOUND, inboundLegId: leg1 }),
              ]),
          }),
        }),
      };
      return new ItemHistoryService(
        dockTaskModel as never,
        { findById: findItem } as never,
        {
          findById: () => Promise.resolve(root),
          findChildren: () =>
            Promise.resolve([
              legOf(leg1, 'S-0002-1126', store, dock),
              legOf(leg2, 'S-0003-1126', dock, anotherDock),
            ]),
        } as never,
        {
          findForShipments: () =>
            Promise.resolve([{ ...route([]), shipmentIds: [leg1] }]),
        } as never,
        {
          findSummariesByIds: () =>
            Promise.resolve([
              { id: store, name: 'Store A', type: LocationType.STORE },
              { id: dock, name: 'Dock A', type: LocationType.CROSS_DOCK },
            ]),
        } as never,
        {
          findById: (id: string) =>
            id === user
              ? Promise.resolve({ fullName: 'Dock Operator' })
              : Promise.reject(new NotFoundException()),
        } as never,
      );
    }

    it('returns the item, its legs in path order, and the named events', async () => {
      const history = await service().find({ itemId }, admin);

      expect(history.item).toMatchObject({
        id: itemId,
        shipmentCode: 'S-0001-1126',
        currentLocation: { id: dock, name: 'Dock A' },
        weight: null,
        barcode: null,
      });
      expect(history.legs).toEqual([
        expect.objectContaining({
          code: 'S-0002-1126',
          routeNumber: 'R-0001-1126',
          from: { id: store, name: 'Store A' },
          to: { id: dock, name: 'Dock A' },
        }),
        expect.objectContaining({
          code: 'S-0003-1126',
          routeId: null,
          routeNumber: null,
          // A Location that is not found is named by its id.
          to: { id: anotherDock, name: anotherDock },
        }),
      ]);
      expect(history.events).toEqual([
        expect.objectContaining({
          type: ItemHistoryEventType.SCANNED_IN,
          at: at(10).toISOString(),
          legCode: 'S-0002-1126',
          routeNumber: 'R-0001-1126',
          location: { id: dock, name: 'Dock A' },
          performedBy: { id: user, name: 'Dock Operator' },
        }),
      ]);
    });

    it('passes on a 404 for an unknown item', async () => {
      await expect(
        service(() => Promise.reject(new NotFoundException('nope'))).find(
          { itemId },
          admin,
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it('shows a user the item of their dock and refuses the item of another dock', async () => {
      // The item has a scan task at `dock`, and its route has a stop at `store` and `dock`.
      await expect(
        service().find({ itemId }, operatorAt(dock)),
      ).resolves.toBeDefined();
      await expect(
        service().find({ itemId }, operatorAt(anotherDock)),
      ).rejects.toThrow(ForbiddenException);
    });
  });
});
