import { DeliveryPointStatus } from '../enums/delivery-point-status.enum';
import { TimeWindow } from '../schemas/time-window.schema';
import { setStatus, StatusChangeEntry } from './status-log.util';

/**
 * A route stop or a shipment delivery point. A stop has a `statusChangeLog`, which gets
 * an entry for every move; a delivery point has none.
 */
export type Point = {
  status: DeliveryPointStatus;
  actualWindow: TimeWindow;
  statusChangeLog?: StatusChangeEntry[];
};

// Statuses only move to a higher rank. FAILED is never overwritten.
const POINT_RANK: Record<DeliveryPointStatus, number> = {
  [DeliveryPointStatus.PENDING]: 0,
  [DeliveryPointStatus.ARRIVED]: 1,
  [DeliveryPointStatus.PROCESSING]: 2,
  [DeliveryPointStatus.COMPLETED]: 3,
  [DeliveryPointStatus.FAILED]: 4,
};

/**
 * Moves a point forward. `actualWindow.from` is set the first time it leaves PENDING
 * and `actualWindow.to` when it is COMPLETED, copied from `source` (the route stop)
 * when that is known, otherwise now. A point never moves backwards.
 */
export function raisePoint(
  point: Point,
  target: DeliveryPointStatus,
  now: Date,
  source?: TimeWindow,
): void {
  if (POINT_RANK[target] <= POINT_RANK[point.status]) {
    return;
  }
  if (point.statusChangeLog) {
    setStatus(
      point as Point & { statusChangeLog: StatusChangeEntry[] },
      target,
      now,
    );
  } else {
    point.status = target;
  }
  const from = point.actualWindow.from ?? source?.from ?? now;
  point.actualWindow.from = from;
  if (target === DeliveryPointStatus.COMPLETED && !point.actualWindow.to) {
    const to = source?.to ?? now;
    point.actualWindow.to = to < from ? from : to;
  }
}
