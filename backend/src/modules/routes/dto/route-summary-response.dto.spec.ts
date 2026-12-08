import { DeliveryPointStatus } from '../../../common/enums/delivery-point-status.enum';
import { generateUlid } from '../../../common/utils/ulid.util';
import { LocationType } from '../../locations/enums/location-type.enum';
import { LocationSummary } from '../../locations/locations.service';
import { Route } from '../schemas/route.schema';
import { toRoutePageResponse } from './route-summary-response.dto';

describe('toRoutePageResponse', () => {
  const origin = generateUlid();
  const destination = generateUlid();
  const route = {
    id: generateUlid(),
    routeNumber: 'R-0001-1226',
    status: 'IN_PROGRESS',
    driverName: 'Nguyen Van Tai',
    vehiclePlate: '29A-000.01',
    appointment: { from: null, to: null },
    shipmentIds: ['a', 'b'],
    fromLocationId: origin,
    toLocationId: destination,
    stops: [
      {
        sequence: 1,
        locationId: origin,
        status: DeliveryPointStatus.COMPLETED,
      },
      {
        sequence: 2,
        locationId: destination,
        status: DeliveryPointStatus.PROCESSING,
      },
    ],
  } as unknown as Route;
  const locations = [
    {
      id: destination,
      name: 'Hanoi Dock',
      type: LocationType.CROSS_DOCK,
      address: { province: 'Hanoi' },
    },
  ] as LocationSummary[];
  const page = { items: [route], page: 1, limit: 20, total: 1 };

  it('gives each end the status of its stop and its pending task count', () => {
    const pending = new Map([[`${route.id}:${destination}`, 3]]);
    const [row] = toRoutePageResponse(page, locations, pending).items;

    expect(row.shipmentCount).toBe(2);
    expect(row.from).toMatchObject({
      id: origin,
      name: null,
      stopStatus: DeliveryPointStatus.COMPLETED,
      pendingTaskCount: 0,
    });
    expect(row.to).toMatchObject({
      id: destination,
      name: 'Hanoi Dock',
      province: 'Hanoi',
      stopStatus: DeliveryPointStatus.PROCESSING,
      pendingTaskCount: 3,
    });
  });

  it('counts the pending tasks of the same Location on another route separately', () => {
    const other = new Map([[`${generateUlid()}:${destination}`, 9]]);
    const [row] = toRoutePageResponse(page, locations, other).items;

    expect(row.to.pendingTaskCount).toBe(0);
  });

  it('falls back to PENDING when no stop is at that end', () => {
    const lone = { ...route, stops: [] } as unknown as Route;
    const [row] = toRoutePageResponse(
      { ...page, items: [lone] },
      locations,
      new Map(),
    ).items;

    expect(row.from.stopStatus).toBe(DeliveryPointStatus.PENDING);
    expect(row.to.stopStatus).toBe(DeliveryPointStatus.PENDING);
  });
});
