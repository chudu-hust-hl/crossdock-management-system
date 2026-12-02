import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';
import { IsUlid } from '../../../common/decorators/is-ulid.decorator';
import { Trim } from '../../../common/decorators/trim.decorator';

/** JSON body of `POST /dock-tasks/scan`: the scan task and the barcode read from the label. */
export class ScanDto {
  @ApiProperty({
    description: 'ULID of the PENDING SCAN_INBOUND or SCAN_OUTBOUND task.',
  })
  @IsUlid()
  taskId!: string;

  @ApiProperty({ example: '8930000000017' })
  @Trim()
  @IsString()
  @IsNotEmpty()
  barcode!: string;
}
