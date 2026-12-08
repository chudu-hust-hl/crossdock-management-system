import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import { Trim } from '../../../common/decorators/trim.decorator';
import { IsUlid } from '../../../common/decorators/is-ulid.decorator';
import { TimeWindowDto } from '../../../common/dto/time-window.dto';
import { UpdateItemDto } from '../../items/dto/update-item.dto';

/** One item correction inside `PUT /shipments/:id`: the item's id and the fields to change. */
export class ItemChangeDto extends UpdateItemDto {
  @ApiProperty({
    description: 'Public ULID of an Item of this booking.',
    example: '01M5HM0P9Q8R7S6T5V4W3X2Y1Z',
  })
  @IsUlid()
  itemId!: string;
}

/**
 * `PUT /shipments/:id`: every field is optional and only what is sent changes.
 * `pickup` and `dropoff` come together. `ShipmentEditsService` also requires `from`
 * before `to` in each window, the pickup to end no later than the drop-off starts,
 * at least one field, and each `itemId` once.
 */
export class UpdateShipmentDto {
  @ApiPropertyOptional({ example: 'Cong ty TNHH ABC' })
  @IsOptional()
  @Trim()
  @IsString()
  @IsNotEmpty()
  customerName?: string;

  @ApiPropertyOptional({ type: TimeWindowDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => TimeWindowDto)
  pickup?: TimeWindowDto;

  @ApiPropertyOptional({ type: TimeWindowDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => TimeWindowDto)
  dropoff?: TimeWindowDto;

  @ApiPropertyOptional({ type: [ItemChangeDto] })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ItemChangeDto)
  items?: ItemChangeDto[];
}
