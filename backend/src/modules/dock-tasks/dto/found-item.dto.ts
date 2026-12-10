import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { IsUlid } from '../../../common/decorators/is-ulid.decorator';
import { Trim } from '../../../common/decorators/trim.decorator';

/** `POST /dock-tasks/found`: an item marked missing at one stop of a route is found again. */
export class FoundItemDto {
  @ApiProperty({ description: 'ULID of the route.' })
  @IsUlid()
  routeId!: string;

  @ApiProperty({
    description:
      'ULID of the dock Location where the item was marked missing and is found again.',
  })
  @IsUlid()
  locationId!: string;

  @ApiProperty({ description: 'ULID of the Item.' })
  @IsUlid()
  itemId!: string;

  @ApiPropertyOptional({
    description:
      'Short operator note, stored in the missing task `metadata.foundNote`.',
    example: 'Found in the next bay',
    maxLength: 500,
  })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  note?: string;
}
