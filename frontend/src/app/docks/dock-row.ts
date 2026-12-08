import {
  DockDirection,
  RouteEnd,
  RouteSlot,
  RouteStatus,
  RouteSummary,
  TimeWindow,
} from '../api/api.models';

/** One route as a dock sees it: the other end, and the stop and the pending tasks at this dock. */
export interface DockRow {
  id: string;
  routeNumber: string;
  status: RouteStatus;
  /** Set with `slot` on a dock–dock route; absent on a dedicated route. */
  serviceDate?: string;
  slot?: RouteSlot;
  appointment: TimeWindow;
  shipmentCount: number;
  /** The end of the route that is not this dock. */
  otherEnd: RouteEnd;
  /** Status of the route stop at this dock. */
  stopStatus: RouteEnd['stopStatus'];
  /** PENDING dock tasks of the route at this dock. */
  pendingTaskCount: number;
}

/**
 * The query that lists the routes of one dock: `toLocationId` for the routes that arrive
 * there (inbound), `fromLocationId` for the routes that leave it (outbound).
 */
export function dockRouteQuery(
  locationId: string,
  direction: DockDirection | string,
): { toLocationId: string } | { fromLocationId: string } {
  return direction === 'inbound' ? { toLocationId: locationId } : { fromLocationId: locationId };
}

/** A route of `GET /routes`, seen from the dock: inbound, the dock is `to`; outbound, it is `from`. */
export function dockRow(route: RouteSummary, direction: DockDirection | string): DockRow {
  const inbound = direction === 'inbound';
  const here = inbound ? route.to : route.from;
  return {
    id: route.id,
    routeNumber: route.routeNumber,
    status: route.status,
    ...(route.serviceDate !== undefined && { serviceDate: route.serviceDate }),
    ...(route.slot !== undefined && { slot: route.slot }),
    appointment: route.appointment,
    shipmentCount: route.shipmentCount,
    otherEnd: inbound ? route.from : route.to,
    stopStatus: here.stopStatus,
    pendingTaskCount: here.pendingTaskCount,
  };
}
