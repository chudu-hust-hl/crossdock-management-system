import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, UpdateQuery } from 'mongoose';
import { TimeWindowDto } from '../../common/dto/time-window.dto';
import { DeliveryPointType } from '../../common/enums/delivery-point-type.enum';
import { UpdateItemDto } from '../items/dto/update-item.dto';
import { ItemsService } from '../items/items.service';
import { Item } from '../items/schemas/item.schema';
import { RoutesService } from '../routes/routes.service';
import { ShipmentView } from './dto/shipment-view-response.dto';
import { ItemChangeDto, UpdateShipmentDto } from './dto/update-shipment.dto';
import { ShipmentStatus } from './enums/shipment-status.enum';
import { Shipment } from './schemas/shipment.schema';
import { ShipmentCostService } from './shipment-cost.service';
import { ShipmentsService } from './shipments.service';

type AppointmentWindow = { from: Date; to: Date };

/**
 * Corrections of a booking while it is still `CREATED` (docs/business-workflows.md §7):
 * the customer name, the two store appointments, and booked items, all through `update`. A child id is
 * `404`; any other status is `409`. Without transactions, the writes run in a fixed
 * order and every root write repeats the `CREATED` condition.
 */
@Injectable()
export class ShipmentEditsService {
  constructor(
    @InjectModel(Shipment.name)
    private readonly shipmentModel: Model<Shipment>,
    private readonly shipmentsService: ShipmentsService,
    private readonly itemsService: ItemsService,
    private readonly routesService: RoutesService,
    private readonly costService: ShipmentCostService,
  ) {}

  /**
   * Applies every sent part of `PUT /shipments/:id`. All checks (a change was sent,
   * appointment order, items on the booking, pricing) run before the first write, so a
   * rejected request changes nothing. The writes then run in a fixed order: customer
   * name, appointments (root, legs, the stops of the legs on their routes), items, cost.
   */
  async update(id: string, dto: UpdateShipmentDto): Promise<ShipmentView> {
    const errors = updateErrors(dto);
    if (errors.length > 0) {
      throw new BadRequestException(errors);
    }
    const root = await this.findEditableRoot(id);
    const cost = dto.items ? await this.costAfter(root, dto.items) : null;

    const set: Record<string, unknown> = {};
    const arrayFilters: Record<string, unknown>[] = [];
    if (dto.customerName !== undefined) {
      set.customerName = dto.customerName;
    }
    if (dto.pickup && dto.dropoff) {
      set['deliveryInfos.$[pickup].appointment'] = toWindow(dto.pickup);
      set['deliveryInfos.$[dropoff].appointment'] = toWindow(dto.dropoff);
      arrayFilters.push(
        { 'pickup.type': DeliveryPointType.PICKUP },
        { 'dropoff.type': DeliveryPointType.DROPOFF },
      );
    }
    if (Object.keys(set).length > 0) {
      await this.updateEditableRoot(id, { $set: set }, arrayFilters);
    }
    if (dto.pickup && dto.dropoff) {
      await this.updateChildren(root, dto.pickup, dto.dropoff);
    }
    if (dto.items && cost !== null) {
      for (const { itemId, ...changes } of dto.items) {
        await this.itemsService.correct(itemId, changes);
      }
      await this.updateEditableRoot(id, { $set: { cost } });
    }
    return this.shipmentsService.findView(id);
  }

  /**
   * The booking cost after the item changes, from all the booking's items. Throws `404`
   * for an item that is not on the booking, and `503` when pricing is not configured.
   */
  private async costAfter(
    root: Shipment,
    changes: ItemChangeDto[],
  ): Promise<number> {
    const items = await this.itemsService.findByShipmentId(root.id);
    for (const { itemId } of changes) {
      if (!items.some((item) => item.id === itemId)) {
        throw new NotFoundException(
          `Item ${itemId} is not on booking ${root.code}`,
        );
      }
    }
    return this.costService.calculate(
      items.map((item) => {
        const change = changes.find(({ itemId }) => itemId === item.id);
        return change ? withWeightChanges(item, change) : item;
      }),
    );
  }

