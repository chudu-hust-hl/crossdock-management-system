import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Channel,
  ChannelModel,
  ConfirmChannel,
  connect,
  ConsumeMessage,
} from 'amqplib';
import { generateUlid } from '../../common/utils/ulid.util';
import { AppConfig } from '../../config/configuration';
import {
  BOOKING_DEAD_LETTER_QUEUE,
  BOOKING_FAILED_ROUTING_KEY,
  BOOKING_QUEUE,
  BOOKING_ROUTING_KEY,
  DEAD_LETTER_EXCHANGE,
  DOCK_CHAIN_QUEUES,
  EVENTS_EXCHANGE,
  MAX_CHAIN_ATTEMPTS,
  PLANNING_DEAD_LETTER_QUEUE,
  PLANNING_FAILED_ROUTING_KEY,
  PLANNING_QUEUE,
  RETRY_HEADER,
  SHIPMENT_BOOKED_ROUTING_KEY,
} from './messaging.constants';

/** A queue of the dock chain (`crossdock.dock-tasks`, `crossdock.items`, ...). */
export type DockChainQueue = keyof typeof DOCK_CHAIN_QUEUES;

/**
 * The only class that uses amqplib. When RABBITMQ_URL is set it connects once at
 * startup and declares the topology of docs/scanning-flows.md §8. Without the URL,
 * or when the broker cannot be reached, the API still runs and `publish()` answers 503.
 *
 * `consume()` is the one place that retries a failed dock-chain message and moves it to
 * the queue's dead-letter queue after the third failure. The booking and planning
 * consumers keep their own handling.
 */
