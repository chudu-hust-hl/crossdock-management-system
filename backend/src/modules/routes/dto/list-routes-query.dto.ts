import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
} from 'class-validator';
import { IsUlid } from '../../../common/decorators/is-ulid.decorator';
import { Trim } from '../../../common/decorators/trim.decorator';
import { DeliveryPointType } from '../../../common/enums/delivery-point-type.enum';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';
import { RouteStatus } from '../enums/route-status.enum';

/**
 * Filters and paging of `GET /routes`. A dock screen asks for the routes with a stop at
 * its Location: `stopLocationId`, and `stopType` DROPOFF (inbound) or PICKUP (outbound).
 * Sort is fixed: `appointment.from` ascending, then `id`.
 */
export class ListRoutesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: RouteStatus, enumName: 'RouteStatus' })
  @IsOptional()
  @IsEnum(RouteStatus)
  status?: RouteStatus;

  @ApiPropertyOptional({
    description: 'Part of the route number, ignoring case.',
    example: 'R-0001',
  })
  @IsOptional()
  @Trim()
  @IsString()
  @IsNotEmpty()
  routeNumber?: string;

  @ApiPropertyOptional({
    description: 'Only routes with a stop at this Location (ULID).',
  })
  @IsOptional()
  @IsUlid()
  stopLocationId?: string;

  @ApiPropertyOptional({
    enum: [DeliveryPointType.PICKUP, DeliveryPointType.DROPOFF],
    description:
      'With `stopLocationId`: the stop there must be of this type. DROPOFF is the dock a route arrives at (inbound), PICKUP the dock it leaves from (outbound). Without `stopLocationId` it matches any stop of this type.',
  })
  @IsOptional()
  @IsIn([DeliveryPointType.PICKUP, DeliveryPointType.DROPOFF])
  stopType?: DeliveryPointType.PICKUP | DeliveryPointType.DROPOFF;
}
