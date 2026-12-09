import { generateUlid } from '../../../common/utils/ulid.util';
import { ItemUnit } from '../../items/enums/item-unit.enum';
import { WeightUnit } from '../../items/enums/weight-unit.enum';
import { Item } from '../../items/schemas/item.schema';
import { Route } from '../schemas/route.schema';
import { toRouteResponse } from './route-response.dto';

function route(rows: Route['items']): Route {
  return {
    id: generateUlid(),
    routeNumber: 'R-0001-1226',
    shipmentIds: [],
    items: rows,
    stops: [],
    appointment: { from: null, to: null },
    actualWindow: { from: null, to: null },
  } as unknown as Route;
}

describe('toRouteResponse', () => {
  it('returns the status change log of the route and of each stop, stops in order', () => {
    const when = new Date('2026-12-09T08:00:00.000Z');
    const stop = (sequence: number) => ({
      sequence,
      locationId: generateUlid(),
      type: sequence === 1 ? 'PICKUP' : 'DROPOFF',
      shipmentIds: [],
      appointment: { from: null, to: null },
      actualWindow: { from: null, to: null },
      status: 'PENDING',
      statusChangeLog: [{ pending: { when } }],
    });
    const response = toRouteResponse(
      {
        ...route([]),
        status: 'PLANNED',
        statusChangeLog: [{ planned: { when } }],
        stops: [stop(2), stop(1)],
      } as unknown as Route,
      [],
    );

    expect(response.statusChangeLog).toEqual([{ planned: { when } }]);
    expect(response.stops.map((entry) => entry.sequence)).toEqual([1, 2]);
    expect(response.stops[0].statusChangeLog).toEqual([{ pending: { when } }]);
    expect(response).not.toHaveProperty('fromLocationId');
    expect(response).not.toHaveProperty('slot');
  });

  const legId = generateUlid();
  const known = {
    id: generateUlid(),
    itemCode: 'T-0001-1226',
    barcode: 'B-0001-1226',
    description: 'Carton A',
    itemUnit: ItemUnit.BOX,
    weight: 1.5,
    weightUnit: WeightUnit.KG,
  } as Item;

  it('joins each route row with the data of its Item', () => {
    const response = toRouteResponse(
      route([{ itemId: known.id, shipmentId: legId }]),
      [known],
    );

    expect(response.items).toEqual([
      {
        itemId: known.id,
        shipmentId: legId,
        itemCode: 'T-0001-1226',
        barcode: 'B-0001-1226',
        description: 'Carton A',
        itemUnit: 'BOX',
        weight: 1.5,
        weightUnit: 'KG',
      },
    ]);
  });

  it('shows a missing barcode and description as null', () => {
    const bare = { ...known, barcode: undefined, description: undefined };

    const [row] = toRouteResponse(
      route([{ itemId: known.id, shipmentId: legId }]),
      [bare],
    ).items;

    expect(row.barcode).toBeNull();
    expect(row.description).toBeNull();
  });

  it('leaves out a row whose Item is not in the list', () => {
    const response = toRouteResponse(
      route([
        { itemId: known.id, shipmentId: legId },
        { itemId: generateUlid(), shipmentId: legId },
      ]),
      [known],
    );

    expect(response.items.map((row) => row.itemId)).toEqual([known.id]);
  });
});
