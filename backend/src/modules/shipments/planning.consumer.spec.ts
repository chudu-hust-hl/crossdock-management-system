import { ConsumeMessage } from 'amqplib';
import { Model } from 'mongoose';
import { RabbitMqService } from '../dock-tasks/rabbitmq.service';
import { PlanningConsumer } from './planning.consumer';
import { BookingBatch } from './schemas/booking-batch.schema';
import { ShipmentsService } from './shipments.service';

const BODY = Buffer.from(
  JSON.stringify({
    batchId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
    rowNumber: 4,
    shipmentId: '01M5HJ2FXJ9RYWMT6YT7YX9KH7',
  }),
);

function message(retries?: number): ConsumeMessage {
  return {
    content: BODY,
    properties: {
      headers: retries === undefined ? {} : { 'x-retry': retries },
    },
  } as unknown as ConsumeMessage;
}

function storedBatch() {
  return {
    id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
    status: 'PENDING' as 'PENDING' | 'FINISHED',
    rows: [
      {
        rowNumber: 4,
        status: 'BOOKED' as const,
        shipmentId: '01M5HJ2FXJ9RYWMT6YT7YX9KH7',
        planStatus: 'PENDING' as 'PENDING' | 'PLANNED' | 'FAILED',
        planError: undefined as string | undefined,
      },
    ],
    save: jest.fn().mockResolvedValue(undefined),
  };
}

describe('PlanningConsumer', () => {
  const batches = { findOne: jest.fn() };
  const shipments = { plan: jest.fn() };
  const rabbit = { publish: jest.fn(), ackPlanning: jest.fn() };
  const consumer = new PlanningConsumer(
    batches as unknown as Model<BookingBatch>,
    shipments as unknown as ShipmentsService,
    rabbit as unknown as RabbitMqService,
  );

  beforeEach(() => jest.resetAllMocks());

  it('plans the shipment immediately and marks the row PLANNED', async () => {
    const batch = storedBatch();
    batches.findOne.mockResolvedValue(batch);
    shipments.plan.mockResolvedValue({
      shipment: { id: '01M5HJ2FXJ9RYWMT6YT7YX9KH7' },
    });

    await consumer.handle(message());

    expect(shipments.plan).toHaveBeenCalledTimes(1);
    expect(shipments.plan).toHaveBeenCalledWith('01M5HJ2FXJ9RYWMT6YT7YX9KH7');
    expect(batch.rows[0].planStatus).toBe('PLANNED');
    expect(batch.rows[0].planError).toBeUndefined();
    expect(batch.rows[0].status).toBe('BOOKED');
    expect(batch.status).toBe('FINISHED');
    expect(rabbit.publish).not.toHaveBeenCalled();
    expect(rabbit.ackPlanning).toHaveBeenCalledTimes(1);
  });

  it('counts a routing miss as PLANNED and creates no further work', async () => {
    const batch = storedBatch();
    batches.findOne.mockResolvedValue(batch);
    shipments.plan.mockResolvedValue({
      shipment: { id: '01M5HJ2FXJ9RYWMT6YT7YX9KH7' },
      routingStoppedReason: 'pickup province has no ACTIVE cross-dock',
    });

    await expect(consumer.handle(message())).resolves.toBeUndefined();

    expect(batch.rows[0].planStatus).toBe('PLANNED');
    expect(batch.rows[0].status).toBe('BOOKED');
    expect(batch.status).toBe('FINISHED');
    expect(rabbit.publish).not.toHaveBeenCalled();
  });

  it('publishes shipment.booked again, and fails the plan after the third try', async () => {
    const batch = storedBatch();
    batches.findOne.mockResolvedValue(batch);
    shipments.plan.mockRejectedValue(new Error('routes are down'));
    rabbit.publish.mockResolvedValue(undefined);

    await consumer.handle(message());
    expect(rabbit.publish).toHaveBeenCalledWith(
      'crossdock.events',
      'shipment.booked',
      BODY,
      { 'x-retry': 1 },
    );
    expect(batch.rows[0].planStatus).toBe('PENDING');
    expect(batch.rows[0].status).toBe('BOOKED');
    expect(rabbit.ackPlanning).toHaveBeenCalledTimes(1);

    await consumer.handle(message(2));
    expect(rabbit.publish).toHaveBeenLastCalledWith(
      'crossdock.dlx',
      'crossdock.planning.failed',
      BODY,
      { 'x-retry': 3 },
    );
    expect(batch.rows[0].status).toBe('BOOKED');
    expect(batch.rows[0].planStatus).toBe('FAILED');
    expect(batch.rows[0].planError).toBe('routes are down');
    expect(batch.status).toBe('FINISHED');
  });
});
