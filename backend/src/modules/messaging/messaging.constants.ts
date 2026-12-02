/** RabbitMQ names of docs/scanning-flows.md §8. Declared only by `RabbitMqService`. */
export const EVENTS_EXCHANGE = 'crossdock.events';
export const DEAD_LETTER_EXCHANGE = 'crossdock.dlx';

/** The dock chain: task completed -> item handled -> item status -> route status. */
export const ROUTING_KEYS = {
  taskCompleted: 'dock.task.completed',
  itemHandled: 'dock.item.handled',
  itemStatusChanged: 'item.status.changed',
  routeStatusChanged: 'route.status.changed',
} as const;

export const DOCK_TASK_QUEUE = 'crossdock.dock-tasks';
export const ITEM_QUEUE = 'crossdock.items';
export const ROUTE_QUEUE = 'crossdock.routes';
export const SHIPMENT_STATUS_QUEUE = 'crossdock.shipment-status';

/**
 * Every queue of the dock chain: the routing key it is bound to and the routing key
 * of its dead-letter queue (`<queue>.dlq`). The queue name is the key of the entry.
 */
export const DOCK_CHAIN_QUEUES = {
  [DOCK_TASK_QUEUE]: {
    routingKey: ROUTING_KEYS.taskCompleted,
    failedRoutingKey: 'crossdock.dock-tasks.failed',
  },
  [ITEM_QUEUE]: {
    routingKey: ROUTING_KEYS.itemHandled,
    failedRoutingKey: 'crossdock.items.failed',
  },
  [ROUTE_QUEUE]: {
    routingKey: ROUTING_KEYS.itemStatusChanged,
    failedRoutingKey: 'crossdock.routes.failed',
  },
  [SHIPMENT_STATUS_QUEUE]: {
    routingKey: ROUTING_KEYS.routeStatusChanged,
    failedRoutingKey: 'crossdock.shipment-status.failed',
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
/** After this many failed handlings a dock-chain message goes to its dead-letter queue. */
export const MAX_CHAIN_ATTEMPTS = 3;
/** After this many unexpected booking failures the message goes to `crossdock.booking.dlq`. */
export const MAX_BOOKING_ATTEMPTS = 3;
/** After this many planning failures the message goes to `crossdock.planning.dlq`. */
export const MAX_PLANNING_ATTEMPTS = 3;

/** `errorCode` of the EXCEPTION task written by "mark missing". */
export const MISSING_ERROR_CODE = 'MISSING';
