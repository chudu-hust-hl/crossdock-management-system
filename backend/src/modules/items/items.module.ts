import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { MessagingModule } from '../messaging/messaging.module';
import { MetadataModule } from '../metadata/metadata.module';
import { ItemsConsumer } from './items.consumer';
import { ItemsService } from './items.service';
import { Item, ItemSchema } from './schemas/item.schema';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: Item.name, schema: ItemSchema }]),
    MessagingModule,
    MetadataModule,
  ],
  providers: [ItemsService, ItemsConsumer],
  exports: [ItemsService],
})
export class ItemsModule {}
