import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { DeliveryPointType } from '../../common/enums/delivery-point-type.enum';
import { raisePoint } from '../../common/utils/delivery-point.util';
import { setStatus } from '../../common/utils/status-log.util';
import { ItemStatus } from '../items/enums/item-status.enum';
import { ItemsService } from '../items/items.service';
import { Item } from '../items/schemas/item.schema';
import { ItemActionEvent } from '../messaging/dock-events';
import { ShipmentStatus } from './enums/shipment-status.enum';
import {
  BookingPath,
  hasLeftLeg,
  hasReachedLegEnd,
  itemPosition,
  pathOf,
  pointStatusFor,
} from './item-progress';
import { DeliveryInfo } from './schemas/delivery-info.schema';
import { Shipment, ShipmentDocument } from './schemas/shipment.schema';

const LEG_RANK: Record<ShipmentStatus, number> = {
  [ShipmentStatus.CREATED]: 0,
  [ShipmentStatus.IN_TRANSIT]: 1,
  [ShipmentStatus.AT_DOCK]: 2,
  [ShipmentStatus.DELIVERED]: 3,
  [ShipmentStatus.EXCEPTION]: 4,
  [ShipmentStatus.CANCELLED]: 5,
};

/** An item that is not lost, with where it is on the path of its booking. */
interface ActiveItem {
  item: Item;
  position: number;
}

/**
 * The shipment half of a handled dock action (docs/scanning-flows.md §6). Once the item
 * is updated, it recomputes every leg of the event's booking and the root from the
 * booking's Items (see `item-progress.ts`): where an item is on the path says which legs
 * it has left and reached. Statuses only move forward, so running it twice writes the
 * same values, and every change of a status is logged in `statusChangeLog`. It reads
 * the Items through `ItemsService` and writes only `shipments`.
 */
@Injectable()
export class ShipmentStatusService {
  constructor(
    @InjectModel(Shipment.name)
    private readonly shipmentModel: Model<Shipment>,
    private readonly itemsService: ItemsService,
  ) {}

  async apply(event: ItemActionEvent): Promise<void> {
    const eventLeg = await this.shipmentModel.findOne({
      id: event.legId,
      deletedAt: null,
    });
    if (!eventLeg?.parentId) {
      throw new Error(`Leg ${event.legId} was not found`);
    }
    const root = await this.shipmentModel.findOne({
      id: eventLeg.parentId,
      deletedAt: null,
    });
    if (!root) {
      throw new Error(`Root shipment ${eventLeg.parentId} was not found`);
    }
    const [legs, items] = await Promise.all([
      this.shipmentModel.find({
        id: { $in: root.childrenIds },
        deletedAt: null,
      }),
      this.itemsService.findByShipmentId((root as Shipment).id),
    ]);

    const path = pathOf(root);
    const active: ActiveItem[] = items.flatMap((item) => {
      const position = itemPosition(item, path);
      return item.status === ItemStatus.EXCEPTION || position === null
        ? []
        : [{ item, position }];
    });
    const hasException = items.some(
      (item) => item.status === ItemStatus.EXCEPTION,
    );
    // The time the action was completed, not the time this message is processed.
    const at = new Date(event.completedAt);

    for (const leg of legs) {
      // The leg's own Items (`Shipment.itemIds`), not every Item of the booking.
      const legItemIds = new Set((leg as Shipment).itemIds);
      this.rollUpLeg(
        leg,
        path,
        active.filter(({ item }) => legItemIds.has(item.id)),
        legItemIds.size > 0,
        at,
      );
      await leg.save();
    }
    this.rollUpRoot(root, legs, path, active, hasException, at);
    await root.save();
  }

