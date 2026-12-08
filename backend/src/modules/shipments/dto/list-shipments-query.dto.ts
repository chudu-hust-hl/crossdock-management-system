import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { Trim } from '../../../common/decorators/trim.decorator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';
import { ShipmentStatus } from '../enums/shipment-status.enum';

/**
 * Filters and paging of `GET /shipments`, e.g. `?status=CREATED&customerName=abc&page=1`.
 * The list is always the bookings, newest first.
 */
export class ListShipmentsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ShipmentStatus, enumName: 'ShipmentStatus' })
  @IsOptional()
  @IsEnum(ShipmentStatus)
  status?: ShipmentStatus;

  @ApiPropertyOptional({
    description: 'Part of the shipment code, ignoring case.',
    example: 'S-0001',
  })
  @IsOptional()
  @Trim()
  @IsString()
  @IsNotEmpty()
  code?: string;

  @ApiPropertyOptional({
    description: 'Part of the customer name, ignoring case.',
    example: 'ABC',
  })
  @IsOptional()
  @Trim()
  @IsString()
  @IsNotEmpty()
  customerName?: string;
}
