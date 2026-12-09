import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { IsUlid } from '../../../common/decorators/is-ulid.decorator';
import { DeliveryPointType } from '../../../common/enums/delivery-point-type.enum';

/** `POST /dock-tasks/confirm`: one store stop of a route. */
export class ConfirmStopDto {
  @ApiProperty({
    description: 'ULID of the route.',
    example: '01M4GVJ9TMCR0DTRTXG3JHTPHS',
  })
  @IsUlid()
  routeId!: string;

  @ApiProperty({
    description: 'ULID of the Location of the stop; it must be a store.',
    example: '01M4GVJ9TMCR0DTRTXG3JHTPHT',
  })
  @IsUlid()
  locationId!: string;

  @ApiProperty({
    enum: [DeliveryPointType.PICKUP, DeliveryPointType.DROPOFF],
    enumName: 'RouteStopType',
    description:
      'PICKUP: the truck takes the goods from the store. DROPOFF: the goods are handed over at the store.',
  })
  @IsIn([DeliveryPointType.PICKUP, DeliveryPointType.DROPOFF])
  type!: DeliveryPointType.PICKUP | DeliveryPointType.DROPOFF;
}
