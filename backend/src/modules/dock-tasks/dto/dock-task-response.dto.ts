import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { DockTaskStatus } from '../enums/dock-task-status.enum';
import { DockTaskType } from '../enums/dock-task-type.enum';
import type { DockTaskRow } from '../dock-tasks.service';
import { DockTask } from '../schemas/dock-task.schema';

/** `POST /dock-tasks/barcode`: the code the item has, whether this call wrote it or not. */
export class BarcodeResponse {
  @ApiProperty({
    example: 'B-0001-1026',
    description: 'The item barcode. A second call returns the same value.',
  })
  barcode!: string;
}

/** A DockTask as returned by the API: public ULID `id`, no `_id` or `deletedAt`. */
export class DockTaskResponse {
  @ApiProperty({ description: 'Public ULID.' })
  id!: string;

  @ApiProperty({ example: '0001-1126' })
  taskNumber!: string;

  @ApiProperty({ enum: DockTaskType, enumName: 'DockTaskType' })
  type!: DockTaskType;

  @ApiProperty({ enum: DockTaskStatus, enumName: 'DockTaskStatus' })
  status!: DockTaskStatus;

  @ApiProperty({ description: 'ULID of the Item.' })
  itemId!: string;

  @ApiProperty({
    description: 'ULID of the leg (child shipment) this task is about.',
  })
  shipmentId!: string;

  @ApiProperty({ description: 'ULID of the route.' })
  routeId!: string;

  @ApiProperty({
    description: 'ULID of the Location where the action happens.',
  })
  locationId!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Leg the item arrives on.',
  })
  inboundLegId!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Leg the item leaves on.',
  })
  outboundLegId!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'ULID of the user who completed the task.',
  })
  performedBy!: string | null;

  @ApiProperty({ type: Date, nullable: true })
  completedAt!: Date | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description:
      '`reason` (MANUAL_PICKUP, MANUAL_DELIVERY, MISSING); `scannedAt` on a matched scan ' +
      'that is still PENDING; on a PHOTO task, `podPath` of the file and `scanTaskId` of the scan.',
  })
  metadata?: Record<string, unknown>;

  @ApiPropertyOptional({ example: 'MISSING' })
  errorCode?: string;

  @ApiPropertyOptional({ example: 'Not on the truck when it was unloaded' })
  errorMessage?: string;

  @ApiProperty()
  createdAt!: Date;

  @ApiProperty()
  updatedAt!: Date;
}

/** One row of `GET /dock-tasks`: the task and the item as the route snapshot shows it. */
export class DockTaskRowResponse extends DockTaskResponse {
  @ApiProperty({ type: String, nullable: true, example: 'T-0001-1126' })
  itemCode!: string | null;

  @ApiProperty({ type: String, nullable: true, example: '8930000000017' })
  barcode!: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'S-0002-1126' })
  shipmentCode!: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'One carton of tea' })
  description!: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'BOX' })
  itemUnit!: string | null;

  @ApiProperty({ type: Number, nullable: true, example: 1.5 })
  weight!: number | null;

  @ApiProperty({ type: String, nullable: true, example: 'KG' })
  weightUnit!: string | null;

  @ApiProperty({
    type: Date,
    nullable: true,
    description: 'When the barcode was matched. Null until then.',
  })
  scannedAt!: Date | null;
}

/** The answer of `POST /dock-tasks/photo`. */
export class PhotoActionResponse {
  @ApiProperty({ type: [DockTaskResponse] })
  completedTasks!: DockTaskResponse[];

  @ApiProperty({ type: [DockTaskResponse] })
  pendingTasks!: DockTaskResponse[];

  @ApiProperty({ type: DockTaskResponse })
  photo!: DockTaskResponse;
}

/** What a dock action wrote: the tasks it completed and the next PENDING tasks. */
export class DockActionResponse {
  @ApiProperty({ type: [DockTaskResponse] })
  completedTasks!: DockTaskResponse[];

  @ApiProperty({ type: [DockTaskResponse] })
  pendingTasks!: DockTaskResponse[];
}

export function toDockTaskResponse(task: DockTask): DockTaskResponse {
  return {
    id: task.id,
    taskNumber: task.taskNumber,
    type: task.type,
    status: task.status,
    itemId: task.itemId,
    shipmentId: task.shipmentId,
    routeId: task.routeId,
    locationId: task.locationId,
    inboundLegId: task.inboundLegId,
    outboundLegId: task.outboundLegId,
    performedBy: task.performedBy,
    completedAt: task.completedAt,
    metadata: task.metadata,
    errorCode: task.errorCode,
    errorMessage: task.errorMessage,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}

export function toDockActionResponse(result: {
  completed: DockTask[];
  pending: DockTask[];
}): DockActionResponse {
  return {
    completedTasks: result.completed.map(toDockTaskResponse),
    pendingTasks: result.pending.map(toDockTaskResponse),
  };
}

export function toPhotoActionResponse(result: {
  completed: DockTask[];
  pending: DockTask[];
  photo: DockTask;
}): PhotoActionResponse {
  return { ...toDockActionResponse(result), photo: toDockTaskResponse(result.photo) };
}

export function toDockTaskRowResponse(row: DockTaskRow): DockTaskRowResponse {
  return {
    ...toDockTaskResponse(row.task),
    itemCode: row.itemCode,
    barcode: row.barcode,
    shipmentCode: row.shipmentCode,
    description: row.description,
    itemUnit: row.itemUnit,
    weight: row.weight,
    weightUnit: row.weightUnit,
    scannedAt: row.scannedAt,
  };
}
