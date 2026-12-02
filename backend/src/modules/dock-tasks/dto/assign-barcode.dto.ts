import { ApiProperty } from '@nestjs/swagger';
import { IsUlid } from '../../../common/decorators/is-ulid.decorator';

/** JSON body of `POST /dock-tasks/barcode`. The dock names the task; the system makes the code. */
export class AssignBarcodeDto {
  @ApiProperty({
    description:
      'ULID of the PENDING SCAN_INBOUND task of the item that needs its barcode.',
  })
  @IsUlid()
  taskId!: string;
}
