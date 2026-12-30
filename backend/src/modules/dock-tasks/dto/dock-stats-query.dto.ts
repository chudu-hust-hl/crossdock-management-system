import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { IsUlid } from '../../../common/decorators/is-ulid.decorator';

export const DEFAULT_STATS_DAYS = 14;
export const MAX_STATS_DAYS = 90;

/** `GET /dock-tasks/stats?locationId=&days=`: the numbers of one dock. */
export class DockStatsQueryDto {
  @ApiProperty({ description: 'ULID of the Location (the dock).' })
  @IsUlid()
  locationId!: string;

  @ApiPropertyOptional({
    type: 'integer',
    minimum: 1,
    maximum: MAX_STATS_DAYS,
    default: DEFAULT_STATS_DAYS,
    description: 'How many UTC days to look back, today included.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_STATS_DAYS)
  days: number = DEFAULT_STATS_DAYS;
}
