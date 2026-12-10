import { ApiProperty } from '@nestjs/swagger';
import { ItemStatus } from '../../items/enums/item-status.enum';
import { ShipmentStatus } from '../../shipments/enums/shipment-status.enum';

/** What happened to an item. */
export enum ItemHistoryEventType {
  PICKED_UP = 'PICKED_UP',
  SCANNED_IN = 'SCANNED_IN',
  SCANNED_OUT = 'SCANNED_OUT',
  PHOTO = 'PHOTO',
  MISSING = 'MISSING',
  FOUND = 'FOUND',
  DELIVERED = 'DELIVERED',
}

export class HistoryPlaceResponse {
  @ApiProperty({ description: 'ULID of the Location.' })
  id!: string;

  @ApiProperty({ description: 'Name of the Location.' })
  name!: string;
}

export class HistoryUserResponse {
  @ApiProperty({ description: 'ULID of the User.' })
  id!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Full name; null when the User no longer exists.',
  })
  name!: string | null;
}

export class HistoryItemResponse {
  @ApiProperty({ description: 'Public ULID.' })
  id!: string;

  @ApiProperty({ example: 'T-0001-1126' })
  itemCode!: string;

  @ApiProperty({ type: String, nullable: true })
  barcode!: string | null;

  @ApiProperty({ type: String, nullable: true })
  description!: string | null;

  @ApiProperty()
  itemUnit!: string;

  @ApiProperty({ type: Number, nullable: true })
  weight!: number | null;

  @ApiProperty({ type: String, nullable: true })
  weightUnit!: string | null;

  @ApiProperty({ enum: ItemStatus, enumName: 'ItemStatus' })
  status!: ItemStatus;

  @ApiProperty({ type: HistoryPlaceResponse, nullable: true })
  currentLocation!: HistoryPlaceResponse | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The leg the item is on; null unless it is IN_TRANSIT.',
  })
  currentLegId!: string | null;

  @ApiProperty({ description: 'ULID of the booking (root shipment).' })
  shipmentId!: string;

  @ApiProperty({ example: 'S-0001-1126', description: 'Code of the booking.' })
  shipmentCode!: string;
}

export class HistoryLegResponse {
  @ApiProperty({ description: 'ULID of the leg (child shipment).' })
  id!: string;

  @ApiProperty({ example: 'S-0002-1126' })
  code!: string;

  @ApiProperty({ enum: ShipmentStatus, enumName: 'ShipmentStatus' })
  status!: ShipmentStatus;

  @ApiProperty({ type: String, nullable: true })
  routeId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  routeNumber!: string | null;

  @ApiProperty({ type: HistoryPlaceResponse })
  from!: HistoryPlaceResponse;

  @ApiProperty({ type: HistoryPlaceResponse })
  to!: HistoryPlaceResponse;
}

export class HistoryEventResponse {
  @ApiProperty({ type: String, format: 'date-time' })
  at!: string;

  @ApiProperty({ enum: ItemHistoryEventType, enumName: 'ItemHistoryEventType' })
  type!: ItemHistoryEventType;

  @ApiProperty({ type: HistoryPlaceResponse, nullable: true })
  location!: HistoryPlaceResponse | null;

  @ApiProperty({ description: 'ULID of the route.' })
  routeId!: string;

  @ApiProperty({ example: 'R-0001-1126' })
  routeNumber!: string;

  @ApiProperty({ type: String, nullable: true, description: 'Leg code.' })
  legCode!: string | null;

  @ApiProperty({
    type: HistoryUserResponse,
    nullable: true,
    description:
      'Who did it; null for a pickup or a delivery, which are not recorded per user.',
  })
  performedBy!: HistoryUserResponse | null;

  @ApiProperty({ type: String, nullable: true })
  note!: string | null;
}

/** `GET /dock-tasks/history`: the item, its legs and what happened to it, oldest first. */
export class ItemHistoryResponse {
  @ApiProperty({ type: HistoryItemResponse })
  item!: HistoryItemResponse;

  @ApiProperty({
    type: [HistoryLegResponse],
    description: 'The legs that carry the item, in path order.',
  })
  legs!: HistoryLegResponse[];

  @ApiProperty({ type: [HistoryEventResponse], description: 'Oldest first.' })
  events!: HistoryEventResponse[];
}
