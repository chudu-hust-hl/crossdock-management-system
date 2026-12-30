import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray } from 'class-validator';
import { IsUlid } from '../../../common/decorators/is-ulid.decorator';

/** Most cross-docks one booking may pass through. */
export const MAX_PATH_DOCKS = 8;

/** `PUT /shipments/:id/path`: the cross-docks between the pickup store and the drop-off store. */
export class UpdateShipmentPathDto {
  @ApiProperty({
    type: [String],
    description:
      'Public ULIDs of the ACTIVE CROSS_DOCK Locations the booking passes through, in order, ' +
      `between the pickup store and the drop-off store. At most ${MAX_PATH_DOCKS}, none twice. ` +
      'An empty list removes every dock and leaves the booking without legs.',
    example: ['01M5HM0P9Q8R7S6T5V4W3X2Y1Z'],
  })
  @IsArray()
  @ArrayMaxSize(MAX_PATH_DOCKS)
  @IsUlid({ each: true })
  dockLocationIds!: string[];
}
