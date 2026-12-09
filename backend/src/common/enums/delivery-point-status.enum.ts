/**
 * Processing state of a point: Shipment `deliveryInfos` and Route `stops`. `FAILED` is set
 * only on a route stop, by the operator; shipment points never have it.
 */
export enum DeliveryPointStatus {
  PENDING = 'PENDING',
  ARRIVED = 'ARRIVED',
  PROCESSING = 'PROCESSING',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
}
