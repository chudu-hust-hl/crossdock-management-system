import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { DeliveryPointStatus } from '../../common/enums/delivery-point-status.enum';
import { DeliveryPointType } from '../../common/enums/delivery-point-type.enum';
import { raisePoint } from '../../common/utils/delivery-point.util';
import { ItemStatus } from '../items/enums/item-status.enum';
import { ItemsService } from '../items/items.service';
import { Item } from '../items/schemas/item.schema';
import { ItemActionEvent } from '../messaging/dock-events';
import { routeEnds } from '../routes/route-ends';
import { RoutesService } from '../routes/routes.service';
import { Route } from '../routes/schemas/route.schema';
import { RouteStop } from '../routes/schemas/route-stop.schema';
import { ShipmentStatus } from './enums/shipment-status.enum';
import { DeliveryInfo } from './schemas/delivery-info.schema';
import { Shipment, ShipmentDocument } from './schemas/shipment.schema';

const LEG_RANK: Record<ShipmentStatus, number> = {
  [ShipmentStatus.CREATED]: 0,
  [ShipmentStatus.IN_TRANSIT]: 1,
  [ShipmentStatus.AT_DOCK]: 2,
  [ShipmentStatus.DELIVERED]: 3,
  [ShipmentStatus.EXCEPTION]: 4,
  [ShipmentStatus.CANCELLED]: 5,
};

/**
 * The shipment half of a handled dock action (docs/scanning-flows.md §6). Once the
 * route and the item are updated, it recomputes the legs of the event's route and their
 * roots from the route's rows and the items. Statuses only move forward, so running it
 * twice writes the same values. It reads the route and the items through their services
 * and writes only `shipments`.
 */
@Injectable()
export class ShipmentStatusService {
  constructor(
    @InjectModel(Shipment.name)
    private readonly shipmentModel: Model<Shipment>,
    private readonly routesService: RoutesService,
    private readonly itemsService: ItemsService,
  ) {}

  async apply(event: ItemActionEvent): Promise<void> {
    const route = await this.routesService.findById(event.routeId);
    const items = new Map(
      (
        await this.itemsService.findByIds(route.items.map((row) => row.itemId))
      ).map((item) => [item.id, item]),
    );
    const now = new Date();

    const legs = await this.shipmentModel.find({
      id: { $in: route.shipmentIds },
      deletedAt: null,
    });
    for (const leg of legs) {
      this.rollUpLeg(leg, route, items, now);
      await leg.save();
    }
    const rootIds = new Set(legs.map((leg) => leg.parentId));
    for (const rootId of rootIds) {
      if (rootId) {
        await this.rollUpRoot(rootId, legs, route, now);
      }
    }
  }

  /**
   * §6 leg table, from the leg's own items. An item counts as "at the destination"
   * once its route row has `arrivedAt`, even if it has moved on since. The leg's
   * origin point follows the origin stop once one of its items has left; its
   * destination point is COMPLETED once all its non-exception items arrived.
   */
  private rollUpLeg(
    leg: ShipmentDocument,
    route: Route,
    items: Map<string, Item>,
    now: Date,
  ): void {
    // Mongoose types a hydrated document's `id` as `any`; the schema's is a string.
    const legId = (leg as Shipment).id;
    const { origin, destination } = routeEnds(route);
    const rows = route.items.filter((row) => row.shipmentId === legId);
    const active = rows.filter(
      (row) => items.get(row.itemId)?.status !== ItemStatus.EXCEPTION,
    );
    const allArrived =
      active.length > 0 && active.every((row) => row.arrivedAt);
    const [legOrigin, legDestination] = pointsInOrder(leg);

    let target: ShipmentStatus = ShipmentStatus.CREATED;
    if (rows.length > 0 && active.length === 0) {
      target = ShipmentStatus.EXCEPTION;
    } else if (allArrived) {
      target =
        legDestination.type === DeliveryPointType.DROPOFF
          ? ShipmentStatus.DELIVERED
          : ShipmentStatus.AT_DOCK;
    } else if (
      active.some((row) => {
        const item = items.get(row.itemId);
        return (
          item?.status === ItemStatus.IN_TRANSIT &&
          item.currentShipmentId === legId
        );
      })
    ) {
      target = ShipmentStatus.IN_TRANSIT;
    }
    if (LEG_RANK[target] > LEG_RANK[leg.status]) {
      leg.status = target;
    }

    if (rows.some((row) => row.leftAt)) {
      raisePoint(legOrigin, origin.status, now, origin.actualWindow);
    }
    if (allArrived) {
      raisePoint(
        legDestination,
        DeliveryPointStatus.COMPLETED,
        now,
        destination.actualWindow,
      );
    }
  }

