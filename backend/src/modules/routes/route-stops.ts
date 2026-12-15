import { DeliveryPointStatus } from '../../common/enums/delivery-point-status.enum';
import { DeliveryPointType } from '../../common/enums/delivery-point-type.enum';
import { statusEntry } from '../../common/utils/status-log.util';
import { RouteStop } from './schemas/route-stop.schema';

/** The two ends of a leg (child shipment) as a route needs them. */
export interface LegEnds {
  id: string;
  /** Location and appointment of point 1: where the leg is loaded. */
  pickup: { locationId: string; appointment: Window };
  /** Location and appointment of point 2: where the leg is unloaded. */
  dropoff: { locationId: string; appointment: Window };
}

type Window = { from: Date | null; to: Date | null };

/** A stop is identified by its Location and its type. */
export interface StopRef {
  type: DeliveryPointType;
  locationId: string;
}

export function newStop(
  type: DeliveryPointType.PICKUP | DeliveryPointType.DROPOFF,
  locationId: string,
  legId: string,
  appointment: Window,
  now: Date,
): RouteStop {
  return {
    sequence: 0,
    locationId,
    type,
    shipmentIds: [legId],
    appointment: { from: appointment.from, to: appointment.to },
    actualWindow: { from: null, to: null },
    status: DeliveryPointStatus.PENDING,
    confirmPendingAt: null,
    statusChangeLog: [statusEntry(DeliveryPointStatus.PENDING, now)],
  };
}

/** The stops of a route that carries only this leg: a PICKUP and then a DROPOFF. */
export function stopsOfLeg(leg: LegEnds, now: Date): RouteStop[] {
  return renumber([
    newStop(
      DeliveryPointType.PICKUP,
      leg.pickup.locationId,
      leg.id,
      leg.pickup.appointment,
      now,
    ),
    newStop(
      DeliveryPointType.DROPOFF,
      leg.dropoff.locationId,
      leg.id,
      leg.dropoff.appointment,
      now,
    ),
  ]);
}

export function sameStop(stop: StopRef, other: StopRef): boolean {
  return stop.type === other.type && stop.locationId === other.locationId;
}

/** Gives the stops `sequence` 1..n in the order of the list. */
export function renumber(stops: RouteStop[]): RouteStop[] {
  return stops.map((stop, index) => ({ ...stop, sequence: index + 1 }));
}

/** Takes the legs off every stop and drops the stops that are left without a leg. */
export function removeLegs(
  stops: RouteStop[],
  legIds: ReadonlySet<string>,
): RouteStop[] {
  return renumber(
    stops
      .map((stop) => ({
        ...stop,
        shipmentIds: stop.shipmentIds.filter((id) => !legIds.has(id)),
      }))
      .filter((stop) => stop.shipmentIds.length > 0),
  );
}

/**
 * Puts the legs on the stops. A leg joins the PICKUP and the DROPOFF stop of its
 * Location when they exist (legs that pick up or drop off at the same Location share a
 * stop). A missing PICKUP stop is inserted just before the leg's DROPOFF stop when that
 * exists, else it goes last; a missing DROPOFF stop goes last. The order is checked
 * afterwards by `orderErrors`.
 */
export function addLegs(
  stops: RouteStop[],
  legs: readonly LegEnds[],
  now: Date,
): RouteStop[] {
  const result = stops.map((stop) => ({ ...stop }));
  for (const leg of legs) {
    const dropoffAt = () =>
      result.findIndex(
        (stop) =>
          stop.type === DeliveryPointType.DROPOFF &&
          stop.locationId === leg.dropoff.locationId,
      );
    const pickup = result.find(
      (stop) =>
        stop.type === DeliveryPointType.PICKUP &&
        stop.locationId === leg.pickup.locationId,
    );
    if (pickup) {
      pickup.shipmentIds = [...pickup.shipmentIds, leg.id];
    } else {
      const created = newStop(
        DeliveryPointType.PICKUP,
        leg.pickup.locationId,
        leg.id,
        leg.pickup.appointment,
        now,
      );
      const before = dropoffAt();
      result.splice(before >= 0 ? before : result.length, 0, created);
    }
    const dropoff = result[dropoffAt()];
    if (dropoff) {
      dropoff.shipmentIds = [...dropoff.shipmentIds, leg.id];
    } else {
      result.push(
        newStop(
          DeliveryPointType.DROPOFF,
          leg.dropoff.locationId,
          leg.id,
          leg.dropoff.appointment,
          now,
        ),
      );
    }
  }
  return renumber(result);
}

/**
 * Orders the stops as `order` says. Returns `null` when `order` is not exactly the set
 * of stops (a stop missing, unknown or repeated).
 */
export function applyStopOrder(
  stops: RouteStop[],
  order: readonly StopRef[],
): RouteStop[] | null {
  if (order.length !== stops.length) {
    return null;
  }
  const ordered: RouteStop[] = [];
  for (const ref of order) {
    const stop = stops.find((candidate) => sameStop(candidate, ref));
    if (!stop || ordered.includes(stop)) {
      return null;
    }
    ordered.push(stop);
  }
  return renumber(ordered);
}

/**
 * Every leg must be picked up at a stop that comes before the stop where it is dropped off.
 * `codeOf` names a leg by its shipment code in the message; a leg without one is named by id.
 */
export function orderErrors(
  stops: readonly RouteStop[],
  legIds: readonly string[],
  codeOf: ReadonlyMap<string, string> = new Map(),
): string[] {
  const errors: string[] = [];
  for (const legId of legIds) {
    const pickup = stops.find(
      (stop) =>
        stop.type === DeliveryPointType.PICKUP &&
        stop.shipmentIds.includes(legId),
    );
    const dropoff = stops.find(
      (stop) =>
        stop.type === DeliveryPointType.DROPOFF &&
        stop.shipmentIds.includes(legId),
    );
    if (!pickup || !dropoff || pickup.sequence >= dropoff.sequence) {
      errors.push(
        `Leg ${codeOf.get(legId) ?? legId} must be picked up at a stop before the stop where it is dropped off`,
      );
    }
  }
  return errors;
}
