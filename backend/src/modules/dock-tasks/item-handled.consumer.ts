import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ItemsService } from '../items/items.service';
import { parseItemAction } from '../messaging/dock-events';
import { ITEM_HANDLED_QUEUE } from '../messaging/messaging.constants';
import { RabbitMqService } from '../messaging/rabbitmq.service';
import { RoutesService } from '../routes/routes.service';
import { ShipmentStatusService } from '../shipments/shipment-status.service';

/**
 * The one consumer of `crossdock.item-handled` (`dock.item.handled`). It lets each module
 * write its own collection from the same message, in this order: the item, then the
 * route (the leg's status needs the route marks), then the legs and roots. Every step
 * sets values or moves a status forward only, so a message that fails halfway is
 * retried from the start (`RabbitMqService.consume`) and writes the same result.
 */
@Injectable()
export class ItemHandledConsumer implements OnApplicationBootstrap {
  private readonly logger = new Logger(ItemHandledConsumer.name);

  constructor(
    private readonly rabbit: RabbitMqService,
    private readonly items: ItemsService,
    private readonly routes: RoutesService,
    private readonly shipmentStatus: ShipmentStatusService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const started = await this.rabbit.consume(ITEM_HANDLED_QUEUE, (content) =>
      this.handle(content),
    );
    if (!started) {
      this.logger.warn(
        'Item-handled consumer is not running: RabbitMQ is not connected.',
      );
    }
  }

  async handle(content: Buffer): Promise<void> {
    const event = parseItemAction(content);
    await this.items.applyHandled(event);
    await this.routes.applyHandled(event);
    await this.shipmentStatus.apply(event);
  }
}
