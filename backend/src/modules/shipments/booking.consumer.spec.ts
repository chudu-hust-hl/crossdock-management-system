import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { ConsumeMessage } from 'amqplib';
import { Model } from 'mongoose';
import { RabbitMqService } from '../dock-tasks/rabbitmq.service';
import { BookingRowBody } from './booking-workbook';
import { BookingConsumer } from './booking.consumer';
import { BookingBatch } from './schemas/booking-batch.schema';
import { ShipmentsService } from './shipments.service';

const BODY = Buffer.from(
  JSON.stringify({ batchId: '01ARZ3NDEKTSV4RRFFQ69G5FAV', rowNumber: 4 }),
);

function message(retries?: number): ConsumeMessage {
  return {
    content: BODY,
    properties: {
      headers: retries === undefined ? {} : { 'x-retry': retries },
    },
  } as unknown as ConsumeMessage;
}

function booking(): BookingRowBody {
  return {
    pickup: {
      location: {
        name: 'Store A',
        contactName: 'An',
        address: {
          addressLine1: '1 Hang Bai',
          province: 'Ha Noi',
          postalCode: '10000',
        },
      },
      appointment: {
        from: '2026-10-27T08:00:00+07:00',
        to: '2026-10-27T12:00:00+07:00',
      },
    },
    dropoff: {
      location: {
        name: 'Store B',
        contactName: 'Binh',
        address: {
          addressLine1: '2 Le Loi',
          province: 'Hai Phong',
          postalCode: '18000',
        },
      },
      appointment: {
        from: '2026-10-28T08:00:00+07:00',
        to: '2026-10-28T12:00:00+07:00',
      },
    },
    items: [
      { itemUnit: 'BOX' as never, weight: 2.5, weightUnit: 'KG' as never },
    ],
  };
}

function storedBatch(status: 'PENDING' | 'BOOKED' = 'PENDING') {
  return {
    id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
    customerName: 'Acme',
    status: 'PENDING' as 'PENDING' | 'FINISHED',
    rows: [
      {
        rowNumber: 4,
        status,
        booking: booking(),
        shipmentId: undefined as string | undefined,
        shipmentCode: undefined as string | undefined,
        planStatus: undefined as 'PENDING' | 'PLANNED' | 'FAILED' | undefined,
        error: undefined as string | undefined,
      },
    ],
    save: jest.fn().mockResolvedValue(undefined),
  };
}

