import { ApiProperty } from '@nestjs/swagger';
import { IsUlid } from '../../../common/decorators/is-ulid.decorator';

/** `GET /dock-tasks/history?itemId=`: the history of one item. */
export class ItemHistoryQueryDto {
  @ApiProperty({ description: 'ULID of the Item.' })
  @IsUlid()
  itemId!: string;
}