@Injectable()
export class RabbitMqService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RabbitMqService.name);
  private readonly url: string | null;
  private connection: ChannelModel | null = null;
  /** Publishes and waits for the broker to confirm each message. */
  private publishChannel: ConfirmChannel | null = null;
  /** Consumes `crossdock.booking` with its own prefetch of 1. */
  private bookingChannel: Channel | null = null;
  /** Consumes `crossdock.planning` with its own prefetch of 1. */
  private planningChannel: Channel | null = null;

  constructor(configService: ConfigService<AppConfig, true>) {
    this.url = configService.get('rabbitmqUrl', { infer: true });
  }

  async onModuleInit(): Promise<void> {
    if (!this.url) {
      this.logger.warn(
        'RABBITMQ_URL is not set: the actions answer 503, and no consumer runs.',
      );
      return;
    }
    try {
      this.connection = await connect(this.url);
      this.connection.on('error', (error: Error) =>
        this.logger.error(`RabbitMQ connection error: ${error.message}`),
      );
      this.connection.on('close', () => {
        this.logger.error('RabbitMQ connection closed.');
        this.forgetConnection();
      });
      this.publishChannel = await this.connection.createConfirmChannel();
      this.bookingChannel = await this.connection.createChannel();
      this.planningChannel = await this.connection.createChannel();
      await this.declareTopology(this.publishChannel);
      await this.bookingChannel.prefetch(1);
      await this.planningChannel.prefetch(1);
      this.logger.log('Connected to RabbitMQ (RABBITMQ_URL).');
    } catch (error) {
      this.logger.error(
        `Cannot connect to RabbitMQ at RABBITMQ_URL: ${(error as Error).message}`,
      );
      await this.close();
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.close();
  }

  isConnected(): boolean {
    return this.publishChannel !== null;
  }

  /** Throws the 503 of a dock action when nothing can be published. */
  assertConnected(): void {
    if (this.isConnected()) {
      return;
    }
    throw new ServiceUnavailableException(
      this.url
        ? 'RabbitMQ is not reachable at RABBITMQ_URL; dock events cannot be published. Start the broker and restart the API.'
        : 'RABBITMQ_URL is not set; dock events cannot be published.',
    );
  }

  /** Publishes a persistent JSON message and waits until the broker has stored it. */
  async publish(
    exchange: string,
    routingKey: string,
    content: Buffer,
    headers: Record<string, unknown> = {},
  ): Promise<void> {
    this.assertConnected();
    this.publishChannel!.publish(exchange, routingKey, content, {
      persistent: true,
      contentType: 'application/json',
      headers,
    });
    await this.publishChannel!.waitForConfirms();
  }

  /**
   * Publishes one dock-chain event to `crossdock.events`. `eventId` (a new ULID, for
   * the log line only) and `occurredAt` are added to the fields.
   */
  async publishEvent(
    routingKey: string,
    fields: Record<string, unknown>,
  ): Promise<void> {
    const event = {
      eventId: generateUlid(),
      occurredAt: new Date().toISOString(),
      ...fields,
    };
    await this.publish(
      EVENTS_EXCHANGE,
      routingKey,
      Buffer.from(JSON.stringify(event)),
    );
  }

  /**
   * Starts the consumer of a dock-chain queue (prefetch 1, its own channel). The message
   * is acked after `handle` succeeded, or after it was handed on: published again with
   * `x-retry` increased by 1, or, after the third failure, to the dead-letter exchange.
   * Returns false when not connected.
   */
  async consume(
    queue: DockChainQueue,
    handle: (content: Buffer) => Promise<void>,
  ): Promise<boolean> {
    if (!this.connection) {
      return false;
    }
    const channel = await this.connection.createChannel();
    await channel.prefetch(1);
    await channel.consume(queue, (message) => {
      if (message) {
        void this.handleChainMessage(channel, queue, message, handle);
      }
    });
    return true;
  }

  private async handleChainMessage(
    channel: Channel,
    queue: DockChainQueue,
    message: ConsumeMessage,
    handle: (content: Buffer) => Promise<void>,
  ): Promise<void> {
    try {
      await handle(message.content);
    } catch (error) {
      try {
        await this.retryOrDeadLetter(queue, message, error as Error);
      } catch (publishError) {
        // Not acked: the broker delivers it again once the channel is back.
        this.logger.error(
          `Could not hand on a failed ${queue} message: ${(publishError as Error).message}`,
        );
        return;
      }
    }
    try {
      channel.ack(message);
    } catch (ackError) {
      this.logger.error(
        `Could not ack a ${queue} message: ${(ackError as Error).message}`,
      );
    }
  }

  private async retryOrDeadLetter(
    queue: DockChainQueue,
    message: ConsumeMessage,
    error: Error,
  ): Promise<void> {
    const { routingKey, failedRoutingKey } = DOCK_CHAIN_QUEUES[queue];
    const failures =
      Number(message.properties.headers?.[RETRY_HEADER] ?? 0) + 1;
    const headers = { [RETRY_HEADER]: failures };
    if (failures >= MAX_CHAIN_ATTEMPTS) {
      this.logger.error(
        `${queue} failed ${failures} times, moved to its dead-letter queue: ${error.message}`,
      );
      await this.publish(
        DEAD_LETTER_EXCHANGE,
        failedRoutingKey,
        message.content,
        headers,
      );
      return;
    }
    this.logger.warn(`${queue} failed (attempt ${failures}): ${error.message}`);
    await this.publish(EVENTS_EXCHANGE, routingKey, message.content, headers);
  }

  /** Starts the consumer of `crossdock.booking`. Returns false when not connected. */
  async consumeBooking(
    onMessage: (message: ConsumeMessage) => Promise<void>,
  ): Promise<boolean> {
    if (!this.bookingChannel) {
      return false;
    }
    await this.bookingChannel.consume(BOOKING_QUEUE, (message) => {
      if (message) {
        void onMessage(message);
      }
    });
    return true;
  }

  /** Acknowledges a message taken from `crossdock.booking`. */
  ackBooking(message: ConsumeMessage): void {
    this.bookingChannel?.ack(message);
  }

  /** Starts the consumer of `crossdock.planning`. Returns false when not connected. */
  async consumePlanning(
    onMessage: (message: ConsumeMessage) => Promise<void>,
  ): Promise<boolean> {
    if (!this.planningChannel) {
      return false;
    }
    await this.planningChannel.consume(PLANNING_QUEUE, (message) => {
      if (message) {
        void onMessage(message);
      }
    });
    return true;
  }

  /** Acknowledges a message taken from `crossdock.planning`. */
  ackPlanning(message: ConsumeMessage): void {
    this.planningChannel?.ack(message);
  }

  /** The exchanges, queues and bindings of docs/scanning-flows.md §8, all durable. */
  private async declareTopology(channel: Channel): Promise<void> {
    await channel.assertExchange(EVENTS_EXCHANGE, 'topic', { durable: true });
    await channel.assertExchange(DEAD_LETTER_EXCHANGE, 'direct', {
      durable: true,
    });
    for (const [queue, { routingKey, failedRoutingKey }] of Object.entries(
      DOCK_CHAIN_QUEUES,
    )) {
      await channel.assertQueue(queue, {
        durable: true,
        deadLetterExchange: DEAD_LETTER_EXCHANGE,
        deadLetterRoutingKey: failedRoutingKey,
      });
      await channel.bindQueue(queue, EVENTS_EXCHANGE, routingKey);
      await channel.assertQueue(`${queue}.dlq`, { durable: true });
      await channel.bindQueue(
        `${queue}.dlq`,
        DEAD_LETTER_EXCHANGE,
        failedRoutingKey,
      );
    }
    await channel.assertQueue(BOOKING_QUEUE, {
      durable: true,
      deadLetterExchange: DEAD_LETTER_EXCHANGE,
      deadLetterRoutingKey: BOOKING_FAILED_ROUTING_KEY,
    });
    await channel.bindQueue(
      BOOKING_QUEUE,
      EVENTS_EXCHANGE,
      BOOKING_ROUTING_KEY,
    );
    await channel.assertQueue(BOOKING_DEAD_LETTER_QUEUE, { durable: true });
    await channel.bindQueue(
      BOOKING_DEAD_LETTER_QUEUE,
      DEAD_LETTER_EXCHANGE,
      BOOKING_FAILED_ROUTING_KEY,
    );
    await channel.assertQueue(PLANNING_QUEUE, {
      durable: true,
      deadLetterExchange: DEAD_LETTER_EXCHANGE,
      deadLetterRoutingKey: PLANNING_FAILED_ROUTING_KEY,
    });
    await channel.bindQueue(
      PLANNING_QUEUE,
      EVENTS_EXCHANGE,
      SHIPMENT_BOOKED_ROUTING_KEY,
    );
    await channel.assertQueue(PLANNING_DEAD_LETTER_QUEUE, { durable: true });
    await channel.bindQueue(
      PLANNING_DEAD_LETTER_QUEUE,
      DEAD_LETTER_EXCHANGE,
      PLANNING_FAILED_ROUTING_KEY,
    );
  }

  private async close(): Promise<void> {
    const connection = this.connection;
    this.forgetConnection();
    if (connection) {
      await connection.close().catch(() => undefined);
    }
  }

  private forgetConnection(): void {
    this.connection = null;
    this.publishChannel = null;
    this.bookingChannel = null;
    this.planningChannel = null;
  }
}
