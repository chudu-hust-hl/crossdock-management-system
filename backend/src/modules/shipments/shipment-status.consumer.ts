import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { parseItemAction } from '../messaging/dock-events';
import { SHIPMENT_STATUS_QUEUE } from '../messaging/messaging.constants';
import { RabbitMqService } from '../messaging/rabbitmq.service';
import { ShipmentStatusService } from './shipment-status.service';

/**
 * Consumer of `crossdock.shipment-status` (`route.status.changed`), the end of the dock
 * chain. It publishes nothing.
 */
@Injectable()
export class ShipmentStatusConsumer implements OnApplicationBootstrap {
  private readonly logger = new Logger(ShipmentStatusConsumer.name);

  constructor(
    private readonly rabbit: RabbitMqService,
    private readonly status: ShipmentStatusService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const started = await this.rabbit.consume(
      SHIPMENT_STATUS_QUEUE,
      (content) => this.handle(content),
    );
    if (!started) {
      this.logger.warn(
        'Shipment status consumer is not running: RabbitMQ is not connected.',
      );
    }
  }

  async handle(content: Buffer): Promise<void> {
    await this.status.apply(parseItemAction(content));
  }
}
