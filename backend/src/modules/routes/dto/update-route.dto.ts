import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsIn,
  IsOptional,
  ValidateNested,
} from 'class-validator';
import { IsUlid } from '../../../common/decorators/is-ulid.decorator';
import { DeliveryPointType } from '../../../common/enums/delivery-point-type.enum';

const ULID_EXAMPLE = '01M5HJ2FXJ9RYWMT6YT7YX9KH7';

/** A stop of a route: its Location and whether legs are loaded (PICKUP) or unloaded (DROPOFF) there. */
export class StopRefDto {
  @ApiProperty({
    enum: [DeliveryPointType.PICKUP, DeliveryPointType.DROPOFF],
    enumName: 'RouteStopType',
  })
  @IsIn([DeliveryPointType.PICKUP, DeliveryPointType.DROPOFF])
  type!: DeliveryPointType.PICKUP | DeliveryPointType.DROPOFF;

  @ApiProperty({ description: 'ULID of the Location.', example: ULID_EXAMPLE })
  @IsUlid()
  locationId!: string;
}

/**
 * Body of `PUT /routes/:id`. Every field is optional and only what is sent changes;
 * at least one is required. `RoutesService.update` also requires that no id is in both
 * `addShipmentIds` and `removeShipmentIds`, and that `stopOrder` lists exactly the
 * stops the route ends up with.
 */
export class UpdateRouteDto {
  @ApiPropertyOptional({
    type: [String],
    example: [ULID_EXAMPLE],
    description:
      'ULIDs of CREATED legs (child shipments) to put on this route. Each is taken off its current route at once.',
  })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(200)
  @ArrayUnique()
  @IsUlid({ each: true })
  addShipmentIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    example: [ULID_EXAMPLE],
    description:
      'ULIDs of legs to take off this route. Each gets a route of its own again.',
  })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(200)
  @ArrayUnique()
  @IsUlid({ each: true })
  removeShipmentIds?: string[];

  @ApiPropertyOptional({
    type: [StopRefDto],
    description:
      'The new order of all stops of the route, first stop first. It must list exactly the stops the route has after the changes above.',
  })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => StopRefDto)
  stopOrder?: StopRefDto[];

  @ApiPropertyOptional({
    type: [StopRefDto],
    description:
      'Stops the operator marks `FAILED`. Only the status of the stop (and the route status that follows from it) changes.',
  })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => StopRefDto)
  failStops?: StopRefDto[];
}
