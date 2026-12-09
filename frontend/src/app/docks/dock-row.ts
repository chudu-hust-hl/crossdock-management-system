import {
  PointStatus,
  RouteStatus,
  RouteStop,
  RouteSummary,
  RouteView,
  StopType,
  TimeWindow,
} from '../api/api.models';

/** One route as a dock sees it: its lane, and the stop and the pending tasks at this dock. */
export interface DockRow {
  id: string;
  routeNumber: string;
  status: RouteStatus;
  appointment: TimeWindow;
  shipmentCount: number;
  /** First and last stop of the route. */
  from: StopPlace;
  to: StopPlace;
  stopCount: number;
  /** Status of the stop of this type at this dock. */
  stopStatus: PointStatus;
  /** PENDING dock tasks of the route at this dock. */
  pendingTaskCount: number;
}

/** Name and province of a place on a route; the name is null for an unknown Location. */
export interface StopPlace {
  id: string;
  name: string | null;
  province: string | null;
}

/**
 * The query that lists the routes of one dock: the routes with a `DROPOFF` stop there
 * (inbound) or a `PICKUP` stop there (outbound).
 */
export function dockRouteQuery(
  locationId: string,
  type: StopType,
): { stopLocationId: string; stopType: StopType } {
  return { stopLocationId: locationId, stopType: type };
}

/** A route of `GET /routes`, seen from the dock through its stop of this type there. */
export function dockRow(route: RouteSummary, locationId: string, type: StopType): DockRow {
  const first = route.stops[0];
  const last = route.stops[route.stops.length - 1];
  const here = route.stops.find((stop) => stop.locationId === locationId && stop.type === type);
  return {
    id: route.id,
    routeNumber: route.routeNumber,
    status: route.status,
    appointment: route.appointment,
    shipmentCount: route.shipmentCount,
    from: placeOf(first),
    to: placeOf(last),
    stopCount: route.stops.length,
    stopStatus: here?.status ?? 'PENDING',
    pendingTaskCount: here?.pendingTaskCount ?? 0,
  };
}

/** The stops of a route view at one dock: a PICKUP stop, a DROPOFF stop, or both. */
export function stopsAtDock(view: RouteView, locationId: string): RouteStop[] {
  return [...view.route.stops]
    .filter((stop) => stop.locationId === locationId)
    .sort((left, right) => left.sequence - right.sequence);
}

function placeOf(stop: RouteSummary['stops'][number] | undefined): StopPlace {
  return {
    id: stop?.locationId ?? '',
    name: stop?.locationName ?? null,
    province: stop?.province ?? null,
  };
}
