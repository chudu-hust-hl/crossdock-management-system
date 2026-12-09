import { ApiProperty } from '@nestjs/swagger';
import { PageResponse } from '../../../common/dto/page-response.dto';
import { TimeWindowResponse } from '../../../common/dto/time-window.dto';
import { DeliveryPointStatus } from '../../../common/enums/delivery-point-status.enum';
import { DeliveryPointType } from '../../../common/enums/delivery-point-type.enum';
import { Page } from '../../../common/utils/pagination.util';
import { LocationType } from '../../locations/enums/location-type.enum';
import { LocationSummary } from '../../locations/locations.service';
import { RouteStatus } from '../enums/route-status.enum';
import { Route } from '../schemas/route.schema';

/**
 * One stop of a route in a list. A missing Location keeps its id; the rest of its fields
 * are `null`.
 */
export class RouteStopSummaryResponse {
  @ApiProperty({ example: 1 })
  sequence!: number;

  @ApiProperty({ enum: DeliveryPointType, enumName: 'DeliveryPointType' })
  type!: DeliveryPointType;

  @ApiProperty({ description: 'ULID of the Location.' })
  locationId!: string;

  @ApiProperty({ type: String, nullable: true, example: 'Hanoi Cross-dock' })
  locationName!: string | null;

  @ApiProperty({
    enum: LocationType,
    enumName: 'LocationType',
    nullable: true,
  })
  locationType!: LocationType | null;

  @ApiProperty({ type: String, nullable: true, example: 'Hanoi' })
  province!: string | null;

  @ApiProperty({ enum: DeliveryPointStatus, enumName: 'DeliveryPointStatus' })
  status!: DeliveryPointStatus;

  @ApiProperty({
    description:
      'PENDING dock tasks of this route at this Location (shared by a PICKUP and a DROPOFF stop at the same Location).',
  })
  pendingTaskCount!: number;
}

/** One row of `GET /routes`. */
export class RouteSummaryResponse {
  @ApiProperty({ description: 'Public ULID.' })
  id!: string;

  @ApiProperty({ example: 'R-0001-1126' })
  routeNumber!: string;

  @ApiProperty({ enum: RouteStatus, enumName: 'RouteStatus' })
  status!: RouteStatus;

  @ApiProperty({ example: 'Nguyen Van Tai' })
  driverName!: string;

  @ApiProperty({ example: '29A-000.01' })
  vehiclePlate!: string;

  @ApiProperty({ type: TimeWindowResponse })
  appointment!: TimeWindowResponse;

  @ApiProperty({ description: 'Number of child shipments on this route.' })
  shipmentCount!: number;

  @ApiProperty({
    type: [RouteStopSummaryResponse],
    description: 'In `sequence` order; the first is where the route starts.',
  })
  stops!: RouteStopSummaryResponse[];
}

export class RoutePageResponse extends PageResponse {
  @ApiProperty({ type: [RouteSummaryResponse] })
  items!: RouteSummaryResponse[];
}

export function toRoutePageResponse(
  page: Page<Route>,
  locations: LocationSummary[],
  pending: Map<string, number>,
): RoutePageResponse {
  const byId = new Map(locations.map((location) => [location.id, location]));
  return {
    page: page.page,
    limit: page.limit,
    total: page.total,
    items: page.items.map((route) => ({
      id: route.id,
      routeNumber: route.routeNumber,
      status: route.status,
      driverName: route.driverName,
      vehiclePlate: route.vehiclePlate,
      appointment: {
        from: route.appointment.from,
        to: route.appointment.to,
      },
      shipmentCount: route.shipmentIds.length,
      stops: [...route.stops]
        .sort((left, right) => left.sequence - right.sequence)
        .map((stop) => {
          const location = byId.get(stop.locationId);
          return {
            sequence: stop.sequence,
            type: stop.type,
            locationId: stop.locationId,
            locationName: location?.name ?? null,
            locationType: location?.type ?? null,
            province: location?.address.province ?? null,
            status: stop.status,
            pendingTaskCount:
              pending.get(`${route.id}:${stop.locationId}`) ?? 0,
          };
        }),
    })),
  };
}
