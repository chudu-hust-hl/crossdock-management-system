import {
  HttpException,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ConsumeMessage } from 'amqplib';
import { Model } from 'mongoose';
import {
  BOOKING_FAILED_ROUTING_KEY,
  BOOKING_ROUTING_KEY,
  DEAD_LETTER_EXCHANGE,
  EVENTS_EXCHANGE,
  MAX_BOOKING_ATTEMPTS,
  RETRY_HEADER,
  SHIPMENT_BOOKED_ROUTING_KEY,
} from '../dock-tasks/dock-events.constants';
import { RabbitMqService } from '../dock-tasks/rabbitmq.service';
import { refreshBatchStatus } from './booking-batch.status';
import { BookingRowBody } from './booking-workbook';
import { CreateShipmentDto } from './dto/create-shipment.dto';
import { BookingBatch } from './schemas/booking-batch.schema';
import { ShipmentsService } from './shipments.service';

interface BookingMessage {
  batchId: string;
  rowNumber: number;
}

/**
 * The one consumer of `crossdock.booking`. Each row calls `ShipmentsService.bookRoot()`
 * and then publishes `shipment.booked`. It does not plan the route. A booking error
 * fails that row only. An unexpected error is published again, and after the third
 * goes to the booking dead-letter queue.
 */
@Injectable()
export class BookingConsumer implements OnApplicationBootstrap {
  private readonly logger = new Logger(BookingConsumer.name);

  constructor(
    @InjectModel(BookingBatch.name)
    private readonly batches: Model<BookingBatch>,
    private readonly shipments: ShipmentsService,
    private readonly rabbit: RabbitMqService,
  ) {}

  /**
   * Starts consuming, then publishes again every row still `PENDING`, and every
   * `BOOKED` row whose plan is still `PENDING`.
   */
  async onApplicationBootstrap(): Promise<void> {
    const started = await this.rabbit.consumeBooking((message) =>
      this.handle(message),
    );
    if (!started) {
      this.logger.warn(
        'Booking consumer is not running: RabbitMQ is not connected.',
      );
      return;
    }
    try {
      const count = await this.republishPending();
      if (count > 0) {
        this.logger.log(`Published ${count} pending booking row(s) again.`);
      }
    } catch (error) {
      this.logger.error(
        `Pending booking rows were not published again: ${(error as Error).message}`,
      );
    }
  }

  async handle(message: ConsumeMessage): Promise<void> {
    try {
      await this.process(message);
    } catch (error) {
      try {
        await this.retryOrDeadLetter(message, error);
      } catch (publishError) {
        this.logger.error(
          `Booking row was not handed on: ${(publishError as Error).message}`,
        );
        return;
      }
    }
    this.rabbit.ackBooking(message);
  }

  private async process(message: ConsumeMessage): Promise<void> {
    const body = parseBookingMessage(message);
    const batch = await this.batches.findOne({
      id: body.batchId,
      deletedAt: null,
    });
    if (!batch) {
      throw new Error(`Booking batch ${body.batchId} was not found`);
    }
    const row = batch.rows.find((entry) => entry.rowNumber === body.rowNumber);
    if (!row) {
      throw new Error(
        `Booking batch ${body.batchId} has no row ${body.rowNumber}`,
      );
    }
    if (row.status === 'BOOKED') {
      const shipmentId = row.shipmentId;
      if (typeof shipmentId !== 'string') {
        throw new Error(
          `Booking batch ${batch.id} row ${row.rowNumber} is BOOKED without a shipment`,
        );
      }
      await this.publishShipmentBooked(batch.id, row.rowNumber, shipmentId);
      return;
    }
    let shipmentId: string;
    try {
      const shipment = await this.shipments.bookRoot(
        toCreateDto(batch.customerName, row.booking),
      );
      shipmentId = shipment.id;
      row.status = 'BOOKED';
      row.shipmentId = shipmentId;
      row.shipmentCode = shipment.code;
      row.planStatus = 'PENDING';
      row.error = undefined;
    } catch (error) {
      if (!isBookingFailure(error)) {
        throw error;
      }
      row.status = 'FAILED';
      row.error = httpMessage(error);
      refreshBatchStatus(batch);
      await batch.save();
      return;
    }
    refreshBatchStatus(batch);
    await batch.save();
    await this.publishShipmentBooked(batch.id, row.rowNumber, shipmentId);
  }

  private publishShipmentBooked(
    batchId: unknown,
    rowNumber: unknown,
    shipmentId: unknown,
  ): Promise<void> {
    if (
      typeof batchId !== 'string' ||
      typeof rowNumber !== 'number' ||
      typeof shipmentId !== 'string'
    ) {
      throw new Error(
        'shipment.booked needs batchId, rowNumber and shipmentId',
      );
    }
    return this.rabbit.publish(
      EVENTS_EXCHANGE,
      SHIPMENT_BOOKED_ROUTING_KEY,
      Buffer.from(JSON.stringify({ batchId, rowNumber, shipmentId })),
    );
  }

