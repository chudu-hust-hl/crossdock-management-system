import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { DockTasksModule } from '../dock-tasks/dock-tasks.module';
import { ItemsModule } from '../items/items.module';
import { LocationsModule } from '../locations/locations.module';
import { MetadataModule } from '../metadata/metadata.module';
import { RoutesModule } from '../routes/routes.module';
import { RoutingModule } from '../routing/routing.module';
import { UsersModule } from '../users/users.module';
import { BookingConsumer } from './booking.consumer';
import { BookingImportService } from './booking-import.service';
import { PlanningConsumer } from './planning.consumer';
import {
  BookingBatch,
  BookingBatchSchema,
} from './schemas/booking-batch.schema';
import { Shipment, ShipmentSchema } from './schemas/shipment.schema';
import { ShipmentCostService } from './shipment-cost.service';
import { ShipmentEditsService } from './shipment-edits.service';
import { ShipmentsController } from './shipments.controller';
import { ShipmentsService } from './shipments.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Shipment.name, schema: ShipmentSchema },
      { name: BookingBatch.name, schema: BookingBatchSchema },
    ]),
    DockTasksModule,
    LocationsModule,
    ItemsModule,
    MetadataModule,
    RoutingModule,
    RoutesModule,
    // For AuthGuard on the booking and its corrections.
    UsersModule,
  ],
  controllers: [ShipmentsController],
  providers: [
    ShipmentsService,
    ShipmentEditsService,
    ShipmentCostService,
    BookingImportService,
    BookingConsumer,
    PlanningConsumer,
  ],
})
export class ShipmentsModule {}
