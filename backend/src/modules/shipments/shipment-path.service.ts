import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { DeliveryPointStatus } from '../../common/enums/delivery-point-status.enum';
import { DeliveryPointType } from '../../common/enums/delivery-point-type.enum';
import { LocationStatus } from '../locations/enums/location-status.enum';
import { LocationType } from '../locations/enums/location-type.enum';
import { LocationsService } from '../locations/locations.service';
import { RoutesService } from '../routes/routes.service';
import { ShipmentView } from './dto/shipment-view-response.dto';
import { UpdateShipmentPathDto } from './dto/update-shipment-path.dto';
import { ShipmentStatus } from './enums/shipment-status.enum';
import { DeliveryInfo } from './schemas/delivery-info.schema';
import { Shipment } from './schemas/shipment.schema';
import { fixedHopCount, pathLocationIds } from './shipment-path';
import { ShipmentsService } from './shipments.service';

/**
 * The cross-docks of a booking by hand (docs/business-workflows.md §5.1). The pickup store
 * and the drop-off store stay the ends; the docks between them are set as a whole list.
 * The part of the path that has started cannot change; the rest can be added to, moved and
 * removed, and its legs and routes are made again.
 */
@Injectable()
export class ShipmentPathService {
  constructor(
    @InjectModel(Shipment.name)
    private readonly shipmentModel: Model<Shipment>,
    private readonly shipmentsService: ShipmentsService,
    private readonly locationsService: LocationsService,
    private readonly routesService: RoutesService,
  ) {}

  /** Applies `PUT /shipments/:id/path`. Every check runs before the first write. */
  async update(id: string, dto: UpdateShipmentPathDto): Promise<ShipmentView> {
    const docks = dto.dockLocationIds;
    if (new Set(docks).size !== docks.length) {
      throw new BadRequestException('A dock may appear only once in the path');
    }
    const root = await this.shipmentsService.findRootById(id);
    if (
      root.status === ShipmentStatus.COMPLETED ||
      root.status === ShipmentStatus.CANCELLED
    ) {
      throw new ConflictException(
        `Booking ${root.code} is ${root.status}; its path can no longer change`,
      );
    }
    await this.assertDocks(docks);

    const points = [...root.deliveryInfos].sort(
      (left, right) => left.sequence - right.sequence,
    );
    const first = points[0];
    const last = points[points.length - 1];
    const oldPath = pathLocationIds(root);
    const newPath = [first.locationId, ...docks, last.locationId];

    const legs = await this.shipmentsService.findChildren(root);
    const started = await this.routesService.startedLegIds(legs);
    const fixed = fixedHopCount(oldPath, legs, started);
    const kept = oldPath.slice(0, fixed + 1);
    if (kept.some((locationId, index) => newPath[index] !== locationId)) {
      throw new ConflictException(
        `The first ${fixed + 1} points of ${root.code} have started and cannot change; ` +
          'docks can only be added, moved or removed after them',
      );
    }

    await this.shipmentModel
      .updateOne(
        { id: root.id, parentId: null, deletedAt: null },
        { $set: { deliveryInfos: newPoints(points, newPath, fixed) } },
        { runValidators: true },
      )
      .exec();
    await this.shipmentsService.syncLegsToPath(root.id, docks.length > 0);
    return this.shipmentsService.findView(root.id);
  }

  /** Every dock must exist (`404`) and be an ACTIVE `CROSS_DOCK` (`409`). */
  private async assertDocks(docks: string[]): Promise<void> {
    const found = await this.locationsService.findByIds(docks);
    for (const dockId of docks) {
      const location = found.find((candidate) => candidate.id === dockId);
      if (!location) {
        throw new NotFoundException(`Location ${dockId} not found`);
      }
      if (
        location.type !== LocationType.CROSS_DOCK ||
        location.status !== LocationStatus.ACTIVE
      ) {
        throw new ConflictException(
          `${location.name} is not an ACTIVE cross-dock; only cross-docks can be added between the stores`,
        );
      }
    }
  }
}

/**
 * The new delivery infos. The points inside the fixed part and the two ends keep what they
 * had (status, actual window); a new dock is a `TRANSIT` point with an empty appointment.
 */
function newPoints(
  old: DeliveryInfo[],
  path: string[],
  fixedHops: number,
): DeliveryInfo[] {
  return path.map((locationId, index) => {
    const isEnd = index === 0 || index === path.length - 1;
    const previous = isEnd
      ? old[index === 0 ? 0 : old.length - 1]
      : index <= fixedHops
        ? old[index]
        : undefined;
    if (previous) {
      return { ...previous, sequence: index + 1 };
    }
    return {
      sequence: index + 1,
      locationId,
      type: DeliveryPointType.TRANSIT,
      status: DeliveryPointStatus.PENDING,
      appointment: { from: null, to: null },
      actualWindow: { from: null, to: null },
    };
  });
}
