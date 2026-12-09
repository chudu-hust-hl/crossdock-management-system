import { ApiProperty } from '@nestjs/swagger';
import { AddressDto } from '../../locations/dto/address.dto';
import { LocationType } from '../../locations/enums/location-type.enum';
import { Address } from '../../locations/schemas/address.schema';
import { ShipmentStatus } from '../../shipments/enums/shipment-status.enum';
import { RouteResponse, toRouteResponse } from './route-response.dto';
import { Item } from '../../items/schemas/item.schema';
import { Route } from '../schemas/route.schema';

/** One stop's Location on `GET /routes/:id`. */
export class RouteLocationResponse {
  @ApiProperty({ description: 'Public ULID.' })
  id!: string;

  @ApiProperty({ example: 'Hanoi Cross-dock' })
  name!: string;

  @ApiProperty({ enum: LocationType, enumName: 'LocationType' })
  type!: LocationType;

  @ApiProperty({ type: AddressDto })
  address!: Address;
}

/** The store where the booking ends: the drop-off of the root shipment. */
export class RouteLastStopResponse {
  @ApiProperty({ description: 'Public ULID of the drop-off Location.' })
  id!: string;

  @ApiProperty({ example: 'Store B' })
  name!: string;

  @ApiProperty({ type: AddressDto })
  address!: Address;
}

/** One child shipment listed on the route, in `shipmentIds` order. */
export class RouteShipmentResponse {
  @ApiProperty({ description: 'Public ULID of the child shipment.' })
  id!: string;

  @ApiProperty({ example: 'S-0002-1126' })
  code!: string;

  @ApiProperty({ enum: ShipmentStatus, enumName: 'ShipmentStatus' })
  status!: ShipmentStatus;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'ULID of the root shipment.',
  })
  parentId!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "The root shipment's customer name.",
  })
  customerName!: string | null;

  @ApiProperty({ description: 'Number of items on this child.' })
  itemCount!: number;

  @ApiProperty({
    type: RouteLastStopResponse,
    nullable: true,
    description:
      "The booking's last stop: the drop-off store of the root shipment. Null when the root or the Location is missing.",
  })
  lastStop!: RouteLastStopResponse | null;
}

/** `GET /routes/:id` and the body returned by `PUT /routes/:id`. */
export class RouteViewResponse {
  @ApiProperty({ type: RouteResponse })
  route!: RouteResponse;

  @ApiProperty({
    type: [RouteLocationResponse],
    description:
      'The Locations of the stops, in stop order, each once (a Location can be a PICKUP and a DROPOFF stop). A missing one is omitted.',
  })
  locations!: RouteLocationResponse[];

  @ApiProperty({
    type: [RouteShipmentResponse],
    description:
      'One entry per id in `route.shipmentIds`, in that order. A missing shipment is omitted.',
  })
  shipments!: RouteShipmentResponse[];

  @ApiProperty({
    type: [String],
    description:
      'Timing problems that do not block anything: a leg of this route would leave a stop before the previous hop of its booking is due to arrive, or arrive after the next hop is due to leave.',
  })
  warnings!: string[];
}

export interface RouteStopLocation {
  id: string;
  name: string;
  type: LocationType;
  address: Address;
}

export function toRouteViewResponse(view: {
  route: Route;
  items: readonly Item[];
  locations: RouteStopLocation[];
  shipments: RouteShipmentResponse[];
  warnings: string[];
}): RouteViewResponse {
  return {
    route: toRouteResponse(view.route, view.items),
    locations: view.locations,
    shipments: view.shipments,
    warnings: view.warnings,
  };
}
