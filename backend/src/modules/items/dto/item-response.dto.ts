import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ItemStatus } from '../enums/item-status.enum';
import { ItemUnit } from '../enums/item-unit.enum';
import { WeightUnit } from '../enums/weight-unit.enum';
import { Dimensions } from '../schemas/dimensions.schema';
import { Item } from '../schemas/item.schema';
import { DimensionsDto } from './dimensions.dto';

/** An Item as returned by the API: public ULID `id`, no `_id` or `deletedAt`. */
export class ItemResponse {
  @ApiProperty({
    description: 'Public ULID.',
    example: '01M5HM0P9Q8R7S6T5V4W3X2Y1Z',
  })
  id!: string;

  @ApiProperty({ example: 'T-0001-1026' })
  itemCode!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'B-0001-1026',
    description: 'Absent until the first inbound assigns one.',
  })
  barcode?: string | null;

  @ApiPropertyOptional({ example: 'Carton of books' })
  description?: string;

  @ApiProperty({ enum: ItemUnit, enumName: 'ItemUnit' })
  itemUnit!: ItemUnit;

  @ApiPropertyOptional({ example: 2.5 })
  weight?: number;

  @ApiPropertyOptional({ enum: WeightUnit, enumName: 'WeightUnit' })
  weightUnit?: WeightUnit;

  @ApiPropertyOptional({ type: DimensionsDto })
  dimensions?: Dimensions;

  @ApiProperty({
    description: 'ULID of the booking (root shipment) of the item.',
  })
  shipmentId!: string;

  @ApiProperty({ enum: ItemStatus, enumName: 'ItemStatus' })
  status!: ItemStatus;

  @ApiPropertyOptional({ description: 'ULID of the Location where it is now.' })
  currentLocationId?: string;

  @ApiPropertyOptional({
    description:
      'ULID of the leg carrying it; only set while it is IN_TRANSIT.',
  })
  currentLegId?: string;
}

export function toItemResponse(item: Item): ItemResponse {
  return {
    id: item.id,
    itemCode: item.itemCode,
    barcode: item.barcode ?? null,
    description: item.description,
    itemUnit: item.itemUnit,
    weight: item.weight,
    weightUnit: item.weightUnit,
    dimensions: item.dimensions,
    status: item.status,
    currentLocationId: item.currentLocationId,
    currentLegId: item.currentLegId,
    shipmentId: item.shipmentId,
  };
}
