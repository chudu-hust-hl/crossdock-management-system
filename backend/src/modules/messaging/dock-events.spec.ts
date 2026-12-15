import { generateUlid } from '../../common/utils/ulid.util';
import { DockEventType } from './dock-event-type.enum';
import { parseItemAction } from './dock-events';

const body = (value: unknown) => Buffer.from(JSON.stringify(value));

describe('dock events', () => {
  const ids = () => ({
    occurredAt: '2026-12-09T08:05:00.000Z',
    taskId: generateUlid(),
    itemId: generateUlid(),
    routeId: generateUlid(),
    locationId: generateUlid(),
  });

  it('reads an item action event', () => {
    const event = {
      eventId: generateUlid(),
      completedAt: '2026-12-09T08:00:00.000Z',
      action: DockEventType.SCAN_INBOUND,
      ...ids(),
      legId: generateUlid(),
    };
    expect(parseItemAction(body(event))).toEqual(event);
  });

  it('uses the publish time when a queued message has no completedAt', () => {
    const event = {
      action: DockEventType.SCAN_INBOUND,
      ...ids(),
      legId: generateUlid(),
    };
    expect(parseItemAction(body(event)).completedAt).toBe(event.occurredAt);
  });

  it('rejects a time that is not a date', () => {
    const event = {
      action: DockEventType.SCAN_INBOUND,
      ...ids(),
      legId: generateUlid(),
    };
    expect(() =>
      parseItemAction(body({ ...event, completedAt: 'yesterday' })),
    ).toThrow('Not a dock event');
    expect(() =>
      parseItemAction(body({ ...event, occurredAt: 'now' })),
    ).toThrow('Not a dock event');
  });

  it('rejects an item action event with an unknown action or a missing leg', () => {
    const event = { ...ids(), legId: generateUlid() };
    expect(() => parseItemAction(body({ ...event, action: 'JUMP' }))).toThrow(
      'Not an item action event',
    );
    expect(() =>
      parseItemAction(
        body({ ...event, action: DockEventType.MISSING, legId: undefined }),
      ),
    ).toThrow('Not a dock event');
  });

  it('reads a found event, which needs the missing task that it resolves', () => {
    const event = {
      occurredAt: '2026-12-09T08:05:00.000Z',
      action: DockEventType.FOUND,
      taskId: generateUlid(),
      itemId: generateUlid(),
      routeId: generateUlid(),
      locationId: generateUlid(),
      legId: generateUlid(),
    };
    expect(parseItemAction(body(event)).action).toBe(DockEventType.FOUND);
    expect(() => parseItemAction(body({ ...event, taskId: null }))).toThrow(
      'Not a dock event',
    );
  });

  it('reads a pickup or delivery event without a task', () => {
    const event = {
      occurredAt: '2026-12-09T08:05:00.000Z',
      action: DockEventType.MANUAL_PICKUP,
      taskId: null,
      itemId: generateUlid(),
      routeId: generateUlid(),
      locationId: generateUlid(),
      legId: generateUlid(),
    };
    expect(parseItemAction(body(event)).taskId).toBeNull();
    expect(() =>
      parseItemAction(body({ ...event, taskId: generateUlid() })),
    ).toThrow('Not an item action event');
    expect(() =>
      parseItemAction(body({ ...event, action: DockEventType.SCAN_INBOUND })),
    ).toThrow('Not a dock event');
  });
});
