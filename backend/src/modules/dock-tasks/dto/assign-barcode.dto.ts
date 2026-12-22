import { ApiProperty } from '@nestjs/swagger';
import { IsUlid } from '../../../common/decorators/is-ulid.decorator';

/** JSON body of `POST /dock-tasks/barcode`. The dock names the task; the system makes the code. */
export class AssignBarcodeDto {
  @ApiProperty({
    description:
      'ULID of the PENDING scan task (SCAN_INBOUND or SCAN_OUTBOUND) of the item that needs its barcode.',
  })
  @IsUlid()
  taskId!: string;
}