  /**
   * §6 root table over all its items and legs. The root's points of this hop follow
   * the route's stops once an item of the booking has left or arrived there.
   */
  private async rollUpRoot(
    rootId: string,
    routeLegs: ShipmentDocument[],
    route: Route,
    now: Date,
  ): Promise<void> {
    const root = await this.shipmentModel.findOne({
      id: rootId,
      deletedAt: null,
    });
    if (!root) {
      throw new Error(`Root shipment ${rootId} was not found`);
    }
    const [children, items] = await Promise.all([
      this.shipmentModel
        .find({ id: { $in: root.childrenIds }, deletedAt: null })
        .lean<Shipment[]>(),
      this.itemsService.findByIds(root.itemIds),
    ]);
    const legStatus = new Map(
      [...children, ...routeLegs].map((leg) => [leg.id, leg.status]),
    );
    const statuses = root.childrenIds.map((id) => legStatus.get(id));
    const lastLeg = root.childrenIds[root.childrenIds.length - 1];

    let target: ShipmentStatus = ShipmentStatus.CREATED;
    if (items.some((item) => item.status === ItemStatus.EXCEPTION)) {
      target = ShipmentStatus.EXCEPTION;
    } else if (legStatus.get(lastLeg) === ShipmentStatus.DELIVERED) {
      target = ShipmentStatus.DELIVERED;
    } else if (statuses.includes(ShipmentStatus.IN_TRANSIT)) {
      target = ShipmentStatus.IN_TRANSIT;
    } else if (statuses.includes(ShipmentStatus.AT_DOCK)) {
      target = ShipmentStatus.AT_DOCK;
    }
    root.status = nextRootStatus(root.status, target);

    const { origin, destination } = routeEnds(route);
    const rootPoint = (stop: RouteStop) =>
      root.deliveryInfos.find((point) => point.locationId === stop.locationId);
    for (const leg of routeLegs.filter((leg) => leg.parentId === root.id)) {
      const legId = (leg as Shipment).id;
      const hasRowWith = (mark: 'leftAt' | 'arrivedAt') =>
        route.items.some((row) => row.shipmentId === legId && row[mark]);
      const originPoint = rootPoint(origin);
      if (originPoint && hasRowWith('leftAt')) {
        raisePoint(originPoint, origin.status, now, origin.actualWindow);
      }
      const destinationPoint = rootPoint(destination);
      if (destinationPoint && hasRowWith('arrivedAt')) {
        raisePoint(
          destinationPoint,
          destination.status,
          now,
          destination.actualWindow,
        );
      }
    }
    await root.save();
  }
}

/**
 * The root's IN_TRANSIT and AT_DOCK alternate hop by hop along the path. It never
 * returns to CREATED and never leaves EXCEPTION, DELIVERED or CANCELLED.
 */
function nextRootStatus(
  current: ShipmentStatus,
  computed: ShipmentStatus,
): ShipmentStatus {
  const final = [
    ShipmentStatus.EXCEPTION,
    ShipmentStatus.DELIVERED,
    ShipmentStatus.CANCELLED,
  ];
  if (final.includes(current) || computed === ShipmentStatus.CREATED) {
    return current;
  }
  return computed;
}

function pointsInOrder(leg: Shipment): [DeliveryInfo, DeliveryInfo] {
  const points = [...leg.deliveryInfos].sort(
    (left, right) => left.sequence - right.sequence,
  );
  if (points.length !== 2) {
    throw new Error(`Leg ${leg.id} does not have two delivery points`);
  }
  return [points[0], points[1]];
}
