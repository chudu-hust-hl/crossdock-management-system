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
    action,
    taskId: generateUlid(),
    itemId: generateUlid(),
    routeId: generateUlid(),
    locationId: generateUlid(),
    legId: generateUlid(),
    rootId: generateUlid(),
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
      { $set: Record<string, unknown> },
    ];
    return { filter, set: update.$set };
  };

  it('writes a scan-in only from IN_TRANSIT on the leg of the event', async () => {
    const scanIn = event(DockEventType.SCAN_INBOUND);
    await service.applyHandled(scanIn);
    expect(write().filter).toMatchObject({
      id: scanIn.itemId,
      status: ItemStatus.IN_TRANSIT,
      currentShipmentId: scanIn.legId,
    });
    expect(write().set).toEqual({
      status: ItemStatus.AT_DOCK,
      currentLocationId: scanIn.locationId,
      currentShipmentId: scanIn.rootId,
    });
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
        currentShipmentId: out.legId,
      });
    }
  });

  it('writes a delivery only from IN_TRANSIT on the leg, and a missing mark unless DELIVERED', async () => {
    const delivery = event(DockEventType.MANUAL_DELIVERY);
    await service.applyHandled(delivery);
    expect(write().filter).toMatchObject({
      status: ItemStatus.IN_TRANSIT,
      currentShipmentId: delivery.legId,
    });
    expect(write().set.status).toBe(ItemStatus.DELIVERED);

    updateOne.mockClear();
    await service.applyHandled(event(DockEventType.MISSING));
    expect(write().filter).toMatchObject({
      status: { $ne: ItemStatus.DELIVERED },
    });
    expect(write().set).toEqual({ status: ItemStatus.EXCEPTION });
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
