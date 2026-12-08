import { validateBody } from '../../../../test/utils/validate-body';
import { generateUlid } from '../../../common/utils/ulid.util';
import { ListRoutesQueryDto } from './list-routes-query.dto';

describe('ListRoutesQueryDto', () => {
  it('accepts the two end filters of a dock screen', async () => {
    const dock = generateUlid();
    const inbound = await validateBody(ListRoutesQueryDto, {
      toLocationId: dock,
    });
    const outbound = await validateBody(ListRoutesQueryDto, {
      fromLocationId: dock,
      status: 'PLANNED',
      page: '2',
    });

    expect(inbound.errors).toEqual([]);
    expect(inbound.value).toMatchObject({ toLocationId: dock });
    expect(outbound.errors).toEqual([]);
    expect(outbound.value).toMatchObject({
      fromLocationId: dock,
      status: 'PLANNED',
      page: 2,
    });
  });

  it('rejects an end filter that is not a ULID', async () => {
    const { errors } = await validateBody(ListRoutesQueryDto, {
      toLocationId: 'not-a-ulid',
      fromLocationId: '123',
    });

    expect(errors).toHaveLength(2);
    expect(errors.join(' ')).toContain('fromLocationId');
    expect(errors.join(' ')).toContain('toLocationId');
  });

  it('rejects the old `direction` parameter of the dock list', async () => {
    const { errors } = await validateBody(ListRoutesQueryDto, {
      direction: 'inbound',
    });

    expect(errors).toEqual(['property direction should not exist']);
  });
});
