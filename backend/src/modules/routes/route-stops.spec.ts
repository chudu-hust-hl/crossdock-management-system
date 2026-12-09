import { DeliveryPointType } from '../../common/enums/delivery-point-type.enum';
import {
  addLegs,
  applyStopOrder,
  LegEnds,
  orderErrors,
  removeLegs,
  stopsOfLeg,
} from './route-stops';

const now = new Date('2026-12-09T08:00:00.000Z');
const empty = { from: null, to: null };

function leg(id: string, from: string, to: string): LegEnds {
  return {
    id,
    pickup: { locationId: from, appointment: empty },
    dropoff: { locationId: to, appointment: empty },
  };
}

/** Compact view: `PICKUP@HP[L1,L2]`. */
function show(stops: ReturnType<typeof stopsOfLeg>): string[] {
  return stops.map(
    (stop) =>
      `${stop.sequence}:${stop.type === DeliveryPointType.PICKUP ? 'P' : 'D'}@${stop.locationId}[${stop.shipmentIds.join(',')}]`,
  );
}

describe('route stops', () => {
  // The route Hai Phong -> Ha Noi, and a leg Hung Yen -> Ninh Binh joining it.
  const main = leg('L1', 'HP', 'HN');
  const joiner = leg('L2', 'HY', 'NB');

  it('gives a route of one leg a PICKUP and a DROPOFF stop, both PENDING and logged', () => {
    const stops = stopsOfLeg(main, now);

    expect(show(stops)).toEqual(['1:P@HP[L1]', '2:D@HN[L1]']);
    expect(stops[0].status).toBe('PENDING');
    expect(stops[0].statusChangeLog).toEqual([{ pending: { when: now } }]);
  });

  it('puts an unrelated leg on new stops at the end', () => {
    const stops = addLegs(stopsOfLeg(main, now), [joiner], now);

    expect(show(stops)).toEqual([
      '1:P@HP[L1]',
      '2:D@HN[L1]',
      '3:P@HY[L2]',
      '4:D@NB[L2]',
    ]);
    expect(orderErrors(stops, ['L1', 'L2'])).toEqual([]);
  });

  it('shares a stop when two legs pick up (or drop off) at the same Location', () => {
    const sharedPick = addLegs(
      stopsOfLeg(main, now),
      [leg('L3', 'HP', 'NB')],
      now,
    );
    expect(show(sharedPick)).toEqual([
      '1:P@HP[L1,L3]',
      '2:D@HN[L1]',
      '3:D@NB[L3]',
    ]);

    const sharedDrop = addLegs(
      stopsOfLeg(main, now),
      [leg('L4', 'HY', 'HN')],
      now,
    );
    expect(show(sharedDrop)).toEqual([
      '1:P@HP[L1]',
      '2:P@HY[L4]',
      '3:D@HN[L1,L4]',
    ]);
    expect(orderErrors(sharedDrop, ['L1', 'L4'])).toEqual([]);
  });

  it('keeps a Location that is a PICKUP and a DROPOFF as two stops', () => {
    // L5 ends at HN, where L6 starts: HN is a DROPOFF stop and a PICKUP stop.
    const stops = addLegs(
      stopsOfLeg(leg('L5', 'HP', 'HN'), now),
      [leg('L6', 'HN', 'NB')],
      now,
    );

    expect(show(stops)).toEqual([
      '1:P@HP[L5]',
      '2:D@HN[L5]',
      '3:P@HN[L6]',
      '4:D@NB[L6]',
    ]);
  });

  it('refuses an order that drops a leg before it is picked up', () => {
    // The DROPOFF stop of L7 exists first, its PICKUP stop is added last by the order.
    const stops = applyStopOrder(
      addLegs(stopsOfLeg(main, now), [joiner], now),
      [
        { type: DeliveryPointType.DROPOFF, locationId: 'NB' },
        { type: DeliveryPointType.PICKUP, locationId: 'HY' },
        { type: DeliveryPointType.PICKUP, locationId: 'HP' },
        { type: DeliveryPointType.DROPOFF, locationId: 'HN' },
      ],
    )!;

    expect(show(stops)).toEqual([
      '1:D@NB[L2]',
      '2:P@HY[L2]',
      '3:P@HP[L1]',
      '4:D@HN[L1]',
    ]);
    expect(orderErrors(stops, ['L1', 'L2'])).toEqual([
      'Leg L2 must be picked up at a stop before the stop where it is dropped off',
    ]);
  });

  it('names a leg by its shipment code when it knows one', () => {
    const stops = addLegs(stopsOfLeg(main, now), [joiner], now);
    const swapped = applyStopOrder(stops, [
      { type: DeliveryPointType.DROPOFF, locationId: 'HN' },
      { type: DeliveryPointType.PICKUP, locationId: 'HP' },
      { type: DeliveryPointType.PICKUP, locationId: 'HY' },
      { type: DeliveryPointType.DROPOFF, locationId: 'NB' },
    ])!;

    expect(
      orderErrors(swapped, ['L1', 'L2'], new Map([['L1', 'S-0001-1126']])),
    ).toEqual([
      'Leg S-0001-1126 must be picked up at a stop before the stop where it is dropped off',
    ]);
  });

  it('lets the stops be reordered while each leg stays picked up first', () => {
    const stops = addLegs(stopsOfLeg(main, now), [joiner], now);
    const reordered = applyStopOrder(stops, [
      { type: DeliveryPointType.PICKUP, locationId: 'HP' },
      { type: DeliveryPointType.PICKUP, locationId: 'HY' },
      { type: DeliveryPointType.DROPOFF, locationId: 'HN' },
      { type: DeliveryPointType.DROPOFF, locationId: 'NB' },
    ])!;

    expect(show(reordered)).toEqual([
      '1:P@HP[L1]',
      '2:P@HY[L2]',
      '3:D@HN[L1]',
      '4:D@NB[L2]',
    ]);
    expect(orderErrors(reordered, ['L1', 'L2'])).toEqual([]);
  });

  it('rejects an order that is not exactly the set of stops', () => {
    const stops = stopsOfLeg(main, now);
    const pickup = { type: DeliveryPointType.PICKUP, locationId: 'HP' };
    const dropoff = { type: DeliveryPointType.DROPOFF, locationId: 'HN' };

    expect(applyStopOrder(stops, [pickup])).toBeNull();
    expect(applyStopOrder(stops, [pickup, pickup])).toBeNull();
    expect(
      applyStopOrder(stops, [
        pickup,
        { type: DeliveryPointType.DROPOFF, locationId: 'XX' },
      ]),
    ).toBeNull();
    expect(applyStopOrder(stops, [dropoff, pickup])).not.toBeNull();
  });

  it('removes a leg from its stops and drops the stops left without a leg', () => {
    const stops = addLegs(
      addLegs(stopsOfLeg(main, now), [leg('L4', 'HY', 'HN')], now),
      [joiner],
      now,
    );
    const left = removeLegs(stops, new Set(['L4', 'L2']));

    expect(show(left)).toEqual(['1:P@HP[L1]', '2:D@HN[L1]']);
    expect(show(removeLegs(left, new Set(['L1'])))).toEqual([]);
  });
});
