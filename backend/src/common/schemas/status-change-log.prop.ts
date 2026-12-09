import { PropOptions } from '@nestjs/mongoose';
import { Schema as MongooseSchema } from 'mongoose';
import { isStatusLog } from '../utils/status-log.util';

/**
 * Options of the `statusChangeLog` property of a Shipment, a Route and a Route stop
 * (see `status-log.util.ts`). The starting status is logged by each schema's
 * `pre('validate')` hook, so no place that creates a document can forget it.
 */
export const STATUS_CHANGE_LOG_PROP: PropOptions = {
  type: [MongooseSchema.Types.Mixed],
  default: [],
  validate: {
    validator: isStatusLog,
    message:
      'Each `statusChangeLog` entry must be `{ <status>: { when: Date } }`',
  },
};
