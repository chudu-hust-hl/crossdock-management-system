import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';
import { IsUlid } from '../../../common/decorators/is-ulid.decorator';
import { Trim } from '../../../common/decorators/trim.decorator';

/** JSON body of `POST /dock-tasks/scan`: the barcode only, no photo. */
export class ScanDto {
  @ApiProperty({
    description: 'ULID of the route arriving at or leaving the dock.',
  })
  @IsUlid()
  routeId!: string;

  @ApiProperty({
    description: 'ULID of the dock Location where the scan happens.',
  })
  @IsUlid()
  locationId!: string;

  @ApiProperty({ example: '8930000000017' })
  @Trim()
  @IsString()
  @IsNotEmpty()
  barcode!: string;
}
