import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { actionFieldsOf, parseItemAction } from '../messaging/dock-events';
import { ITEM_QUEUE, ROUTING_KEYS } from '../messaging/messaging.constants';
import { RabbitMqService } from '../messaging/rabbitmq.service';
import { ItemsService } from './items.service';

/**
 * Consumer of `crossdock.items` (`dock.item.handled`). It lets `ItemsService` write the
 * Item, then publishes `item.status.changed` for the routes. The retry and the
 * dead-letter queue are in `RabbitMqService.consume`.
 */
@Injectable()
export class ItemsConsumer implements OnApplicationBootstrap {
  private readonly logger = new Logger(ItemsConsumer.name);

  constructor(
    private readonly rabbit: RabbitMqService,
    private readonly items: ItemsService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const started = await this.rabbit.consume(ITEM_QUEUE, (content) =>
      this.handle(content),
    );
    if (!started) {
      this.logger.warn(
        'Items consumer is not running: RabbitMQ is not connected.',
      );
    }
  }

  async handle(content: Buffer): Promise<void> {
    const event = parseItemAction(content);
    await this.items.applyHandled(event);
    await this.rabbit.publishEvent(
      ROUTING_KEYS.itemStatusChanged,
      actionFieldsOf(event),
    );
  }
}
