import { ApiProperty } from '@nestjs/swagger';
import { IsUlid } from '../../../common/decorators/is-ulid.decorator';

/** The text fields of `POST /dock-tasks/photo` (multipart/form-data). */
export class PhotoDto {
  @ApiProperty({ description: 'ULID of the route of the scan.' })
  @IsUlid()
  routeId!: string;

  @ApiProperty({ description: 'ULID of the dock Location of the scan.' })
  @IsUlid()
  locationId!: string;

  @ApiProperty({
    description:
      'ULID of the COMPLETED SCAN_INBOUND or SCAN_OUTBOUND task this photo illustrates.',
  })
  @IsUlid()
  scanTaskId!: string;
}

/** The whole form, for Swagger only: the photo is read by the file interceptor. */
export class PhotoFormDto extends PhotoDto {
  @ApiProperty({
    type: 'string',
    format: 'binary',
    description: 'Required photo, image/jpeg or image/png, at most 10 MB.',
  })
  photo!: unknown;
}

/** The uploaded photo, as the file interceptor (multer, memory storage) gives it. */
export interface UploadedPhoto {
  buffer: Buffer;
  mimetype: string;
  size: number;
}
