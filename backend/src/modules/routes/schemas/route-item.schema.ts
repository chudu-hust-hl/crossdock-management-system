import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { ulidValidator } from '../../../common/utils/ulid.util';

/**
 * One item on one leg of a route: which item (`itemId`) travels on which child shipment
 * (`shipmentId`). The item's own data (code, description, weight, barcode) is read from
 * the Item. `leftAt`, `arrivedAt` and `missingLocationId` are written only by the route
 * consumer step (docs/scanning-flows.md §4): they record what a handled dock action did
 * on this route, and the stop and route status are computed from them.
 */
@Schema({ _id: false })
export class RouteItem {
  /** ULID `id` of the Item. */
  @Prop({ type: String, required: true, validate: ulidValidator })
  itemId!: string;

  /** ULID `id` of the child shipment that carries this item on the route. */
  @Prop({ type: String, required: true, validate: ulidValidator })
  shipmentId!: string;

  /** The item left the origin stop: a manual pickup or a committed scan-out. */
  @Prop({ type: Date })
  leftAt?: Date;

  /** The item reached the destination stop: a committed scan-in or a manual delivery. */
  @Prop({ type: Date })
  arrivedAt?: Date;

  /** ULID `id` of the stop where the item was marked missing. */
  @Prop({ type: String, validate: ulidValidator })
  missingLocationId?: string;
}

export const RouteItemSchema = SchemaFactory.createForClass(RouteItem);
