import { DeliveryPointStatus } from '../../../common/enums/delivery-point-status.enum';
import { DeliveryPointType } from '../../../common/enums/delivery-point-type.enum';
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
    stops: [
      {
        sequence: 2,
        type: DeliveryPointType.DROPOFF,
        locationId: destination,
        status: DeliveryPointStatus.PROCESSING,
      },
      {
        sequence: 1,
        type: DeliveryPointType.PICKUP,
        locationId: origin,
        status: DeliveryPointStatus.COMPLETED,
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

  it('lists the stops in order with their status and pending task count', () => {
    const pending = new Map([[`${route.id}:${destination}`, 3]]);
    const [row] = toRoutePageResponse(page, locations, pending).items;

    expect(row.shipmentCount).toBe(2);
    expect(row.stops.map((stop) => stop.sequence)).toEqual([1, 2]);
    expect(row.stops[0]).toMatchObject({
      type: DeliveryPointType.PICKUP,
      locationId: origin,
      locationName: null,
      status: DeliveryPointStatus.COMPLETED,
      pendingTaskCount: 0,
    });
    expect(row.stops[1]).toMatchObject({
      type: DeliveryPointType.DROPOFF,
      locationId: destination,
      locationName: 'Hanoi Dock',
      locationType: LocationType.CROSS_DOCK,
      province: 'Hanoi',
      status: DeliveryPointStatus.PROCESSING,
      pendingTaskCount: 3,
    });
  });

  it('counts the pending tasks of the same Location on another route separately', () => {
    const other = new Map([[`${generateUlid()}:${destination}`, 9]]);
    const [row] = toRoutePageResponse(page, locations, other).items;

    expect(row.stops[1].pendingTaskCount).toBe(0);
  });

  it('has no end fields: the first and last stop are the ends', () => {
    const [row] = toRoutePageResponse(page, locations, new Map()).items;

    expect(row).not.toHaveProperty('from');
    expect(row).not.toHaveProperty('to');
    expect(row).not.toHaveProperty('slot');
  });
});
