import { Shipment } from './schemas/shipment.schema';

/** The Location ids of a shipment's delivery infos, in sequence order. */
export function pathLocationIds(
  shipment: Pick<Shipment, 'deliveryInfos'>,
): string[] {
  return [...shipment.deliveryInfos]
    .sort((left, right) => left.sequence - right.sequence)
    .map((info) => info.locationId);
}

/**
 * How many hops at the start of a booking's path are fixed: up to and including the
 * last leg that has started. A leg is matched to its hop by its two ends. The first
 * `fixedHops + 1` points of the path cannot change (docs/business-workflows.md §5).
 */
export function fixedHopCount(
  path: readonly string[],
  legs: readonly Pick<Shipment, 'id' | 'deliveryInfos'>[],
  started: ReadonlySet<string>,
): number {
  let fixed = 0;
  for (const leg of legs) {
    if (!started.has(leg.id)) {
      continue;
    }
    const [from, to] = pathLocationIds(leg);
    for (let hop = 0; hop < path.length - 1; hop += 1) {
      if (path[hop] === from && path[hop + 1] === to) {
        fixed = Math.max(fixed, hop + 1);
      }
    }
  }
  return fixed;
}