  private async retryOrDeadLetter(
    message: ConsumeMessage,
    error: unknown,
  ): Promise<void> {
    const failures =
      Number(message.properties.headers?.[RETRY_HEADER] ?? 0) + 1;
    const headers = { [RETRY_HEADER]: failures };
    if (failures >= MAX_BOOKING_ATTEMPTS) {
      this.logger.error(
        `Booking failed ${failures} times, moved to the dead-letter queue: ${(error as Error).message}`,
      );
      await this.rabbit.publish(
        DEAD_LETTER_EXCHANGE,
        BOOKING_FAILED_ROUTING_KEY,
        message.content,
        headers,
      );
      await this.markFailed(message, error);
      return;
    }
    this.logger.warn(
      `Booking failed (attempt ${failures}): ${(error as Error).message}`,
    );
    await this.rabbit.publish(
      EVENTS_EXCHANGE,
      BOOKING_ROUTING_KEY,
      message.content,
      headers,
    );
  }

  /** A row that exhausted its retries is `FAILED`. A `BOOKED` row is left as it is. */
  private async markFailed(
    message: ConsumeMessage,
    error: unknown,
  ): Promise<void> {
    let body: BookingMessage;
    try {
      body = parseBookingMessage(message);
    } catch {
      return;
    }
    const batch = await this.batches.findOne({
      id: body.batchId,
      deletedAt: null,
    });
    const row = batch?.rows.find((entry) => entry.rowNumber === body.rowNumber);
    if (!batch || !row || row.status === 'BOOKED') {
      return;
    }
    row.status = 'FAILED';
    row.error = error instanceof Error ? error.message : 'Booking failed';
    refreshBatchStatus(batch);
    await batch.save();
  }

  private async republishPending(): Promise<number> {
    const pending = await this.batches.find({
      deletedAt: null,
      status: 'PENDING',
    });
    let count = 0;
    for (const batch of pending) {
      for (const row of batch.rows) {
        if (row.status === 'PENDING') {
          await this.rabbit.publish(
            EVENTS_EXCHANGE,
            BOOKING_ROUTING_KEY,
            Buffer.from(
              JSON.stringify({ batchId: batch.id, rowNumber: row.rowNumber }),
            ),
          );
          count += 1;
          continue;
        }
        const shipmentId = row.shipmentId;
        if (
          row.status === 'BOOKED' &&
          row.planStatus === 'PENDING' &&
          typeof shipmentId === 'string'
        ) {
          await this.publishShipmentBooked(batch.id, row.rowNumber, shipmentId);
          count += 1;
        }
      }
    }
    return count;
  }
}

/**
 * `400`, `409`, and the pricing `503` fail the row. A `503` from anything else,
 * and every other error, is published again.
 */
function isBookingFailure(error: unknown): error is HttpException {
  if (!(error instanceof HttpException)) {
    return false;
  }
  const status = error.getStatus();
  if (status === 400 || status === 409) {
    return true;
  }
  return (
    status === 503 &&
    httpMessage(error).includes('Shipment pricing is not configured')
  );
}

function httpMessage(error: HttpException): string {
  const response = error.getResponse();
  if (typeof response === 'string') {
    return response;
  }
  if (typeof response === 'object' && response && 'message' in response) {
    const message = (response as { message: string | string[] }).message;
    return Array.isArray(message) ? message.join('; ') : message;
  }
  return error.message;
}

function parseBookingMessage(message: ConsumeMessage): BookingMessage {
  const body = JSON.parse(
    message.content.toString(),
  ) as Partial<BookingMessage>;
  if (typeof body.batchId !== 'string' || typeof body.rowNumber !== 'number') {
    throw new Error('Booking message must be { batchId, rowNumber }');
  }
  return { batchId: body.batchId, rowNumber: body.rowNumber };
}

/** The stored row plus the batch customer. Appointment strings become `Date`s for `bookRoot()`. */
function toCreateDto(
  customerName: string,
  booking: BookingRowBody,
): CreateShipmentDto {
  return {
    customerName,
    pickup: withDates(booking.pickup),
    dropoff: withDates(booking.dropoff),
    items: booking.items,
  };
}

function withDates(end: BookingRowBody['pickup']): CreateShipmentDto['pickup'] {
  return {
    location: end.location,
    appointment: {
      from: new Date(end.appointment.from),
      to: new Date(end.appointment.to),
    },
  };
}
