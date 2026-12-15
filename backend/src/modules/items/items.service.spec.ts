import { NotFoundException } from '@nestjs/common';
import { Model } from 'mongoose';
import { generateUlid } from '../../common/utils/ulid.util';
import { DockEventType } from '../messaging/dock-event-type.enum';
import { ItemActionEvent } from '../messaging/dock-events';
import { MetadataService } from '../metadata/metadata.service';
import { ItemStatus } from './enums/item-status.enum';
import { ItemsService } from './items.service';
import { Item } from './schemas/item.schema';

function event(action: DockEventType): ItemActionEvent {
  return {
    eventId: generateUlid(),
    occurredAt: new Date().toISOString(),
    completedAt: new Date().toISOString(),
    action,
    taskId: generateUlid(),
    itemId: generateUlid(),
    routeId: generateUlid(),
    locationId: generateUlid(),
    legId: generateUlid(),
  };
}

describe('ItemsService.applyHandled', () => {
  const updateOne = jest.fn();
  const findOne = jest.fn();
  const model = { updateOne, findOne } as unknown as Model<Item>;
  const service = new ItemsService(model, {} as MetadataService);

  beforeEach(() => {
    jest.resetAllMocks();
    updateOne.mockReturnValue({
      exec: () => Promise.resolve({ matchedCount: 1 }),
    });
  });

  /** The filter and the values of the one write. */
  const write = () => {
    const [filter, update] = updateOne.mock.calls[0] as [
      Record<string, unknown>,
      { $set: Record<string, unknown>; $unset?: Record<string, unknown> },
    ];
    return { filter, set: update.$set, unset: update.$unset };
  };

  it('writes a scan-in only from IN_TRANSIT on the leg of the event', async () => {
    const scanIn = event(DockEventType.SCAN_INBOUND);
    await service.applyHandled(scanIn);
    expect(write().filter).toMatchObject({
      id: scanIn.itemId,
      status: ItemStatus.IN_TRANSIT,
      currentLegId: scanIn.legId,
    });
    expect(write().set).toEqual({
      status: ItemStatus.AT_DOCK,
      currentLocationId: scanIn.locationId,
    });
    expect(write().unset).toEqual({ currentLegId: 1 });
  });

  it('writes a scan-out and a pickup only from CREATED or AT_DOCK at the Location', async () => {
    for (const action of [
      DockEventType.SCAN_OUTBOUND,
      DockEventType.MANUAL_PICKUP,
    ]) {
      updateOne.mockClear();
      const out = event(action);
      await service.applyHandled(out);
      expect(write().filter).toMatchObject({
        status: { $in: [ItemStatus.CREATED, ItemStatus.AT_DOCK] },
        currentLocationId: out.locationId,
      });
      expect(write().set).toEqual({
        status: ItemStatus.IN_TRANSIT,
        currentLegId: out.legId,
      });
      expect(write().unset).toBeUndefined();
    }
  });

  it('writes a delivery only from IN_TRANSIT on the leg, and a missing mark unless DELIVERED or EXCEPTION', async () => {
    const delivery = event(DockEventType.MANUAL_DELIVERY);
    await service.applyHandled(delivery);
    expect(write().filter).toMatchObject({
      status: ItemStatus.IN_TRANSIT,
      currentLegId: delivery.legId,
    });
    expect(write().set.status).toBe(ItemStatus.DELIVERED);
    expect(write().unset).toEqual({ currentLegId: 1 });

    updateOne.mockClear();
    await service.applyHandled(event(DockEventType.MISSING));
    expect(write().filter).toMatchObject({
      status: { $nin: [ItemStatus.DELIVERED, ItemStatus.EXCEPTION] },
    });
    expect(write().set).toEqual({ status: ItemStatus.EXCEPTION });
    expect(write().unset).toBeUndefined();
  });

  it('writes a found item back to AT_DOCK at the dock, only from EXCEPTION', async () => {
    const found = event(DockEventType.FOUND);
    await service.applyHandled(found);

    expect(write().filter).toMatchObject({ status: ItemStatus.EXCEPTION });
    expect(write().set).toEqual({
      status: ItemStatus.AT_DOCK,
      currentLocationId: found.locationId,
    });
    expect(write().unset).toEqual({ currentLegId: 1 });
  });

  it('does nothing when the item is already past the action', async () => {
    updateOne.mockReturnValue({
      exec: () => Promise.resolve({ matchedCount: 0 }),
    });
    findOne.mockReturnValue({
      lean: () => ({ exec: () => Promise.resolve({ id: 'present' }) }),
    });
    await expect(
      service.applyHandled(event(DockEventType.SCAN_INBOUND)),
    ).resolves.toBeUndefined();
  });

  it('fails when the item does not exist', async () => {
    updateOne.mockReturnValue({
      exec: () => Promise.resolve({ matchedCount: 0 }),
    });
    findOne.mockReturnValue({
      lean: () => ({ exec: () => Promise.resolve(null) }),
    });
    await expect(
      service.applyHandled(event(DockEventType.SCAN_INBOUND)),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('ItemsService finders by booking', () => {
  const sort = jest.fn();
  const find = jest.fn();
  const aggregate = jest.fn();
  const model = { find, aggregate } as unknown as Model<Item>;
  const service = new ItemsService(model, {} as MetadataService);

  beforeEach(() => {
    jest.resetAllMocks();
    sort.mockReturnValue({
      lean: () => ({ exec: () => Promise.resolve(['row']) }),
    });
    find.mockReturnValue({ sort });
  });

  it('reads the Items of one booking in item code order', async () => {
    await expect(service.findByShipmentId('BOOKING')).resolves.toEqual(['row']);
    expect(find).toHaveBeenCalledWith({
      shipmentId: 'BOOKING',
      deletedAt: null,
    });
    expect(sort).toHaveBeenCalledWith({ itemCode: 1 });
  });

  it('reads the Items of several bookings with one query, and none without ids', async () => {
    await service.findByShipmentIds(['A', 'B']);
    expect(find).toHaveBeenCalledWith({
      shipmentId: { $in: ['A', 'B'] },
      deletedAt: null,
    });
    find.mockClear();
    await expect(service.findByShipmentIds([])).resolves.toEqual([]);
    expect(find).not.toHaveBeenCalled();
  });

  it('counts the Items of each booking', async () => {
    aggregate.mockReturnValue({
      exec: () =>
        Promise.resolve([
          { _id: 'A', count: 2 },
          { _id: 'B', count: 5 },
        ]),
    });
    const counts = await service.countByShipmentIds(['A', 'B', 'C']);
    expect(counts.get('A')).toBe(2);
    expect(counts.get('B')).toBe(5);
    expect(counts.has('C')).toBe(false);
    await expect(service.countByShipmentIds([])).resolves.toEqual(new Map());
  });
});
