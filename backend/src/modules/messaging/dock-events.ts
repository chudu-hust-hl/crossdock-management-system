import { isValidUlid } from '../../common/utils/ulid.util';
import { DockEventType } from './dock-event-type.enum';

/** `dock.task.completed`: one dock task is COMPLETED. Ids only. */
export interface TaskCompletedEvent {
  eventId: string;
  /** ISO 8601. */
  occurredAt: string;
  taskId: string;
  itemId: string;
  routeId: string;
  locationId: string;
}

/**
 * `dock.item.handled`, `item.status.changed` and `route.status.changed`: one item was
 * handled at one stop. `taskId` is the task that decided the action: the scan task of a
 * scan/photo pair, or the EXCEPTION task. Pickup and delivery have none. Ids only.
 */
export interface ItemActionEvent {
  eventId: string;
  occurredAt: string;
  action: DockEventType;
  /** The deciding task; `null` for a pickup or a delivery, which write no task. */
  taskId: string | null;
  itemId: string;
  routeId: string;
  locationId: string;
  /** The leg (child shipment) of that task. */
  legId: string;
  /** The root shipment (the booking) of that leg. */
  rootId: string;
}

/** The fields of an item action event without `eventId` and `occurredAt`, which `publishEvent` adds. */
export type ItemActionFields = Omit<ItemActionEvent, 'eventId' | 'occurredAt'>;

/** The event to hand on to the next queue of the chain: same facts, a new envelope. */
export function actionFieldsOf(event: ItemActionEvent): ItemActionFields {
  const { eventId, occurredAt, ...fields } = event;
  void eventId;
  void occurredAt;
  return fields;
}

/** Reads a message body. A body that is not a task-completed event throws. */
export function parseTaskCompleted(content: Buffer): TaskCompletedEvent {
  const body = JSON.parse(content.toString('utf8')) as Record<string, unknown>;
  for (const key of ['taskId', 'itemId', 'routeId', 'locationId']) {
    assertUlid(body, key, content);
  }
  return body as unknown as TaskCompletedEvent;
}

/** Reads a message body. A body that is not an item action event throws. */
export function parseItemAction(content: Buffer): ItemActionEvent {
  const body = JSON.parse(content.toString('utf8')) as Record<string, unknown>;
  if (!Object.values(DockEventType).includes(body.action as DockEventType)) {
    throw new Error(`Not an item action event: ${content.toString('utf8')}`);
  }
  const manual =
    body.action === DockEventType.MANUAL_PICKUP ||
    body.action === DockEventType.MANUAL_DELIVERY;
  if (manual && body.taskId != null) {
    throw new Error(`Not an item action event: ${content.toString('utf8')}`);
  }
  for (const key of [
    ...(manual ? [] : ['taskId']),
    'itemId',
    'routeId',
    'locationId',
    'legId',
    'rootId',
  ]) {
    assertUlid(body, key, content);
  }
  return body as unknown as ItemActionEvent;
}

function assertUlid(
  body: Record<string, unknown>,
  key: string,
  content: Buffer,
): void {
  const value = body[key];
  if (typeof value !== 'string' || !isValidUlid(value)) {
    throw new Error(`Not a dock event: ${content.toString('utf8')}`);
  }
}
