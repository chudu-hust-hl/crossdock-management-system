import { validateBody } from '../../../../test/utils/validate-body';
import { generateUlid } from '../../../common/utils/ulid.util';
import { ListDockTasksQueryDto } from './list-dock-tasks-query.dto';

describe('ListDockTasksQueryDto', () => {
  const ids = () => ({ locationId: generateUlid(), routeId: generateUlid() });

  it('needs a Location and a route, and nothing else', async () => {
    const { errors } = await validateBody(ListDockTasksQueryDto, ids());

    expect(errors).toEqual([]);
  });

  it('has no status filter: every task of the route at the dock is listed', async () => {
    const { errors } = await validateBody(ListDockTasksQueryDto, {
      ...ids(),
      status: 'PENDING',
    });

    expect(errors).toEqual(['property status should not exist']);
  });

  it.each([
    [{ routeId: generateUlid() }, 'locationId must be a ULID'],
    [{ locationId: generateUlid() }, 'routeId must be a ULID'],
  ])('rejects %j', async (query, message) => {
    const { errors } = await validateBody(ListDockTasksQueryDto, query);

    expect(errors).toContain(message);
  });
});
