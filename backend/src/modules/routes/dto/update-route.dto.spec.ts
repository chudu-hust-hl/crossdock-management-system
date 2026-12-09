import { validateBody } from '../../../../test/utils/validate-body';
import { DeliveryPointType } from '../../../common/enums/delivery-point-type.enum';
import { generateUlid } from '../../../common/utils/ulid.util';
import { updateRouteErrors } from '../routes.service';
import { UpdateRouteDto } from './update-route.dto';

describe('UpdateRouteDto', () => {
  const leg = generateUlid();
  const location = generateUlid();

  it('accepts each part alone and all together', async () => {
    const all = await validateBody(UpdateRouteDto, {
      addShipmentIds: [leg],
      removeShipmentIds: [generateUlid()],
      stopOrder: [{ type: 'PICKUP', locationId: location }],
      failStops: [{ type: 'DROPOFF', locationId: location }],
    });
    const only = await validateBody(UpdateRouteDto, {
      failStops: [{ type: 'DROPOFF', locationId: location }],
    });

    expect(all.errors).toEqual([]);
    expect(all.value!.stopOrder![0]).toMatchObject({ type: 'PICKUP' });
    expect(only.errors).toEqual([]);
  });

  it('rejects ids that are not ULIDs, repeats, empty lists and TRANSIT stops', async () => {
    const { errors } = await validateBody(UpdateRouteDto, {
      addShipmentIds: ['x', leg, leg],
      removeShipmentIds: [],
      stopOrder: [{ type: 'TRANSIT', locationId: 'nope' }],
    });

    const text = errors.join(' | ');
    expect(text).toContain('addShipmentIds');
    expect(text).toContain('removeShipmentIds');
    expect(text).toContain('stopOrder.0.type');
    expect(text).toContain('stopOrder.0.locationId');
  });

  it('rejects other fields', async () => {
    const { errors } = await validateBody(UpdateRouteDto, {
      addShipmentIds: [leg],
      shipmentIds: [leg],
    });

    expect(errors).toEqual(['property shipmentIds should not exist']);
  });
});

describe('updateRouteErrors', () => {
  const leg = generateUlid();
  const stop = {
    type: DeliveryPointType.PICKUP,
    locationId: generateUlid(),
  } as const;

  it('needs at least one part', () => {
    expect(updateRouteErrors({})).toEqual([
      'Send at least one of addShipmentIds, removeShipmentIds, stopOrder and failStops',
    ]);
  });

  it('refuses a shipment to add and remove at once', () => {
    expect(
      updateRouteErrors({ addShipmentIds: [leg], removeShipmentIds: [leg] }),
    ).toEqual([
      'A shipment cannot be in both addShipmentIds and removeShipmentIds',
    ]);
  });

  it('refuses a repeated stop', () => {
    expect(updateRouteErrors({ stopOrder: [stop, stop] })).toEqual([
      'stopOrder must not repeat a stop',
    ]);
    expect(updateRouteErrors({ failStops: [stop, stop] })).toEqual([
      'failStops must not repeat a stop',
    ]);
  });

  it('accepts a valid request', () => {
    expect(updateRouteErrors({ stopOrder: [stop], failStops: [stop] })).toEqual(
      [],
    );
  });
});
