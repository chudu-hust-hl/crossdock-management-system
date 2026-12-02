import { DockEventType } from './enums/dock-event-type.enum';

/** RabbitMQ names of docs/scanning-flows.md §8. Declared only by `RabbitMqService`. */
export const EVENTS_EXCHANGE = 'crossdock.events';
export const DEAD_LETTER_EXCHANGE = 'crossdock.dlx';
export const ROLLUP_QUEUE = 'crossdock.rollup';
export const ROLLUP_DEAD_LETTER_QUEUE = 'crossdock.rollup.dlq';
export const ROLLUP_FAILED_ROUTING_KEY = 'crossdock.rollup.failed';

/** Excel booking (docs/business-workflows.md §4.5). Not read by the rollup consumer. */
export const BOOKING_QUEUE = 'crossdock.booking';
export const BOOKING_DEAD_LETTER_QUEUE = 'crossdock.booking.dlq';
export const BOOKING_FAILED_ROUTING_KEY = 'crossdock.booking.failed';
export const BOOKING_ROUTING_KEY = 'booking.requested';
export const SHIPMENT_BOOKED_ROUTING_KEY = 'shipment.booked';

/** Route planning for an Excel row. Not read by the rollup or booking consumers. */
export const PLANNING_QUEUE = 'crossdock.planning';
export const PLANNING_DEAD_LETTER_QUEUE = 'crossdock.planning.dlq';
export const PLANNING_FAILED_ROUTING_KEY = 'crossdock.planning.failed';

export const ROUTING_KEYS = {
  pickupConfirmed: 'route.pickup.confirmed',
  scanCompleted: 'dock.scan.completed',
  itemMissing: 'dock.item.missing',
  deliveryConfirmed: 'route.delivery.confirmed',
} as const;

/** Each message type is published with one routing key. */
export const ROUTING_KEY_OF: Record<DockEventType, string> = {
  [DockEventType.MANUAL_PICKUP]: ROUTING_KEYS.pickupConfirmed,
  [DockEventType.SCAN_INBOUND]: ROUTING_KEYS.scanCompleted,
  [DockEventType.SCAN_OUTBOUND]: ROUTING_KEYS.scanCompleted,
  [DockEventType.MISSING]: ROUTING_KEYS.itemMissing,
  [DockEventType.MANUAL_DELIVERY]: ROUTING_KEYS.deliveryConfirmed,
};

/** Header counting how often the rollup of a message has failed. */
export const RETRY_HEADER = 'x-retry';
/** After this many failed rollups the message goes to the dead-letter queue. */
export const MAX_ROLLUP_ATTEMPTS = 3;
/** After this many unexpected booking failures the message goes to `crossdock.booking.dlq`. */
export const MAX_BOOKING_ATTEMPTS = 3;
/** After this many planning failures the message goes to `crossdock.planning.dlq`. */
export const MAX_PLANNING_ATTEMPTS = 3;

/** `errorCode` of the EXCEPTION task written by "mark missing". */
export const MISSING_ERROR_CODE = 'MISSING';
