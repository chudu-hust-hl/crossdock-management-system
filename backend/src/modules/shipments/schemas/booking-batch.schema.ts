import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema } from 'mongoose';
import { generateUlid, ulidValidator } from '../../../common/utils/ulid.util';
import type { BookingRowBody } from '../booking-workbook';

export type BookingBatchDocument = HydratedDocument<BookingBatch>;

/** One data row of an accepted workbook (docs/schema-design.md §12). */
@Schema({ _id: false })
export class BookingBatchRow {
  @Prop({ type: Number, required: true })
  rowNumber!: number;

  @Prop({
    type: String,
    required: true,
    enum: ['PENDING', 'BOOKED', 'FAILED'],
  })
  status!: 'PENDING' | 'BOOKED' | 'FAILED';

  @Prop({ type: String, validate: ulidValidator })
  shipmentId?: string;

  @Prop({ type: String })
  shipmentCode?: string;

  @Prop({ type: String })
  error?: string;

  @Prop({
    type: String,
    enum: ['PENDING', 'PLANNED', 'FAILED'],
  })
  planStatus?: 'PENDING' | 'PLANNED' | 'FAILED';

  @Prop({ type: String })
  planError?: string;

  /** The one-item booking body, without `customerName` and without `barcode`. */
  @Prop({ type: MongooseSchema.Types.Mixed, required: true })
  booking!: BookingRowBody;
}

const BookingBatchRowSchema = SchemaFactory.createForClass(BookingBatchRow);

/**
 * One accepted Excel upload. The workbook itself is not stored.
 * `PENDING` while a row is still `PENDING`, or `BOOKED` with `planStatus` `PENDING`.
 * `FINISHED` when every row is `FAILED`, or `BOOKED` with `planStatus` `PLANNED` or `FAILED`.
 */
@Schema({ collection: 'booking_batches', timestamps: true })
export class BookingBatch {
  @Prop({
    type: String,
    required: true,
    unique: true,
    immutable: true,
    default: generateUlid,
    validate: ulidValidator,
  })
  id!: string;

  @Prop({ type: String, required: true, trim: true })
  customerName!: string;

  @Prop({ type: String, required: true, validate: ulidValidator })
  uploadedBy!: string;

  @Prop({
    type: String,
    required: true,
    enum: ['PENDING', 'FINISHED'],
    default: 'PENDING',
  })
  status!: 'PENDING' | 'FINISHED';

  @Prop({ type: [BookingBatchRowSchema], required: true })
  rows!: BookingBatchRow[];

  @Prop({ type: Date, default: null })
  deletedAt!: Date | null;
}

export const BookingBatchSchema = SchemaFactory.createForClass(BookingBatch);
