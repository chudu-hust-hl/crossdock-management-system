import { generateUlid } from '../../common/utils/ulid.util';
import { DockEventType } from './dock-event-type.enum';
import {
  actionFieldsOf,
  parseItemAction,
  parseTaskCompleted,
} from './dock-events';

const body = (value: unknown) => Buffer.from(JSON.stringify(value));

describe('dock events', () => {
  const ids = () => ({
    taskId: generateUlid(),
    itemId: generateUlid(),
    routeId: generateUlid(),
    locationId: generateUlid(),
  });

  it('reads a task-completed event', () => {
    const event = { eventId: generateUlid(), occurredAt: 'now', ...ids() };
    expect(parseTaskCompleted(body(event))).toEqual(event);
  });

  it('rejects a task-completed event whose id is not a ULID', () => {
    expect(() =>
      parseTaskCompleted(body({ ...ids(), taskId: 'not-a-ulid' })),
    ).toThrow('Not a dock event');
  });

  it('reads an item action event and hands on the same facts', () => {
    const event = {
      eventId: generateUlid(),
      occurredAt: 'now',
      action: DockEventType.SCAN_INBOUND,
      ...ids(),
      legId: generateUlid(),
      rootId: generateUlid(),
    };
    const parsed = parseItemAction(body(event));
    expect(parsed).toEqual(event);
    expect(actionFieldsOf(parsed)).toEqual({
      action: event.action,
      taskId: event.taskId,
      itemId: event.itemId,
      routeId: event.routeId,
      locationId: event.locationId,
      legId: event.legId,
      rootId: event.rootId,
    });
  });

  it('rejects an item action event with an unknown action or a missing leg', () => {
    const event = { ...ids(), legId: generateUlid(), rootId: generateUlid() };
    expect(() => parseItemAction(body({ ...event, action: 'JUMP' }))).toThrow(
      'Not an item action event',
    );
    expect(() =>
      parseItemAction(
        body({ ...event, action: DockEventType.MISSING, legId: undefined }),
      ),
    ).toThrow('Not a dock event');
  });

  it('reads a pickup or delivery event without a task', () => {
    const event = {
      action: DockEventType.MANUAL_PICKUP,
      taskId: null,
      itemId: generateUlid(),
      routeId: generateUlid(),
      locationId: generateUlid(),
      legId: generateUlid(),
      rootId: generateUlid(),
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
