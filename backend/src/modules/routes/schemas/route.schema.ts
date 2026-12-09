import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema } from 'mongoose';
import { ROUTE_NUMBER_PATTERN } from '../../../common/constants/business-code-patterns';
import {
  TimeWindow,
  TimeWindowSchema,
} from '../../../common/schemas/time-window.schema';
import { STATUS_CHANGE_LOG_PROP } from '../../../common/schemas/status-change-log.prop';
import { hasUniqueSequences } from '../../../common/utils/sequence.util';
import {
  logInitialStatus,
  StatusChangeEntry,
} from '../../../common/utils/status-log.util';
import { generateUlid, ulidValidator } from '../../../common/utils/ulid.util';
import { RouteStatus } from '../enums/route-status.enum';
import { RouteItem, RouteItemSchema } from './route-item.schema';
import { RouteStop, RouteStopSchema } from './route-stop.schema';

export type RouteDocument = HydratedDocument<Route>;

@Schema({ collection: 'routes', timestamps: true })
export class Route {
  @Prop({
    type: String,
    required: true,
    unique: true,
    immutable: true,
    default: generateUlid,
    validate: ulidValidator,
  })
  id!: string;

  @Prop({
    type: String,
    required: true,
    unique: true,
    trim: true,
    match: [
      ROUTE_NUMBER_PATTERN,
      '`{VALUE}` is not a valid route number (R-<nnnn>-MMYY)',
    ],
  })
  routeNumber!: string;

  /** ULID `id`s of the child shipments carried by this route. The root is never listed. */
  @Prop({ type: [{ type: String, validate: ulidValidator }], default: [] })
  shipmentIds!: string[];

  /** One row per item and leg: which item travels on which leg of this route. */
  @Prop({ type: [RouteItemSchema], default: [] })
  items!: RouteItem[];

  /**
   * Ordered by `sequence`. The first stop is where the route starts and the last is
   * where it ends; there are no separate `from` / `to` fields.
   */
  @Prop({
    type: [RouteStopSchema],
    default: [],
    validate: {
      validator: hasUniqueSequences,
      message: 'Each stop must have a different `sequence`',
    },
  })
  stops!: RouteStop[];

  @Prop({
    type: String,
    required: true,
    enum: Object.values(RouteStatus),
    default: RouteStatus.PLANNED,
  })
  status!: RouteStatus;

  /** One entry per status the route reached, oldest first (`status-log.util.ts`). */
  @Prop(STATUS_CHANGE_LOG_PROP)
  statusChangeLog!: StatusChangeEntry[];

  @Prop({ type: TimeWindowSchema, required: true, default: () => ({}) })
  appointment!: TimeWindow;

  @Prop({ type: TimeWindowSchema, required: true, default: () => ({}) })
  actualWindow!: TimeWindow;

  @Prop({ type: String, required: true, trim: true })
  driverName!: string;

  @Prop({ type: String, required: true, trim: true })
  vehiclePlate!: string;

  /**
   * ULID `id` of the User who created the route.
   * Booking writes the placeholder; it does not look up a User.
   */
  @Prop({ type: String, required: true, validate: ulidValidator })
  createdBy!: string;

  @Prop({ type: MongooseSchema.Types.Mixed })
  metadata?: Record<string, unknown>;

  /** Soft delete: `null` while the document exists. */
  @Prop({ type: Date, default: null })
  deletedAt!: Date | null;

  createdAt!: Date;
  updatedAt!: Date;
}

export const RouteSchema = SchemaFactory.createForClass(Route);

RouteSchema.index({ shipmentIds: 1 });
/** The routes with a stop at a Location (the dock screens, `GET /routes?stopLocationId=`). */
RouteSchema.index({ 'stops.locationId': 1, 'stops.type': 1 });
RouteSchema.index({ status: 1, 'appointment.from': 1 });

/** A new route logs its starting status, and so does each of its new stops. */
RouteSchema.pre('validate', function (this: RouteDocument) {
  if (!this.isNew) {
    return;
  }
  const now = new Date();
  logInitialStatus(this, now);
  for (const stop of this.stops) {
    logInitialStatus(stop, now);
  }
});
