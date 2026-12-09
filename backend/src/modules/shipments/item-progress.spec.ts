import { DeliveryPointStatus } from '../../common/enums/delivery-point-status.enum';
import { ItemStatus } from '../items/enums/item-status.enum';
import {
  BookingPath,
  hasLeftLeg,
  hasReachedLegEnd,
  itemPosition,
  pathOf,
  pointStatusFor,
} from './item-progress';

// A -> A' -> B' -> B: points 0..3, legs L0 (A -> A'), L1 (A' -> B'), L2 (B' -> B).
const path: BookingPath = {
  locationIds: ['A', 'A1', 'B1', 'B'],
  legIds: ['L0', 'L1', 'L2'],
};

describe('item path position', () => {
  it('puts a created item at point 0', () => {
    expect(
      itemPosition(
        { status: ItemStatus.CREATED, currentLocationId: 'A' },
        path,
      ),
    ).toBe(0);
  });

  it('puts an item in transit between two points', () => {
    expect(
      itemPosition(
        {
          status: ItemStatus.IN_TRANSIT,
          currentLocationId: 'A1',
          currentLegId: 'L1',
        },
        path,
      ),
    ).toBe(1.5);
  });

  it('puts an item at a dock or delivered on its point', () => {
    expect(
      itemPosition(
        { status: ItemStatus.AT_DOCK, currentLocationId: 'B1' },
        path,
      ),
    ).toBe(2);
    expect(
      itemPosition(
        { status: ItemStatus.DELIVERED, currentLocationId: 'B' },
        path,
      ),
    ).toBe(3);
  });

  it('cannot place an exception item or an unknown leg', () => {
    expect(
      itemPosition(
        { status: ItemStatus.EXCEPTION, currentLocationId: 'A' },
        path,
      ),
    ).toBeNull();
    expect(
      itemPosition({ status: ItemStatus.IN_TRANSIT, currentLegId: 'X' }, path),
    ).toBeNull();
  });

  it('tells whether an item left or reached the ends of a leg', () => {
    // On leg L1: left L0's start and reached L0's end, left L1's start, not reached it.
    expect(hasLeftLeg(1.5, 0)).toBe(true);
    expect(hasReachedLegEnd(1.5, 0)).toBe(true);
    expect(hasLeftLeg(1.5, 1)).toBe(true);
    expect(hasReachedLegEnd(1.5, 1)).toBe(false);
    // At the dock A': arrived from L0, not yet left on L1.
    expect(hasReachedLegEnd(1, 0)).toBe(true);
    expect(hasLeftLeg(1, 1)).toBe(false);
  });

  it('reads the path of a root shipment in sequence order', () => {
    const root = {
      childrenIds: ['L0'],
      deliveryInfos: [
        { sequence: 2, locationId: 'B' },
        { sequence: 1, locationId: 'A' },
      ],
    };
    expect(pathOf(root as never)).toEqual({
      locationIds: ['A', 'B'],
      legIds: ['L0'],
    });
  });

  it('turns a count into a point status', () => {
    expect(pointStatusFor(0, 3)).toBe(DeliveryPointStatus.PENDING);
    expect(pointStatusFor(1, 3)).toBe(DeliveryPointStatus.PROCESSING);
    expect(pointStatusFor(3, 3)).toBe(DeliveryPointStatus.COMPLETED);
    expect(pointStatusFor(0, 0)).toBe(DeliveryPointStatus.PENDING);
  });
});
