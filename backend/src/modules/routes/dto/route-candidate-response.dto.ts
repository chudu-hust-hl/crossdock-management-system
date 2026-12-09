import { ApiProperty } from '@nestjs/swagger';

/** One end of a candidate leg. A missing Location keeps its id and has no name. */
export class RouteCandidateEndResponse {
  @ApiProperty({ description: 'ULID of the Location.' })
  id!: string;

  @ApiProperty({ type: String, nullable: true, example: 'Hung Yen Store' })
  name!: string | null;
}

/** One CREATED leg that may be put on this route. */
export class RouteCandidateResponse {
  @ApiProperty({ description: 'Public ULID of the child shipment.' })
  id!: string;

  @ApiProperty({ example: 'S-0002-1126' })
  code!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Code of the root shipment.',
    example: 'S-0001-1126',
  })
  parentCode!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "The root shipment's customer name.",
  })
  customerName!: string | null;

  @ApiProperty({ description: 'Number of items on this child.' })
  itemCount!: number;

  @ApiProperty({
    type: RouteCandidateEndResponse,
    description: 'Point 1 of the leg.',
  })
  from!: RouteCandidateEndResponse;

  @ApiProperty({
    type: RouteCandidateEndResponse,
    description: 'Point 2 of the leg.',
  })
  to!: RouteCandidateEndResponse;
}
