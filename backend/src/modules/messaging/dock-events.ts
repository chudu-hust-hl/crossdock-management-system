import { isValidUlid } from '../../common/utils/ulid.util';
import { DockEventType } from './dock-event-type.enum';

/**
 * `dock.item.handled`: one item was handled at one stop. `taskId` is the task that decided the action: the scan task of a
 * scan/photo pair, or the EXCEPTION task. Pickup and delivery have none. Ids only.
 */
export interface ItemActionEvent {
  eventId: string;
  /** When the message was published (a republished event gets a later time). */
  occurredAt: string;
  /**
   * When the action was completed: the time every status change it causes is logged with.
   * `parseItemAction` fills it from `occurredAt` for a message queued before this field existed.
   */
  completedAt: string;
  action: DockEventType;
  /** The deciding task; `null` for a pickup or a delivery, which write no task. */
  taskId: string | null;
  itemId: string;
  routeId: string;
  locationId: string;
  /** The leg (child shipment) of that task. */
  legId: string;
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
  // A message queued before `completedAt` existed has none: its publish time stands in.
  body.completedAt ??= body.occurredAt;
  for (const key of ['occurredAt', 'completedAt']) {
    if (typeof body[key] !== 'string' || Number.isNaN(Date.parse(body[key]))) {
      throw new Error(`Not a dock event: ${content.toString('utf8')}`);
    }
  }
  for (const key of [
    ...(manual ? [] : ['taskId']),
    'itemId',
    'routeId',
    'locationId',
    'legId',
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