describe('BookingConsumer', () => {
  const batches = { findOne: jest.fn(), find: jest.fn() };
  const shipments = { bookRoot: jest.fn(), plan: jest.fn() };
  const rabbit = {
    publish: jest.fn(),
    ackBooking: jest.fn(),
    consumeBooking: jest.fn(),
  };
  const consumer = new BookingConsumer(
    batches as unknown as Model<BookingBatch>,
    shipments as unknown as ShipmentsService,
    rabbit as unknown as RabbitMqService,
  );

  beforeEach(() => jest.resetAllMocks());

  it('books the root, publishes shipment.booked, and does not plan', async () => {
    const batch = storedBatch();
    batches.findOne.mockResolvedValue(batch);
    shipments.bookRoot.mockResolvedValue({
      id: '01M5HJ2FXJ9RYWMT6YT7YX9KH7',
      code: 'S-0001-1126',
    });
    rabbit.publish.mockResolvedValue(undefined);

    await expect(consumer.handle(message())).resolves.toBeUndefined();

    expect(shipments.bookRoot).toHaveBeenCalledWith(
      expect.objectContaining({
        customerName: 'Acme',
        items: [expect.objectContaining({ itemUnit: 'BOX' })],
      }),
    );
    expect(shipments.bookRoot.mock.calls[0][0].items[0]).not.toHaveProperty(
      'barcode',
    );
    expect(shipments.plan).not.toHaveBeenCalled();
    const dto = shipments.bookRoot.mock.calls[0][0] as {
      pickup: { appointment: { from: Date; to: Date } };
    };
    expect(dto.pickup.appointment.from).toEqual(
      new Date('2026-10-27T08:00:00+07:00'),
    );
    expect(batch.rows[0]).toMatchObject({
      status: 'BOOKED',
      shipmentId: '01M5HJ2FXJ9RYWMT6YT7YX9KH7',
      shipmentCode: 'S-0001-1126',
      planStatus: 'PENDING',
    });
    expect(batch.status).toBe('PENDING');
    expect(batch.save).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse((rabbit.publish.mock.calls[0][2] as Buffer).toString()),
    ).toEqual({
      batchId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
      rowNumber: 4,
      shipmentId: '01M5HJ2FXJ9RYWMT6YT7YX9KH7',
    });
    expect(rabbit.publish).toHaveBeenCalledWith(
      'crossdock.events',
      'shipment.booked',
      expect.any(Buffer),
    );
    expect(rabbit.ackBooking).toHaveBeenCalledTimes(1);
  });

  it('marks the row FAILED on a 409 and does not throw', async () => {
    const batch = storedBatch();
    batches.findOne.mockResolvedValue(batch);
    shipments.bookRoot.mockRejectedValue(
      new ConflictException('A unique value was taken by another request'),
    );

    await expect(consumer.handle(message())).resolves.toBeUndefined();

    expect(batch.rows[0].status).toBe('FAILED');
    expect(batch.rows[0].error).toBe(
      'A unique value was taken by another request',
    );
    expect(shipments.plan).not.toHaveBeenCalled();
    expect(batch.status).toBe('FINISHED');
    expect(rabbit.publish).not.toHaveBeenCalled();
    expect(rabbit.ackBooking).toHaveBeenCalledTimes(1);
  });

  it('marks the row FAILED on a pricing 503 and publishes any other 503 again', async () => {
    const priced = storedBatch();
    batches.findOne.mockResolvedValue(priced);
    shipments.bookRoot.mockRejectedValue(
      new ServiceUnavailableException(
        'Shipment pricing is not configured: set PRICING_BASE_FEE, PRICING_FEE_PER_ITEM and PRICING_FEE_PER_KG',
      ),
    );
    await expect(consumer.handle(message())).resolves.toBeUndefined();
    expect(priced.rows[0].status).toBe('FAILED');
    expect(rabbit.publish).not.toHaveBeenCalled();

    const other = storedBatch();
    batches.findOne.mockResolvedValue(other);
    shipments.bookRoot.mockRejectedValue(
      new ServiceUnavailableException('Something else'),
    );
    rabbit.publish.mockResolvedValue(undefined);
    await expect(consumer.handle(message())).resolves.toBeUndefined();
    expect(other.rows[0].status).toBe('PENDING');
    expect(rabbit.publish).toHaveBeenCalledWith(
      'crossdock.events',
      'booking.requested',
      BODY,
      { 'x-retry': 1 },
    );
  });

  it('publishes shipment.booked again for a BOOKED row and does not book twice', async () => {
    const batch = storedBatch('BOOKED');
    batch.rows[0].shipmentId = '01M5HJ2FXJ9RYWMT6YT7YX9KH7';
    batch.rows[0].planStatus = 'PENDING';
    batches.findOne.mockResolvedValue(batch);
    rabbit.publish.mockResolvedValue(undefined);

    await consumer.handle(message());

    expect(shipments.bookRoot).not.toHaveBeenCalled();
    expect(shipments.plan).not.toHaveBeenCalled();
    expect(batch.save).not.toHaveBeenCalled();
    expect(
      JSON.parse((rabbit.publish.mock.calls[0][2] as Buffer).toString()),
    ).toEqual({
      batchId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
      rowNumber: 4,
      shipmentId: '01M5HJ2FXJ9RYWMT6YT7YX9KH7',
    });
    expect(rabbit.ackBooking).toHaveBeenCalledTimes(1);
  });

  it('publishes an unexpected failure again, and fails the row after the third', async () => {
    const batch = storedBatch();
    batches.findOne.mockResolvedValue(batch);
    shipments.bookRoot.mockRejectedValue(new Error('MongoDB is down'));
    rabbit.publish.mockResolvedValue(undefined);

    await consumer.handle(message());
    expect(rabbit.publish).toHaveBeenCalledWith(
      'crossdock.events',
      'booking.requested',
      BODY,
      { 'x-retry': 1 },
    );
    expect(batch.rows[0].status).toBe('PENDING');
    expect(rabbit.ackBooking).toHaveBeenCalledTimes(1);

    await consumer.handle(message(2));
    expect(rabbit.publish).toHaveBeenLastCalledWith(
      'crossdock.dlx',
      'crossdock.booking.failed',
      BODY,
      { 'x-retry': 3 },
    );
    expect(batch.rows[0].status).toBe('FAILED');
    expect(batch.rows[0].error).toBe('MongoDB is down');
    expect(batch.status).toBe('FINISHED');
  });

  it('republishes a PENDING row and a BOOKED row whose plan is still PENDING', async () => {
    const waiting = storedBatch();
    const booked = storedBatch('BOOKED');
    booked.id = '01BOOKEDBATCH00000000000000';
    booked.rows[0].rowNumber = 5;
    booked.rows[0].shipmentId = '01M5HJ2FXJ9RYWMT6YT7YX9KH7';
    booked.rows[0].planStatus = 'PENDING';
    batches.find.mockResolvedValue([waiting, booked]);
    rabbit.consumeBooking.mockResolvedValue(true);
    rabbit.publish.mockResolvedValue(undefined);

    await consumer.onApplicationBootstrap();

    const published = rabbit.publish.mock.calls.map((call) => ({
      routingKey: call[1] as string,
      body: JSON.parse((call[2] as Buffer).toString()) as unknown,
    }));
    expect(published).toEqual([
      {
        routingKey: 'booking.requested',
        body: { batchId: '01ARZ3NDEKTSV4RRFFQ69G5FAV', rowNumber: 4 },
      },
      {
        routingKey: 'shipment.booked',
        body: {
          batchId: '01BOOKEDBATCH00000000000000',
          rowNumber: 5,
          shipmentId: '01M5HJ2FXJ9RYWMT6YT7YX9KH7',
        },
      },
    ]);
  });
});
