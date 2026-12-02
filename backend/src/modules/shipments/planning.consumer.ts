import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ConsumeMessage } from 'amqplib';
import { Model } from 'mongoose';
import {
  DEAD_LETTER_EXCHANGE,
  EVENTS_EXCHANGE,
  MAX_PLANNING_ATTEMPTS,
  PLANNING_FAILED_ROUTING_KEY,
  RETRY_HEADER,
  SHIPMENT_BOOKED_ROUTING_KEY,
} from '../dock-tasks/dock-events.constants';
import { RabbitMqService } from '../dock-tasks/rabbitmq.service';
import { refreshBatchStatus } from './booking-batch.status';
import { BookingBatch } from './schemas/booking-batch.schema';
import { ShipmentsService } from './shipments.service';

interface PlanningMessage {
  batchId: string;
  rowNumber: number;
  shipmentId: string;
}

/**
 * The one consumer of `crossdock.planning`. It calls `ShipmentsService.plan()`
 * as soon as `shipment.booked` arrives. It does not create a shipment.
 * A routing miss still counts as planned. Any other error is published again,
 * and after the third the row's plan fails while the shipment stays booked.
 */
@Injectable()
export class PlanningConsumer implements OnApplicationBootstrap {
  private readonly logger = new Logger(PlanningConsumer.name);

  constructor(
    @InjectModel(BookingBatch.name)
    private readonly batches: Model<BookingBatch>,
    private readonly shipments: ShipmentsService,
    private readonly rabbit: RabbitMqService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const started = await this.rabbit.consumePlanning((message) =>
      this.handle(message),
    );
    if (!started) {
      this.logger.warn(
        'Planning consumer is not running: RabbitMQ is not connected.',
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
          `Planning was not handed on: ${(publishError as Error).message}`,
        );
        return;
      }
    }
    this.rabbit.ackPlanning(message);
  }

  private async process(message: ConsumeMessage): Promise<void> {
    const body = parsePlanningMessage(message);
    const batch = await this.batches.findOne({
      id: body.batchId,
      deletedAt: null,
    });
    const row = batch?.rows.find((entry) => entry.rowNumber === body.rowNumber);
    if (!batch || !row) {
      throw new Error(
        `Booking batch ${body.batchId} has no row ${body.rowNumber}`,
      );
    }
    await this.shipments.plan(body.shipmentId);
    row.planStatus = 'PLANNED';
    row.planError = undefined;
    refreshBatchStatus(batch);
    await batch.save();
  }

  private async retryOrDeadLetter(
    message: ConsumeMessage,
    error: unknown,
  ): Promise<void> {
    const failures =
      Number(message.properties.headers?.[RETRY_HEADER] ?? 0) + 1;
    const headers = { [RETRY_HEADER]: failures };
    if (failures >= MAX_PLANNING_ATTEMPTS) {
      this.logger.error(
        `Planning failed ${failures} times, moved to the dead-letter queue: ${(error as Error).message}`,
      );
      await this.rabbit.publish(
        DEAD_LETTER_EXCHANGE,
        PLANNING_FAILED_ROUTING_KEY,
        message.content,
        headers,
      );
      await this.markPlanFailed(message, error);
      return;
    }
    this.logger.warn(
      `Planning failed (attempt ${failures}): ${(error as Error).message}`,
    );
    await this.rabbit.publish(
      EVENTS_EXCHANGE,
      SHIPMENT_BOOKED_ROUTING_KEY,
      message.content,
      headers,
    );
  }

  /** The shipment stays booked. Only the plan is marked failed. */
  private async markPlanFailed(
    message: ConsumeMessage,
    error: unknown,
  ): Promise<void> {
    let body: PlanningMessage;
    try {
      body = parsePlanningMessage(message);
    } catch {
      return;
    }
    const batch = await this.batches.findOne({
      id: body.batchId,
      deletedAt: null,
    });
    const row = batch?.rows.find((entry) => entry.rowNumber === body.rowNumber);
    if (!batch || !row || row.status !== 'BOOKED') {
      return;
    }
    row.planStatus = 'FAILED';
    row.planError = error instanceof Error ? error.message : 'Planning failed';
    refreshBatchStatus(batch);
    await batch.save();
  }
}

function parsePlanningMessage(message: ConsumeMessage): PlanningMessage {
  const body = JSON.parse(
    message.content.toString(),
  ) as Partial<PlanningMessage>;
  if (
    typeof body.batchId !== 'string' ||
    typeof body.rowNumber !== 'number' ||
    typeof body.shipmentId !== 'string'
  ) {
    throw new Error(
      'Planning message must be { batchId, rowNumber, shipmentId }',
    );
  }
  return {
    batchId: body.batchId,
    rowNumber: body.rowNumber,
    shipmentId: body.shipmentId,
  };
}
