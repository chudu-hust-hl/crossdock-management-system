import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model, UpdateQuery } from 'mongoose';
import { BusinessCodeType } from '../../common/enums/business-code-type.enum';
import { isDuplicateKeyError } from '../../common/utils/mongo-error.util';
import { DockEventType } from '../messaging/dock-event-type.enum';
import { ItemActionEvent } from '../messaging/dock-events';
import { MetadataService } from '../metadata/metadata.service';
import { CreateItemDto } from './dto/create-item.dto';
import { UpdateItemDto } from './dto/update-item.dto';
import { ItemStatus } from './enums/item-status.enum';
import { Item } from './schemas/item.schema';

/** A new item with every system-assigned value already decided. */
export type NewItem = CreateItemDto &
  Pick<Item, 'id' | 'itemCode' | 'shipmentId' | 'currentLocationId'>;

/** The fields of an Item shown in a shipment list row. */
export type ItemSummary = Pick<
  Item,
  'id' | 'itemCode' | 'itemUnit' | 'weight' | 'weightUnit' | 'shipmentId'
>;

@Injectable()
export class ItemsService {
  constructor(
    @InjectModel(Item.name)
    private readonly itemModel: Model<Item>,
    private readonly metadataService: MetadataService,
  ) {}

  /** The non-deleted Item with this public id; `404` when there is none. */
  async findById(id: string): Promise<Item> {
    const item = await this.itemModel
      .findOne({ id, deletedAt: null })
      .lean<Item>()
      .exec();
    if (!item) {
      throw new NotFoundException(`Item ${id} not found`);
    }
    return item;
  }

  /**
   * Gives the Item its barcode `B-<nnnn>-<MMYY>` once. An Item that already has one
   * keeps it and the same value is returned. A generated value that collides with an
   * existing barcode is not kept: `409`, and the Item stays without one.
   */
  async assignBarcode(id: string): Promise<string> {
    const item = await this.findById(id);
    if (item.barcode) {
      return item.barcode;
    }
    const barcode = await this.metadataService.nextBusinessCode(
      BusinessCodeType.BARCODE,
      new Date(),
    );
    let saved: Item | null;
    try {
      saved = await this.itemModel
        .findOneAndUpdate(
          { id, deletedAt: null, barcode: { $exists: false } },
          { $set: { barcode } },
          { new: true, runValidators: true },
        )
        .lean<Item>()
        .exec();
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ConflictException(`Barcode ${barcode} is already registered`);
      }
      throw error;
    }
    if (saved) {
      return barcode;
    }
    // Someone else labeled the Item between the read and the write.
    const current = await this.findById(id);
    if (current.barcode) {
      return current.barcode;
    }
    throw new ConflictException(`Barcode ${barcode} is already registered`);
  }

  /**
   * The Item half of a handled dock action (docs/scanning-flows.md §4.7): it sets `status`,
   * `currentLocationId` and `currentLegId`. The write only happens from the state the
   * action expects, so a message that arrives twice, or late after the item has moved on,
   * changes nothing and the item never goes backwards:
   *
   * - pickup and scan-out: the item is `CREATED` or `AT_DOCK` at the event's Location;
   * - scan-in and delivery: the item is `IN_TRANSIT` on the event's leg;
   * - missing: the item is not `DELIVERED`;
   * - found: the item is `EXCEPTION`; it becomes `AT_DOCK` at the event's Location.
   */
  async applyHandled(event: ItemActionEvent): Promise<void> {
    const { expected, changes, leavesLeg } = transitionOf(event);
    const result = await this.itemModel
      .updateOne(
        { id: event.itemId, deletedAt: null, ...expected },
        leavesLeg
          ? { $set: changes, $unset: { currentLegId: 1 } }
          : { $set: changes },
        { runValidators: true },
      )
      .exec();
    if (result.matchedCount === 0) {
      // Not found is an error. Any other item is already past this action.
      await this.findById(event.itemId);
    }
  }

  /** Non-deleted Items with these public ids. Missing ids are omitted. */
  async findByIds(ids: string[]): Promise<Item[]> {
    if (ids.length === 0) {
      return [];
    }
    return this.itemModel
      .find({ id: { $in: ids }, deletedAt: null })
      .lean<Item[]>()
      .exec();
  }

  /** The non-deleted Items of one booking, in item code order. */
  async findByShipmentId(shipmentId: string): Promise<Item[]> {
    return this.itemModel
      .find({ shipmentId, deletedAt: null })
      .sort({ itemCode: 1 })
      .lean<Item[]>()
      .exec();
  }

  /** The non-deleted Items of several bookings, one query, in item code order. */
  async findByShipmentIds(shipmentIds: string[]): Promise<Item[]> {
    if (shipmentIds.length === 0) {
      return [];
    }
    return this.itemModel
      .find({ shipmentId: { $in: shipmentIds }, deletedAt: null })
      .sort({ itemCode: 1 })
      .lean<Item[]>()
      .exec();
  }

  /** How many Items each of these bookings has. A booking without Items is omitted. */
  async countByShipmentIds(
    shipmentIds: string[],
  ): Promise<Map<string, number>> {
    if (shipmentIds.length === 0) {
      return new Map();
    }
    const rows = await this.itemModel
      .aggregate<{ _id: string; count: number }>([
        { $match: { shipmentId: { $in: shipmentIds }, deletedAt: null } },
        { $group: { _id: '$shipmentId', count: { $sum: 1 } } },
      ])
      .exec();
    return new Map(rows.map((row) => [row._id, row.count]));
  }

  /** Like `findByShipmentIds()`, but reads only the fields of `ItemSummary`. */
  async findSummariesByShipmentIds(
    shipmentIds: string[],
  ): Promise<ItemSummary[]> {
    if (shipmentIds.length === 0) {
      return [];
    }
    return this.itemModel
      .find(
        { shipmentId: { $in: shipmentIds }, deletedAt: null },
        {
          _id: 0,
          id: 1,
          itemCode: 1,
          itemUnit: 1,
          weight: 1,
          weightUnit: 1,
          shipmentId: 1,
        },
      )
      .sort({ itemCode: 1 })
      .lean<ItemSummary[]>()
      .exec();
  }

  /**
   * Applies a correction of a booked item: each sent field is written, `description: null`
   * removes the description, and the other fields stay. Returns the updated Item.
   */
  async correct(id: string, changes: UpdateItemDto): Promise<Item> {
    const set: Partial<Item> = {};
    if (typeof changes.description === 'string') {
      set.description = changes.description;
    }
    if (changes.itemUnit !== undefined) {
      set.itemUnit = changes.itemUnit;
    }
    if (changes.weight !== undefined) {
      set.weight = changes.weight;
    }
    if (changes.weightUnit !== undefined) {
      set.weightUnit = changes.weightUnit;
    }
    if (changes.dimensions !== undefined) {
      set.dimensions = changes.dimensions;
    }
    const update: UpdateQuery<Item> = { $set: set };
    if (changes.description === null) {
      update.$unset = { description: 1 };
    }

    const item = await this.itemModel
      .findOneAndUpdate({ id, deletedAt: null }, update, {
        new: true,
        runValidators: true,
      })
      .lean<Item>()
      .exec();
    if (!item) {
      throw new NotFoundException(`Item ${id} not found`);
    }
    return item;
  }

  /**
   * Inserts the items in order. If one fails, the earlier ones stay inserted;
   * the caller removes them by their ids.
   */
  async createMany(items: NewItem[]): Promise<void> {
    if (items.length > 0) {
      await this.itemModel.insertMany(items, { ordered: true });
    }
  }

  /** Whether any Item (deleted or not) has the Location as its current location. */
  async isAnyAtLocation(locationId: string): Promise<boolean> {
    return (
      (await this.itemModel.exists({ currentLocationId: locationId })) !== null
    );
  }

  /**
   * Rollback only: permanently removes Items that a failed operation created.
   * They never belonged to a saved shipment, so this is not a business deletion
   * (business deletions are soft deletes).
   */
  async removeCreatedForRollback(ids: string[]): Promise<void> {
    if (ids.length > 0) {
      await this.itemModel.deleteMany({ id: { $in: ids } }).exec();
    }
  }
}

