import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Transform } from 'class-transformer';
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
 * at least one is required. `RoutesService.update` also requires that no leg is in both
 * `addShipmentCodes` and `removeShipmentIds`, and that `stopOrder` lists exactly the
 * stops the route ends up with.
 */
export class UpdateRouteDto {
  @ApiPropertyOptional({
    type: [String],
    example: ['S-0017-1226'],
    description:
      'Codes of the legs (child shipments) to put on this route. A leg is taken off its current route at once. ' +
      'Only the state of the shipment is checked, never its addresses: it must exist, be a leg, be CREATED and have no dock task. ' +
      'A route carries at most one leg of each booking.',
  })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(200)
  @Transform(({ value }: { value: unknown }) =>
    Array.isArray(value)
      ? value.map((code: unknown) =>
          typeof code === 'string' ? code.trim().toUpperCase() : code,
        )
      : value,
  )
  @ArrayUnique()
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  addShipmentCodes?: string[];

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
