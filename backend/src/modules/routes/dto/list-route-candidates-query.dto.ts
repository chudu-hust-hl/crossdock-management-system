import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional } from 'class-validator';
import { IsUlid } from '../../../common/decorators/is-ulid.decorator';

/** Filters of `GET /routes/:id/candidates`: where the leg starts and where it ends. */
export class ListRouteCandidatesQueryDto {
  @ApiPropertyOptional({
    description: 'Only legs whose first point is this Location (ULID).',
  })
  @IsOptional()
  @IsUlid()
  fromLocationId?: string;

  @ApiPropertyOptional({
    description: 'Only legs whose second point is this Location (ULID).',
  })
  @IsOptional()
  @IsUlid()
  toLocationId?: string;
}