/**
 * The state an item must be in for the action, the values the action writes, and whether
 * it leaves the leg (`currentLegId` is emptied once the item is no longer on a leg).
 */
function transitionOf(event: ItemActionEvent): {
  expected: FilterQuery<Item>;
  changes: Partial<Item>;
  leavesLeg: boolean;
} {
  switch (event.action) {
    case DockEventType.MANUAL_PICKUP:
    case DockEventType.SCAN_OUTBOUND:
      return {
        expected: {
          status: { $in: [ItemStatus.CREATED, ItemStatus.AT_DOCK] },
          currentLocationId: event.locationId,
        },
        changes: {
          status: ItemStatus.IN_TRANSIT,
          currentLegId: event.legId,
        },
        leavesLeg: false,
      };
    case DockEventType.SCAN_INBOUND:
      return {
        expected: {
          status: ItemStatus.IN_TRANSIT,
          currentLegId: event.legId,
        },
        changes: {
          status: ItemStatus.AT_DOCK,
          currentLocationId: event.locationId,
        },
        leavesLeg: true,
      };
    case DockEventType.MANUAL_DELIVERY:
      return {
        expected: {
          status: ItemStatus.IN_TRANSIT,
          currentLegId: event.legId,
        },
        changes: {
          status: ItemStatus.DELIVERED,
          currentLocationId: event.locationId,
        },
        leavesLeg: true,
      };
    case DockEventType.FOUND:
      return {
        expected: { status: ItemStatus.EXCEPTION },
        changes: {
          status: ItemStatus.AT_DOCK,
          currentLocationId: event.locationId,
        },
        leavesLeg: true,
      };
    case DockEventType.MISSING:
      return {
        expected: {
          status: { $nin: [ItemStatus.DELIVERED, ItemStatus.EXCEPTION] },
        },
        changes: { status: ItemStatus.EXCEPTION },
        leavesLeg: false,
      };
  }
}
