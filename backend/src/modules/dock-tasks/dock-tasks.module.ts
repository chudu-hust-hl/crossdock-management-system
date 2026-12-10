import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ItemsModule } from '../items/items.module';
import { LocationsModule } from '../locations/locations.module';
import { MessagingModule } from '../messaging/messaging.module';
import { MetadataModule } from '../metadata/metadata.module';
import { RoutesModule } from '../routes/routes.module';
import { ShipmentsModule } from '../shipments/shipments.module';
import { UsersModule } from '../users/users.module';
import { ItemHandledConsumer } from './item-handled.consumer';
import { DockTasksController } from './dock-tasks.controller';
import { DockTasksService } from './dock-tasks.service';
import { ItemHistoryService } from './item-history.service';
import { DockTask, DockTaskSchema } from './schemas/dock-task.schema';

/**
 * The dock actions and the consumer of `dock.item.handled`. It owns `dock_tasks` and
 * registers no other model: items, routes and shipments are read and written through
 * their own services (docs/architecture.md §3).
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: DockTask.name, schema: DockTaskSchema },
    ]),
    ItemsModule,
    LocationsModule,
    MessagingModule,
    MetadataModule,
    RoutesModule,
    ShipmentsModule,
    // For AuthGuard on every dock endpoint.
    UsersModule,
  ],
  controllers: [DockTasksController],
  providers: [DockTasksService, ItemHandledConsumer, ItemHistoryService],
})
export class DockTasksModule {}
