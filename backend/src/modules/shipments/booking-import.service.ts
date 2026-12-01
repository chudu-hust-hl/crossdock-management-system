import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  BOOKING_ROUTING_KEY,
  EVENTS_EXCHANGE,
} from '../dock-tasks/dock-events.constants';
import { RabbitMqService } from '../dock-tasks/rabbitmq.service';
import { bookingTemplate, readBookingWorkbook } from './booking-workbook';
import { BookingBatch } from './schemas/booking-batch.schema';

/** Reads one Bookings workbook, stores the batch, and publishes one message per row. */
@Injectable()
export class BookingImportService {
  constructor(
    @InjectModel(BookingBatch.name)
    private readonly batches: Model<BookingBatch>,
    private readonly rabbit: RabbitMqService,
  ) {}

  template(): Promise<Buffer> {
    return bookingTemplate();
  }

  /**
   * Checks the whole file, then the broker. A bad file is `400` and stores nothing.
   * A broker that is down is `503` and stores nothing. A valid file stores one batch
   * and publishes `{ batchId, rowNumber }` for each data row.
   */
  async import(buffer: Buffer, uploadedBy: string): Promise<string> {
    const parsed = await readBookingWorkbook(buffer);
    this.rabbit.assertConnected();
    const batch = await this.batches.create({
      customerName: parsed.customerName,
      uploadedBy,
      status: parsed.rows.length === 0 ? 'FINISHED' : 'PENDING',
      rows: parsed.rows.map((row) => ({
        rowNumber: row.rowNumber,
        status: 'PENDING',
        booking: row.booking,
      })),
    });
    for (const row of batch.rows) {
      await this.rabbit.publish(
        EVENTS_EXCHANGE,
        BOOKING_ROUTING_KEY,
        Buffer.from(
          JSON.stringify({ batchId: batch.id, rowNumber: row.rowNumber }),
        ),
      );
    }
    return batch.id;
  }

  async findById(id: string): Promise<BookingBatch> {
    const batch = await this.batches.findOne({ id, deletedAt: null }).lean();
    if (!batch) {
      throw new NotFoundException(`Booking batch ${id} was not found`);
    }
    return batch;
  }
}
