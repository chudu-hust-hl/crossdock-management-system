import { validateBody } from '../../../../test/utils/validate-body';
import { generateUlid } from '../../../common/utils/ulid.util';
import { ListRoutesQueryDto } from './list-routes-query.dto';

describe('ListRoutesQueryDto', () => {
  it('accepts the stop filters of a dock screen', async () => {
    const dock = generateUlid();
    const inbound = await validateBody(ListRoutesQueryDto, {
      stopLocationId: dock,
      stopType: 'DROPOFF',
    });
    const outbound = await validateBody(ListRoutesQueryDto, {
      stopLocationId: dock,
      stopType: 'PICKUP',
      status: 'PLANNED',
      page: '2',
    });

    expect(inbound.errors).toEqual([]);
    expect(inbound.value).toMatchObject({
      stopLocationId: dock,
      stopType: 'DROPOFF',
    });
    expect(outbound.errors).toEqual([]);
    expect(outbound.value).toMatchObject({
      stopLocationId: dock,
      stopType: 'PICKUP',
      status: 'PLANNED',
      page: 2,
    });
  });

  it('rejects a stop Location that is not a ULID and a stop type that is not a route stop', async () => {
    const { errors } = await validateBody(ListRoutesQueryDto, {
      stopLocationId: 'not-a-ulid',
      stopType: 'TRANSIT',
    });

    expect(errors).toHaveLength(2);
    expect(errors.join(' ')).toContain('stopLocationId');
    expect(errors.join(' ')).toContain('stopType');
  });

  it('rejects the removed `direction`, end and lane filters', async () => {
    const { errors } = await validateBody(ListRoutesQueryDto, {
      direction: 'inbound',
      fromLocationId: generateUlid(),
      toLocationId: generateUlid(),
      slot: 'MORNING',
      serviceDate: '2026-12-09',
    });

    expect(errors).toEqual([
      'property direction should not exist',
      'property fromLocationId should not exist',
      'property toLocationId should not exist',
      'property slot should not exist',
      'property serviceDate should not exist',
    ]);
  });
});
