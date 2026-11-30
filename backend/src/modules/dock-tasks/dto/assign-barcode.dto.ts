import { ApiProperty } from '@nestjs/swagger';
import { IsUlid } from '../../../common/decorators/is-ulid.decorator';

/** JSON body of `POST /dock-tasks/barcode`. The dock names the item; the system makes the code. */
export class AssignBarcodeDto {
  @ApiProperty({
    description: 'ULID of the route that arrives at this dock.',
  })
  @IsUlid()
  routeId!: string;

  @ApiProperty({
    description: 'ULID of the dock Location.',
  })
  @IsUlid()
  locationId!: string;

  @ApiProperty({
    description: 'ULID of the Item that has a PENDING scan-in here.',
  })
  @IsUlid()
  itemId!: string;
}
