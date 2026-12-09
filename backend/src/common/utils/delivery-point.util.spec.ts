import { DeliveryPointStatus } from '../enums/delivery-point-status.enum';
import { Point, raisePoint } from './delivery-point.util';

function point(status = DeliveryPointStatus.PENDING): Point {
  return {
    status,
    actualWindow: { from: null, to: null },
  };
}

describe('raisePoint', () => {
  const now = new Date('2026-11-13T07:30:00.000Z');

  it('moves a point forward and sets the window', () => {
    const target = point();
    raisePoint(target, DeliveryPointStatus.PROCESSING, now);
    expect(target.status).toBe(DeliveryPointStatus.PROCESSING);
    expect(target.actualWindow.from).toEqual(now);
    expect(target.actualWindow.to).toBeNull();

    raisePoint(target, DeliveryPointStatus.COMPLETED, now);
    expect(target.status).toBe(DeliveryPointStatus.COMPLETED);
    expect(target.actualWindow.to).toEqual(now);
  });

  it('never moves a point backwards', () => {
    const target = point(DeliveryPointStatus.COMPLETED);
    raisePoint(target, DeliveryPointStatus.PROCESSING, now);
    expect(target.status).toBe(DeliveryPointStatus.COMPLETED);
  });

  it('copies the window of the source when it is known', () => {
    const target = point();
    const from = new Date('2026-11-13T05:00:00.000Z');
    const to = new Date('2026-11-13T06:00:00.000Z');
    raisePoint(target, DeliveryPointStatus.COMPLETED, now, { from, to });
    expect(target.actualWindow).toEqual({ from, to });
  });

  it('logs the move of a stop that has a status change log', () => {
    const stop: Point = { ...point(), statusChangeLog: [] };
    raisePoint(stop, DeliveryPointStatus.PROCESSING, now);
    raisePoint(stop, DeliveryPointStatus.PROCESSING, now);
    raisePoint(stop, DeliveryPointStatus.PENDING, now);
    raisePoint(stop, DeliveryPointStatus.FAILED, now);
    raisePoint(stop, DeliveryPointStatus.COMPLETED, now);

    expect(stop.status).toBe(DeliveryPointStatus.FAILED);
    expect(stop.statusChangeLog).toEqual([
      { processing: { when: now } },
      { failed: { when: now } },
    ]);
  });

  it('does not touch the log of a delivery point that has none', () => {
    const target = point();
    raisePoint(target, DeliveryPointStatus.PROCESSING, now);

    expect(target).not.toHaveProperty('statusChangeLog');
  });
});
