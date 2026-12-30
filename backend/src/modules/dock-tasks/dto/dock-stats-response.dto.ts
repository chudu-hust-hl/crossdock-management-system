import { ApiProperty } from '@nestjs/swagger';

export class DockStatsDayResponse {
  @ApiProperty({ example: '2026-04-30', description: 'UTC day.' })
  date!: string;

  @ApiProperty({
    description: 'Items scanned in (completed SCAN_INBOUND tasks).',
  })
  scannedIn!: number;

  @ApiProperty({
    description: 'Items scanned out (completed SCAN_OUTBOUND tasks).',
  })
  scannedOut!: number;
}

export class DockStatsHandlingResponse {
  @ApiProperty({
    description:
      'Stops of this dock completed in the period that were worked on in between (a stop ' +
      'with one item goes from PENDING straight to COMPLETED and is not counted).',
  })
  stops!: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Average minutes from PROCESSING to COMPLETED; null when no stop counts.',
  })
  averageMinutes!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Longest minutes from PROCESSING to COMPLETED; null when no stop counts.',
  })
  longestMinutes!: number | null;
}

export class DockStatsLossResponse {
  @ApiProperty({
    description: 'Items marked missing at this dock in the period.',
  })
  missing!: number;

  @ApiProperty({
    description: 'Of those, how many were found again at this dock.',
  })
  found!: number;

  @ApiProperty({
    description:
      'Items missing at this dock right now, whenever they were lost (not limited to the period).',
  })
  stillMissing!: number;
}

/** `GET /dock-tasks/stats`: three views of one dock over the last `days` UTC days. */
export class DockStatsResponse {
  @ApiProperty({ description: 'ULID of the Location (the dock).' })
  locationId!: string;

  @ApiProperty({ description: 'Days in the period, today included.' })
  days!: number;

  @ApiProperty({
    type: [DockStatsDayResponse],
    description: 'One entry per day, oldest first, zeros included.',
  })
  daily!: DockStatsDayResponse[];

  @ApiProperty({ type: DockStatsHandlingResponse })
  handling!: DockStatsHandlingResponse;

  @ApiProperty({ type: DockStatsLossResponse })
  losses!: DockStatsLossResponse;
}