  /**
   * §6 leg table. An item counts as "at the destination" once it is at or beyond the end
   * of the leg on the booking's path, even if it has moved on since. The leg's first
   * point follows how many items left, its second how many arrived.
   */
  private rollUpLeg(
    leg: ShipmentDocument,
    path: BookingPath,
    active: ActiveItem[],
    hasItems: boolean,
    at: Date,
  ): void {
    // Mongoose types a hydrated document's `id` as `any`; the schema's is a string.
    const legId = (leg as Shipment).id;
    const legIndex = path.legIds.indexOf(legId);
    const [origin, destination] = pointsInOrder(leg);
    const arrived = active.filter(({ position }) =>
      hasReachedLegEnd(position, legIndex),
    ).length;
    const left = active.filter(({ position }) =>
      hasLeftLeg(position, legIndex),
    ).length;

    let target: ShipmentStatus = ShipmentStatus.CREATED;
    if (hasItems && active.length === 0) {
      target = ShipmentStatus.EXCEPTION;
    } else if (active.length > 0 && arrived === active.length) {
      target =
        destination.type === DeliveryPointType.DROPOFF
          ? ShipmentStatus.DELIVERED
          : ShipmentStatus.AT_DOCK;
    } else if (
      active.some(
        ({ item }) =>
          item.status === ItemStatus.IN_TRANSIT && item.currentLegId === legId,
      )
    ) {
      target = ShipmentStatus.IN_TRANSIT;
    }
    // A leg whose items were all lost is EXCEPTION; when one is found again it is computed anew.
    const recovered =
      leg.status === ShipmentStatus.EXCEPTION &&
      target !== ShipmentStatus.EXCEPTION;
    if (recovered || LEG_RANK[target] > LEG_RANK[leg.status]) {
      setStatus(leg, target, at);
    }

    raisePoint(origin, pointStatusFor(left, active.length), at);
    raisePoint(destination, pointStatusFor(arrived, active.length), at);
  }

  /**
   * §6 root table over all its items and legs. Point 0 follows how many items left
   * the pickup, point `p` how many reached it.
   */
  private rollUpRoot(
    root: ShipmentDocument,
    legs: ShipmentDocument[],
    path: BookingPath,
    active: ActiveItem[],
    hasException: boolean,
    at: Date,
  ): void {
    const legStatus = new Map(
      legs.map((leg) => [(leg as Shipment).id, leg.status]),
    );
    const statuses = path.legIds.map((id) => legStatus.get(id));
    const lastLeg = path.legIds[path.legIds.length - 1];

    let target: ShipmentStatus = ShipmentStatus.CREATED;
    if (hasException) {
      target = ShipmentStatus.EXCEPTION;
    } else if (legStatus.get(lastLeg) === ShipmentStatus.DELIVERED) {
      target = ShipmentStatus.DELIVERED;
    } else if (statuses.includes(ShipmentStatus.IN_TRANSIT)) {
      target = ShipmentStatus.IN_TRANSIT;
    } else if (statuses.includes(ShipmentStatus.AT_DOCK)) {
      target = ShipmentStatus.AT_DOCK;
    }
    const next = nextRootStatus(root.status, target);
    setStatus(root, next, at);

    const points = [...root.deliveryInfos].sort(
      (left, right) => left.sequence - right.sequence,
    );
    points.forEach((point, index) => {
      const passed = active.filter(({ position }) =>
        index === 0
          ? hasLeftLeg(position, 0)
          : hasReachedLegEnd(position, index - 1),
      ).length;
      raisePoint(point, pointStatusFor(passed, active.length), at);
    });
  }
}

/**
 * The root's IN_TRANSIT and AT_DOCK alternate hop by hop along the path. It never
 * returns to CREATED and never leaves DELIVERED or CANCELLED. It leaves EXCEPTION only
 * when no item is lost any more (an item was found again): `computed` is EXCEPTION
 * exactly while some item is.
 */
function nextRootStatus(
  current: ShipmentStatus,
  computed: ShipmentStatus,
): ShipmentStatus {
  if (current === ShipmentStatus.EXCEPTION) {
    return computed;
  }
  const final = [ShipmentStatus.DELIVERED, ShipmentStatus.CANCELLED];
  if (final.includes(current) || computed === ShipmentStatus.CREATED) {
    return current;
  }
  return computed;
}

function pointsInOrder(leg: Shipment): [DeliveryInfo, DeliveryInfo] {
  const points = [...leg.deliveryInfos].sort(
    (left, right) => left.sequence - right.sequence,
  );
  if (points.length !== 2) {
    throw new Error(`Leg ${leg.id} does not have two delivery points`);
  }
  return [points[0], points[1]];
}
