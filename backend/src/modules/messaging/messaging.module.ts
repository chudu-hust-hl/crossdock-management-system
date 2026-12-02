import { Module } from '@nestjs/common';
import { RabbitMqService } from './rabbitmq.service';

/**
 * The RabbitMQ connection, topology and publish/consume helpers (docs/scanning-flows.md §8).
 * It owns no collection. Every module that publishes or consumes imports it.
 */
@Module({
  providers: [RabbitMqService],
  exports: [RabbitMqService],
})
export class MessagingModule {}
