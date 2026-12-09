import { RouteStopSummary, RouteSummary, StopType } from '../api/api.models';
import { dockRouteQuery, dockRow } from './dock-row';

function stop(
  sequence: number,
  type: StopType,
  locationId: string,
  status: RouteStopSummary['status'],
  pendingTaskCount: number,
): RouteStopSummary {
  return {
    sequence,
    type,
    locationId,
    locationName: `Place ${locationId}`,
    locationType: 'CROSS_DOCK',
    province: 'Hanoi',
    status,
    pendingTaskCount,
  };
}

/** A route A (pickup) -> B (dropoff) -> C (pickup) -> D (dropoff): B and C are the same dock. */
const route: RouteSummary = {
  id: 'R1',
  routeNumber: 'R-0001-1126',
  status: 'IN_PROGRESS',
  driverName: 'Driver',
  vehiclePlate: '29A-000.01',
  appointment: { from: '2026-11-18T01:00:00.000Z', to: '2026-11-18T05:00:00.000Z' },
  shipmentCount: 3,
  stops: [
    stop(1, 'PICKUP', 'A', 'COMPLETED', 1),
    stop(2, 'DROPOFF', 'B', 'PROCESSING', 4),
    stop(3, 'PICKUP', 'B', 'PENDING', 4),
    stop(4, 'DROPOFF', 'D', 'PENDING', 0),
  ],
};

describe('dockRow', () => {
  it('shows the lane from the first to the last stop and the DROPOFF stop of an inbound dock', () => {
    expect(dockRow(route, 'B', 'DROPOFF')).toEqual({
      id: 'R1',
      routeNumber: 'R-0001-1126',
      status: 'IN_PROGRESS',
      appointment: route.appointment,
      shipmentCount: 3,
      from: { id: 'A', name: 'Place A', province: 'Hanoi' },
      to: { id: 'D', name: 'Place D', province: 'Hanoi' },
      stopCount: 4,
      stopStatus: 'PROCESSING',
      pendingTaskCount: 4,
    });
  });

  it('takes the PICKUP stop of an outbound dock, even at the same Location', () => {
    const row = dockRow(route, 'B', 'PICKUP');
    expect(row.stopStatus).toBe('PENDING');
    expect(row.pendingTaskCount).toBe(4);
  });

  it('starts as PENDING when the dock has no such stop', () => {
    const row = dockRow(route, 'Z', 'DROPOFF');
    expect(row.stopStatus).toBe('PENDING');
    expect(row.pendingTaskCount).toBe(0);
  });
});

describe('dockRouteQuery', () => {
  it('asks for the routes with a stop of that type at the dock', () => {
    expect(dockRouteQuery('D', 'DROPOFF')).toEqual({ stopLocationId: 'D', stopType: 'DROPOFF' });
    expect(dockRouteQuery('D', 'PICKUP')).toEqual({ stopLocationId: 'D', stopType: 'PICKUP' });
  });
});
