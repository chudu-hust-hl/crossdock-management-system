import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  STATUS_CHANGE_LOG_API,
  toStatusChangeLogResponse,
} from '../../../common/dto/status-change-log-response.dto';
import type { StatusChangeLogResponse } from '../../../common/dto/status-change-log-response.dto';
import { TimeWindowResponse } from '../../../common/dto/time-window.dto';
import { DeliveryPointStatus } from '../../../common/enums/delivery-point-status.enum';
import { DeliveryPointType } from '../../../common/enums/delivery-point-type.enum';
import { TimeWindow } from '../../../common/schemas/time-window.schema';
import { ItemUnit } from '../../items/enums/item-unit.enum';
import { WeightUnit } from '../../items/enums/weight-unit.enum';
import { Item } from '../../items/schemas/item.schema';
import { RouteStatus } from '../enums/route-status.enum';
import { RouteItem } from '../schemas/route-item.schema';
import { RouteStop } from '../schemas/route-stop.schema';
import { Route } from '../schemas/route.schema';

export class RouteStopResponse {
  @ApiProperty({ example: 1 })
  sequence!: number;

  @ApiProperty({ description: 'ULID of the Location.' })
  locationId!: string;

  @ApiProperty({ enum: DeliveryPointType, enumName: 'DeliveryPointType' })
  type!: DeliveryPointType;

  @ApiProperty({
    type: [String],
    description: 'ULIDs of the legs (child shipments) handled at this stop.',
  })
  shipmentIds!: string[];

  @ApiProperty({ type: TimeWindowResponse })
  appointment!: TimeWindowResponse;

  @ApiProperty({ type: TimeWindowResponse })
  actualWindow!: TimeWindowResponse;

  @ApiProperty({ enum: DeliveryPointStatus, enumName: 'DeliveryPointStatus' })
  status!: DeliveryPointStatus;

  @ApiProperty(STATUS_CHANGE_LOG_API)
  statusChangeLog!: StatusChangeLogResponse;
}

/** One item on one leg of the route, with the item's own data. */
export class RouteItemResponse {
  @ApiProperty({ description: 'ULID of the Item.' })
  itemId!: string;

  @ApiProperty({ description: 'ULID of the child shipment carrying it.' })
  shipmentId!: string;

  @ApiProperty({ example: 'T-0001-1026' })
  itemCode!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'B-0001-1026',
    description: 'Absent until the first inbound assigns it.',
  })
  barcode?: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'One carton of tea' })
  description!: string | null;

  @ApiProperty({ enum: ItemUnit, enumName: 'ItemUnit' })
  itemUnit!: ItemUnit;

  @ApiProperty({ example: 1.5 })
  weight!: number;

  @ApiProperty({ enum: WeightUnit, enumName: 'WeightUnit' })
  weightUnit!: WeightUnit;
}

/** A Route as returned by the API: public ULID `id`, no `_id` or `deletedAt`. */
export class RouteResponse {
  @ApiProperty({ description: 'Public ULID.' })
  id!: string;

  @ApiProperty({ example: 'R-0001-1026' })
  routeNumber!: string;

  @ApiProperty({ enum: RouteStatus, enumName: 'RouteStatus' })
  status!: RouteStatus;

  @ApiProperty({ example: 'Nguyen Van Tai' })
  driverName!: string;

  @ApiProperty({ example: '29A-000.01' })
  vehiclePlate!: string;

  @ApiProperty({ type: TimeWindowResponse })
  appointment!: TimeWindowResponse;

  @ApiProperty({
    type: [String],
    description: 'ULIDs of the child shipments on this route.',
  })
  shipmentIds!: string[];

  @ApiProperty({
    type: [RouteStopResponse],
    description: 'In `sequence` order; the first is where the route starts.',
  })
  stops!: RouteStopResponse[];

  @ApiProperty(STATUS_CHANGE_LOG_API)
  statusChangeLog!: StatusChangeLogResponse;

  @ApiProperty({ type: [RouteItemResponse] })
  items!: RouteItemResponse[];
}

/**
 * The route as the API returns it. The data of each row's item comes from `items`; a row
 * whose item is not in `items` is left out.
 */
export function toRouteResponse(
  route: Route,
  items: readonly Item[],
): RouteResponse {
  const itemsById = new Map(items.map((item) => [item.id, item]));
  return {
    id: route.id,
    routeNumber: route.routeNumber,
    status: route.status,
    driverName: route.driverName,
    vehiclePlate: route.vehiclePlate,
    appointment: toWindow(route.appointment),
    shipmentIds: route.shipmentIds,
    stops: [...route.stops]
      .sort((left, right) => left.sequence - right.sequence)
      .map(toRouteStopResponse),
    statusChangeLog: toStatusChangeLogResponse(route.statusChangeLog),
    items: route.items.flatMap((row) => {
      const item = itemsById.get(row.itemId);
      return item ? [toRouteItemResponse(row, item)] : [];
    }),
  };
}

function toRouteStopResponse(stop: RouteStop): RouteStopResponse {
  return {
    sequence: stop.sequence,
    locationId: stop.locationId,
    type: stop.type,
    shipmentIds: stop.shipmentIds,
    appointment: toWindow(stop.appointment),
    actualWindow: toWindow(stop.actualWindow),
    status: stop.status,
    statusChangeLog: toStatusChangeLogResponse(stop.statusChangeLog),
  };
}

function toRouteItemResponse(row: RouteItem, item: Item): RouteItemResponse {
  return {
    itemId: row.itemId,
    shipmentId: row.shipmentId,
    itemCode: item.itemCode,
    barcode: item.barcode ?? null,
    description: item.description ?? null,
    itemUnit: item.itemUnit,
    weight: item.weight ?? 0,
    weightUnit: item.weightUnit ?? WeightUnit.KG,
  };
}

function toWindow(window: TimeWindow): TimeWindowResponse {
  return { from: window.from, to: window.to };
}
