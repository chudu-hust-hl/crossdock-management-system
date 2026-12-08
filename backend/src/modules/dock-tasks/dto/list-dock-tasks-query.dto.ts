import { ApiProperty } from '@nestjs/swagger';
import { IsUlid } from '../../../common/decorators/is-ulid.decorator';

/** `GET /dock-tasks?locationId=&routeId=`: the dock screen's task list, every status. */
export class ListDockTasksQueryDto {
  @ApiProperty({ description: 'ULID of the Location (the dock).' })
  @IsUlid()
  locationId!: string;

  @ApiProperty({ description: 'ULID of the route.' })
  @IsUlid()
  routeId!: string;
}
