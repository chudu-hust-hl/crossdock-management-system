import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { MessagingModule } from '../messaging/messaging.module';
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
import { ShipmentStatusService } from './shipment-status.service';
import { ShipmentCostService } from './shipment-cost.service';
import { ShipmentEditsService } from './shipment-edits.service';
import { ShipmentPathService } from './shipment-path.service';
import { ShipmentsController } from './shipments.controller';
import { ShipmentsService } from './shipments.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Shipment.name, schema: ShipmentSchema },
      { name: BookingBatch.name, schema: BookingBatchSchema },
    ]),
    MessagingModule,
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
    ShipmentPathService,
    ShipmentCostService,
    BookingImportService,
    BookingConsumer,
    PlanningConsumer,
    ShipmentStatusService,
  ],
  exports: [ShipmentsService, ShipmentStatusService],
})
export class ShipmentsModule {}
