import { DeliveryPointStatus } from '../../common/enums/delivery-point-status.enum';
import { ItemStatus } from '../items/enums/item-status.enum';
import { Item } from '../items/schemas/item.schema';
import { Shipment } from './schemas/shipment.schema';

/**
 * Where an item is on the path of its booking (docs/scanning-flows.md §6). The path is
 * the root's `deliveryInfos` in `sequence` order, points 0..n, and leg `i` goes from
 * point `i` to point `i + 1`. The position of an item is:
 *
 * - `CREATED`: 0, at the pickup store;
 * - `IN_TRANSIT` on leg `j`: `j + 0.5`, between point `j` and point `j + 1`;
 * - `AT_DOCK` or `DELIVERED` at point `p`: `p`.
 *
 * An item only moves forward, so "has the item left point `i`" and "has it reached
 * point `i + 1`" are answered by comparing positions, whatever route carried it.
 */
export interface BookingPath {
  /** Location ids of the root's points, in `sequence` order. */
  locationIds: string[];
  /** Leg ids in path order: leg `i` goes from point `i` to point `i + 1`. */
  legIds: string[];
}

export function pathOf(
  root: Pick<Shipment, 'deliveryInfos' | 'childrenIds'>,
): BookingPath {
  const points = [...root.deliveryInfos].sort(
    (left, right) => left.sequence - right.sequence,
  );
  return {
    locationIds: points.map((point) => point.locationId),
    legIds: root.childrenIds,
  };
}

/** The position of an item on its booking's path, or `null` when it cannot be placed. */
export function itemPosition(
  item: Pick<Item, 'status' | 'currentLocationId' | 'currentLegId'>,
  path: BookingPath,
): number | null {
  if (item.status === ItemStatus.CREATED) {
    return 0;
  }
  if (item.status === ItemStatus.IN_TRANSIT) {
    const leg = path.legIds.indexOf(item.currentLegId ?? '');
    return leg < 0 ? null : leg + 0.5;
  }
  if (
    item.status === ItemStatus.AT_DOCK ||
    item.status === ItemStatus.DELIVERED
  ) {
    const point = path.locationIds.indexOf(item.currentLocationId ?? '');
    return point < 0 ? null : point;
  }
  return null;
}

/** The item has left the start of leg `legIndex`. */
export function hasLeftLeg(position: number, legIndex: number): boolean {
  return position > legIndex;
}

/** The item has reached the end of leg `legIndex`. */
export function hasReachedLegEnd(position: number, legIndex: number): boolean {
  return position >= legIndex + 1;
}

/** Status of a point from how many of the active items have passed it. */
export function pointStatusFor(
  count: number,
  total: number,
): DeliveryPointStatus {
  if (count === 0 || total === 0) {
    return DeliveryPointStatus.PENDING;
  }
  return count === total
    ? DeliveryPointStatus.COMPLETED
    : DeliveryPointStatus.PROCESSING;
}
