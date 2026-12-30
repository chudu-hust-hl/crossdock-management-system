import { ApiProperty } from '@nestjs/swagger';
import {
  ItemResponse,
  toItemResponse,
} from '../../items/dto/item-response.dto';
import { Item } from '../../items/schemas/item.schema';
import {
  LocationResponse,
  toLocationResponse,
} from '../../locations/dto/location-response.dto';
import { Location } from '../../locations/schemas/location.schema';
import {
  RouteResponse,
  toRouteResponse,
} from '../../routes/dto/route-response.dto';
import { Route } from '../../routes/schemas/route.schema';
import { Shipment } from '../schemas/shipment.schema';
import { ShipmentResponse, toShipmentResponse } from './shipment-response.dto';

/** `GET /shipments/:id`: one booking with everything its screen shows. */
export class ShipmentViewResponse {
  @ApiProperty({ type: ShipmentResponse, description: 'The root shipment.' })
  shipment!: ShipmentResponse;

  @ApiProperty({
    type: [LocationResponse],
    description:
      'Every Location referenced by the root and its children; match them by `id`.',
  })
  locations!: LocationResponse[];

  @ApiProperty({
    type: [ItemResponse],
    description: "The booking's Items, in item code order.",
  })
  items!: ItemResponse[];

  @ApiProperty({
    type: [ShipmentResponse],
    description: 'The child shipments (legs), in `childrenIds` order.',
  })
  children!: ShipmentResponse[];

  @ApiProperty({
    type: [RouteResponse],
    description: 'Non-deleted routes that carry at least one of the children.',
  })
  routes!: RouteResponse[];

  @ApiProperty({
    description:
      'How many points at the start of the root `deliveryInfos` can no longer change: ' +
      'up to the end of the last leg that has started. The first point (the pickup store) ' +
      'is always fixed, so the value is at least 1. Docks can be added, moved or removed ' +
      'only after these points (`PUT /shipments/:id/path`).',
    example: 1,
  })
  lockedPoints!: number;
}

/** The documents a booking view is built from, already in display order. */
export interface ShipmentView {
  shipment: Shipment;
  locations: Location[];
  items: Item[];
  children: Shipment[];
  routes: Route[];
  lockedPoints: number;
}

export function toShipmentViewResponse(
  view: ShipmentView,
): ShipmentViewResponse {
  const legIds = new Set(view.children.map((child) => child.id));
  return {
    shipment: toShipmentResponse(view.shipment),
    locations: view.locations.map(toLocationResponse),
    items: view.items.map(toItemResponse),
    children: view.children.map(toShipmentResponse),
    // Only the rows of this booking's legs: a shared route also carries other bookings.
    lockedPoints: view.lockedPoints,
    routes: view.routes.map((route) =>
      toRouteResponse(
        {
          ...route,
          items: route.items.filter((row) => legIds.has(row.shipmentId)),
        },
        view.items,
      ),
    ),
  };
}