  /**
   * The pickup window goes onto the root's PICKUP point (done by the caller) and onto
   * point 1 of the child that starts at that store; the drop-off window onto point 2 of
   * the child that ends at that store. The stops of those children on their routes get
   * the same window.
   */
  private async updateChildren(
    root: Shipment,
    pickup: TimeWindowDto,
    dropoff: TimeWindowDto,
  ): Promise<void> {
    const pickupPoint = root.deliveryInfos.find(
      (info) => info.type === DeliveryPointType.PICKUP,
    );
    const dropoffPoint = root.deliveryInfos.find(
      (info) => info.type === DeliveryPointType.DROPOFF,
    );
    if (!pickupPoint || !dropoffPoint) {
      throw new Error(`Booking ${root.id} has no PICKUP or DROPOFF point`);
    }
    const children = await this.shipmentsService.findChildren(root);
    await this.updateChildEnd(children, 1, pickupPoint.locationId, pickup);
    await this.updateChildEnd(children, 2, dropoffPoint.locationId, dropoff);
  }

  private async findEditableRoot(id: string): Promise<Shipment> {
    const root = await this.shipmentsService.findRootById(id);
    if (root.status !== ShipmentStatus.CREATED) {
      throw new ConflictException(
        `Booking ${root.code} is ${root.status}; the booking can no longer be edited`,
      );
    }
    return root;
  }

  /** Updates the root only while it is still `CREATED`; otherwise `409`. */
  private async updateEditableRoot(
    id: string,
    update: UpdateQuery<Shipment>,
    arrayFilters?: Record<string, unknown>[],
  ): Promise<Shipment> {
    const updated = await this.shipmentModel
      .findOneAndUpdate(
        {
          id,
          parentId: null,
          deletedAt: null,
          status: ShipmentStatus.CREATED,
        },
        update,
        { new: true, runValidators: true, arrayFilters },
      )
      .lean<Shipment>()
      .exec();
    if (!updated) {
      throw new ConflictException(
        `Booking ${id} changed status; the booking can no longer be edited`,
      );
    }
    return updated;
  }

  /**
   * The child whose point `sequence` is this store (A → A' for the pickup, B' → B for
   * the drop-off) gets the window there, and so does its stop on its route.
   */
  private async updateChildEnd(
    children: Shipment[],
    sequence: 1 | 2,
    storeLocationId: string,
    appointment: TimeWindowDto,
  ): Promise<void> {
    const child = children.find((candidate) =>
      candidate.deliveryInfos.some(
        (info) =>
          info.sequence === sequence && info.locationId === storeLocationId,
      ),
    );
    if (!child) {
      return;
    }
    await this.shipmentModel
      .updateOne(
        { id: child.id, deletedAt: null },
        { $set: { 'deliveryInfos.$[end].appointment': toWindow(appointment) } },
        { arrayFilters: [{ 'end.sequence': sequence }], runValidators: true },
      )
      .exec();
    await this.routesService.setLegAppointment(
      child.id,
      storeLocationId,
      sequence === 1 ? DeliveryPointType.PICKUP : DeliveryPointType.DROPOFF,
      toWindow(appointment),
    );
  }
}

/** Problems of the request itself, found before anything is read or written. */
export function updateErrors(dto: UpdateShipmentDto): string[] {
  const errors: string[] = [];
  if (
    dto.customerName === undefined &&
    !dto.pickup &&
    !dto.dropoff &&
    !dto.items
  ) {
    errors.push('Send at least one of customerName, pickup and dropoff, items');
  }
  if (Boolean(dto.pickup) !== Boolean(dto.dropoff)) {
    errors.push('pickup and dropoff must be sent together');
  }
  if (dto.pickup && dto.dropoff) {
    for (const name of ['pickup', 'dropoff'] as const) {
      if (dto[name]!.from.getTime() >= dto[name]!.to.getTime()) {
        errors.push(`${name}.from must be before ${name}.to`);
      }
    }
    if (dto.pickup.to.getTime() > dto.dropoff.from.getTime()) {
      errors.push('pickup.to must not be later than dropoff.from');
    }
  }
  const ids = (dto.items ?? []).map((change) => change.itemId);
  if (new Set(ids).size !== ids.length) {
    errors.push('items must not repeat an itemId');
  }
  return errors;
}

function toWindow(dto: TimeWindowDto): AppointmentWindow {
  return { from: dto.from, to: dto.to };
}

/** The item as the cost formula will see it after the correction. */
function withWeightChanges(item: Item, dto: UpdateItemDto): Item {
  return {
    ...item,
    weight: dto.weight ?? item.weight,
    weightUnit: dto.weightUnit ?? item.weightUnit,
  };
}
