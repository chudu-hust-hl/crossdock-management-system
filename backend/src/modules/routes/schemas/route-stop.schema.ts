import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { DeliveryPointStatus } from '../../../common/enums/delivery-point-status.enum';
import { DeliveryPointType } from '../../../common/enums/delivery-point-type.enum';
import {
  TimeWindow,
  TimeWindowSchema,
} from '../../../common/schemas/time-window.schema';
import { STATUS_CHANGE_LOG_PROP } from '../../../common/schemas/status-change-log.prop';
import { StatusChangeEntry } from '../../../common/utils/status-log.util';
import { ulidValidator } from '../../../common/utils/ulid.util';

/** The two kinds of stop. A route stop is never `TRANSIT`. */
export const ROUTE_STOP_TYPES = [
  DeliveryPointType.PICKUP,
  DeliveryPointType.DROPOFF,
];

/**
 * Embedded in Route; not a collection. A stop is ordered by `sequence` and identified by
 * its location and type: the same Location can be one PICKUP stop and one DROPOFF stop.
 */
@Schema({ _id: false })
export class RouteStop {
  @Prop({
    type: Number,
    required: true,
    min: 1,
    validate: {
      validator: (sequence: number) => Number.isInteger(sequence),
      message: '`sequence` must be an integer',
    },
  })
  sequence!: number;

  /** ULID `id` of the Location. */
  @Prop({ type: String, required: true, validate: ulidValidator })
  locationId!: string;

  /** PICKUP: legs are loaded here. DROPOFF: legs are unloaded here. */
  @Prop({ type: String, required: true, enum: ROUTE_STOP_TYPES })
  type!: DeliveryPointType;

  /**
   * ULID `id`s of the legs handled at this stop, a subset of the route's `shipmentIds`.
   * A leg is on one PICKUP stop (its first point) and on one later DROPOFF stop (its
   * second point). Legs with the same pick (or drop) location share the stop.
   */
  @Prop({ type: [{ type: String, validate: ulidValidator }], default: [] })
  shipmentIds!: string[];

  @Prop({ type: TimeWindowSchema, required: true, default: () => ({}) })
  appointment!: TimeWindow;

  @Prop({ type: TimeWindowSchema, required: true, default: () => ({}) })
  actualWindow!: TimeWindow;

  @Prop({
    type: String,
    required: true,
    enum: Object.values(DeliveryPointStatus),
    default: DeliveryPointStatus.PENDING,
  })
  status!: DeliveryPointStatus;

  /**
   * Store stops only: set when a pickup or delivery is confirmed, cleared once its events
   * are published. A date that stays means the API stopped in between; after a crash
   * `DockTasksService.republishUnpublished()` publishes the events again and clears it.
   */
  @Prop({ type: Date, default: null })
  confirmPendingAt!: Date | null;

  /** One entry per status the stop reached, oldest first (`status-log.util.ts`). */
  @Prop(STATUS_CHANGE_LOG_PROP)
  statusChangeLog!: StatusChangeEntry[];
}

export const RouteStopSchema = SchemaFactory.createForClass(RouteStop);
