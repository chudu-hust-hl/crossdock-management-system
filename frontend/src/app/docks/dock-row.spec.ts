import { RouteEnd, RouteSummary } from '../api/api.models';
import { dockRouteQuery, dockRow } from './dock-row';

function end(id: string, stopStatus: RouteEnd['stopStatus'], pendingTaskCount: number): RouteEnd {
  return {
    id,
    name: `Place ${id}`,
    type: 'CROSS_DOCK',
    province: 'Hanoi',
    stopStatus,
    pendingTaskCount,
  };
}

const route: RouteSummary = {
  id: 'R1',
  routeNumber: 'R-0001-1126',
  status: 'IN_PROGRESS',
  driverName: 'Driver',
  vehiclePlate: '29A-000.01',
  serviceDate: '2026-11-18',
  slot: 'MORNING',
  appointment: { from: '2026-11-18T01:00:00.000Z', to: '2026-11-18T05:00:00.000Z' },
  shipmentCount: 3,
  from: end('A', 'COMPLETED', 1),
  to: end('B', 'PROCESSING', 4),
};

describe('dockRow', () => {
  it('shows an inbound route from its destination: the other end is the origin', () => {
    expect(dockRow(route, 'inbound')).toEqual({
      id: 'R1',
      routeNumber: 'R-0001-1126',
      status: 'IN_PROGRESS',
      serviceDate: '2026-11-18',
      slot: 'MORNING',
      appointment: route.appointment,
      shipmentCount: 3,
      otherEnd: route.from,
      stopStatus: 'PROCESSING',
      pendingTaskCount: 4,
    });
  });

  it('shows an outbound route from its origin: the other end is the destination', () => {
    const row = dockRow(route, 'outbound');
    expect(row.otherEnd).toBe(route.to);
    expect(row.stopStatus).toBe('COMPLETED');
    expect(row.pendingTaskCount).toBe(1);
  });

  it('leaves serviceDate and slot out of a dedicated route', () => {
    const { serviceDate, slot, ...dedicated } = route;
    void serviceDate;
    void slot;
    const row = dockRow(dedicated, 'inbound');
    expect('serviceDate' in row).toBe(false);
    expect('slot' in row).toBe(false);
  });
});

describe('dockRouteQuery', () => {
  it('filters inbound by the destination and outbound by the origin', () => {
    expect(dockRouteQuery('D', 'inbound')).toEqual({ toLocationId: 'D' });
    expect(dockRouteQuery('D', 'outbound')).toEqual({ fromLocationId: 'D' });
  });
});
