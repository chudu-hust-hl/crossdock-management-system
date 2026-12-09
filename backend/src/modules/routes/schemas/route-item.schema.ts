import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { ulidValidator } from '../../../common/utils/ulid.util';

/**
 * One item on one leg of a route: which item (`itemId`) travels on which child shipment
 * (`shipmentId`). The item's own data (code, description, weight, barcode) is read from
 * the Item. Whether the item was handled at a stop is not stored here: the route consumer
 * step computes the stop status from the dock tasks (docs/scanning-flows.md §4).
 */
@Schema({ _id: false })
export class RouteItem {
  /** ULID `id` of the Item. */
  @Prop({ type: String, required: true, validate: ulidValidator })
  itemId!: string;

  /** ULID `id` of the child shipment that carries this item on the route. */
  @Prop({ type: String, required: true, validate: ulidValidator })
  shipmentId!: string;
}

export const RouteItemSchema = SchemaFactory.createForClass(RouteItem);
