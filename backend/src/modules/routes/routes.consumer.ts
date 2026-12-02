import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { actionFieldsOf, parseItemAction } from '../messaging/dock-events';
import { ROUTE_QUEUE, ROUTING_KEYS } from '../messaging/messaging.constants';
import { RabbitMqService } from '../messaging/rabbitmq.service';
import { RoutesService } from './routes.service';

/**
 * Consumer of `crossdock.routes` (`item.status.changed`). It lets `RoutesService`
 * update the route, then publishes `route.status.changed` for the shipments.
 */
@Injectable()
export class RoutesConsumer implements OnApplicationBootstrap {
  private readonly logger = new Logger(RoutesConsumer.name);

  constructor(
    private readonly rabbit: RabbitMqService,
    private readonly routes: RoutesService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const started = await this.rabbit.consume(ROUTE_QUEUE, (content) =>
      this.handle(content),
    );
    if (!started) {
      this.logger.warn(
        'Routes consumer is not running: RabbitMQ is not connected.',
      );
    }
  }

  async handle(content: Buffer): Promise<void> {
    const event = parseItemAction(content);
    await this.routes.applyHandled(event);
    await this.rabbit.publishEvent(
      ROUTING_KEYS.routeStatusChanged,
      actionFieldsOf(event),
    );
  }
}
