import { validateBody } from '../../../../test/utils/validate-body';
import { generateUlid } from '../../../common/utils/ulid.util';
import { ListShipmentsQueryDto } from './list-shipments-query.dto';

describe('ListShipmentsQueryDto', () => {
  it('defaults to page 1 of 20', async () => {
    const { value, errors } = await validateBody(ListShipmentsQueryDto, {});

    expect(errors).toEqual([]);
    expect(value).toMatchObject({ page: 1, limit: 20 });
  });

  it('accepts the three filters and trims the text ones', async () => {
    const { value, errors } = await validateBody(ListShipmentsQueryDto, {
      status: 'CREATED',
      code: ' s-0001 ',
      customerName: 'abc',
      page: '2',
    });

    expect(errors).toEqual([]);
    expect(value).toMatchObject({
      status: 'CREATED',
      code: 's-0001',
      customerName: 'abc',
      page: 2,
    });
  });

  it.each(['itemId', 'isRoot', 'parentId', 'locationId'])(
    'no longer filters by %s',
    async (name) => {
      const { errors } = await validateBody(ListShipmentsQueryDto, {
        [name]: generateUlid(),
      });

      expect(errors).toEqual([`property ${name} should not exist`]);
    },
  );

  it.each([
    ['sortBy', 'cost'],
    ['sortOrder', 'asc'],
  ])('no longer sorts: %s is rejected', async (name, value) => {
    const { errors } = await validateBody(ListShipmentsQueryDto, {
      [name]: value,
    });

    expect(errors).toEqual([`property ${name} should not exist`]);
  });

  it.each([
    [
      { status: 'LOST' },
      'status must be one of the following values: CREATED, IN_TRANSIT, AT_DOCK, DELIVERED, CANCELLED, EXCEPTION',
    ],
    [{ customerName: '' }, 'customerName should not be empty'],
    [{ limit: '1000' }, 'limit must not be greater than 100'],
    [{ id: generateUlid() }, 'property id should not exist'],
  ])('rejects %j', async (query, message) => {
    const { errors } = await validateBody(ListShipmentsQueryDto, query);

    expect(errors).toContain(message);
  });
});
