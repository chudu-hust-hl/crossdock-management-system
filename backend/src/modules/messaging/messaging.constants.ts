/** RabbitMQ names of docs/scanning-flows.md §8. Declared only by `RabbitMqService`. */
export const EVENTS_EXCHANGE = 'crossdock.events';
export const DEAD_LETTER_EXCHANGE = 'crossdock.dlx';

/** One message per handled dock action. */
export const ROUTING_KEYS = {
  itemHandled: 'dock.item.handled',
} as const;

export const ITEM_HANDLED_QUEUE = 'crossdock.item-handled';

/**
 * Every queue that `RabbitMqService.consume` retries: the routing key it is bound to and
 * the routing key of its dead-letter queue (`<queue>.dlq`). The queue name is the key.
 */
export const DOCK_CHAIN_QUEUES = {
  [ITEM_HANDLED_QUEUE]: {
    routingKey: ROUTING_KEYS.itemHandled,
    failedRoutingKey: 'crossdock.item-handled.failed',
  },
} as const;

/** Excel booking (docs/business-workflows.md §4.5). */
export const BOOKING_QUEUE = 'crossdock.booking';
export const BOOKING_DEAD_LETTER_QUEUE = 'crossdock.booking.dlq';
export const BOOKING_FAILED_ROUTING_KEY = 'crossdock.booking.failed';
export const BOOKING_ROUTING_KEY = 'booking.requested';
export const SHIPMENT_BOOKED_ROUTING_KEY = 'shipment.booked';

/** Route planning for an Excel row. */
export const PLANNING_QUEUE = 'crossdock.planning';
export const PLANNING_DEAD_LETTER_QUEUE = 'crossdock.planning.dlq';
export const PLANNING_FAILED_ROUTING_KEY = 'crossdock.planning.failed';

/** Header counting how often the handling of a message has failed. */
export const RETRY_HEADER = 'x-retry';
/** After this many failed handlings a `dock.item.handled` message goes to its dead-letter queue. */
export const MAX_CHAIN_ATTEMPTS = 3;
/** After this many unexpected booking failures the message goes to `crossdock.booking.dlq`. */
export const MAX_BOOKING_ATTEMPTS = 3;
/** After this many planning failures the message goes to `crossdock.planning.dlq`. */
export const MAX_PLANNING_ATTEMPTS = 3;

/** `errorCode` of the EXCEPTION task written by "mark missing". */
export const MISSING_ERROR_CODE = 'MISSING';
