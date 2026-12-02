import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { parseTaskCompleted } from '../messaging/dock-events';
import { DOCK_TASK_QUEUE } from '../messaging/messaging.constants';
import { RabbitMqService } from '../messaging/rabbitmq.service';
import { DockTasksService } from './dock-tasks.service';

/**
 * Consumer of `crossdock.dock-tasks` (`dock.task.completed`): the one handler of every
 * completed dock task. At startup, after it has started, it also publishes again the
 * completed tasks that no handler has committed.
 */
@Injectable()
export class DockTaskConsumer implements OnApplicationBootstrap {
  private readonly logger = new Logger(DockTaskConsumer.name);

  constructor(
    private readonly rabbit: RabbitMqService,
    private readonly dockTasks: DockTasksService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const started = await this.rabbit.consume(DOCK_TASK_QUEUE, (content) =>
      this.handle(content),
    );
    if (!started) {
      this.logger.warn(
        'Dock task consumer is not running: RabbitMQ is not connected.',
      );
      return;
    }
    try {
      const count = await this.dockTasks.republishUncommitted();
      if (count > 0) {
        this.logger.log(`Published ${count} uncommitted task event(s) again.`);
      }
    } catch (error) {
      this.logger.error(
        `Uncommitted task events were not published again: ${(error as Error).message}`,
      );
    }
  }

  async handle(content: Buffer): Promise<void> {
    await this.dockTasks.handleCompleted(parseTaskCompleted(content).taskId);
  }
}
