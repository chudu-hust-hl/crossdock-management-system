/*
 * Response bodies of the backend API, as described by its `*Response` classes and
 * Swagger (/docs). Every `id` and reference is a ULID string, never a MongoDB `_id`.
 * Dates arrive as ISO 8601 strings.
 */

/** One page of a list endpoint (`PageResponse`). */
export interface Page<T> {
  items: T[];
  page: number;
  limit: number;
  /** Number of matching records on all pages. */
  total: number;
}

export const LOCATION_TYPES = ['WAREHOUSE', 'CROSS_DOCK', 'STORE', 'CUSTOMER'] as const;
export type LocationType = (typeof LOCATION_TYPES)[number];

export const LOCATION_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
export type LocationStatus = (typeof LOCATION_STATUSES)[number];

export interface Address {
  addressLine1: string;
  addressLine2?: string;
  ward?: string;
  district?: string;
  city?: string;
  province?: string;
  postalCode: string;
  country?: string;
}

/** `LocationResponse` */
export interface Location {
  id: string;
  name: string;
  type: LocationType;
  address: Address;
  contactName?: string;
  contactPhone?: string;
  status: LocationStatus;
  metadata?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export const SHIPMENT_STATUSES = [
  'CREATED',
  'IN_TRANSIT',
  'AT_DOCK',
  'DELIVERED',
  'CANCELLED',
  'EXCEPTION',
] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

export interface TimeWindow {
  from: string | null;
  to: string | null;
}

/** `DeliveryInfoResponse` */
export interface DeliveryInfo {
  sequence: number;
  locationId: string;
  type: 'PICKUP' | 'TRANSIT' | 'DROPOFF';
  appointment: TimeWindow;
  actualWindow: TimeWindow;
  status: 'PENDING' | 'ARRIVED' | 'PROCESSING' | 'COMPLETED' | 'SKIPPED';
  metadata?: Record<string, unknown>;
}

export const ITEM_UNITS = ['BOX', 'PALLET', 'KEG', 'BAG'] as const;
export type ItemUnit = (typeof ITEM_UNITS)[number];

export const WEIGHT_UNITS = ['KG', 'LB'] as const;
export type WeightUnit = (typeof WEIGHT_UNITS)[number];

export const DIMENSION_UNITS = ['CM', 'IN'] as const;
export type DimensionUnit = (typeof DIMENSION_UNITS)[number];

export interface Dimensions {
  length: number;
  width: number;
  height: number;
  unit: DimensionUnit;
}

/** `ShipmentResponse` */
export interface Shipment {
  id: string;
  code: string;
  /** `null` for a root shipment (a booking); the root's ULID for a segment (leg). */
  parentId: string | null;
  /** Child shipment ULIDs, in path order. Empty until they exist. */
  childrenIds: string[];
  customerName?: string;
  /** Whole VND. */
  cost?: number;
  deliveryInfos: DeliveryInfo[];
  status: ShipmentStatus;
  metadata?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

/** `ShipmentEndResponse`: a store at one end. A missing Location keeps only its id. */
export interface ShipmentEnd {
  id: string;
  name: string | null;
  type: LocationType | null;
  province: string | null;
}

/** `ShipmentSummaryResponse`: one row of `GET /shipments`. */
export interface ShipmentSummary {
  id: string;
  code: string;
  status: ShipmentStatus;
  customerName?: string;
  /** Whole VND. */
  cost?: number;
  createdAt: string;
  /** The PICKUP store; `null` for a leg without one. */
  origin: ShipmentEnd | null;
  /** The DROPOFF store; `null` for a leg without one. */
  destination: ShipmentEnd | null;
  pickupAppointment: TimeWindow;
  dropoffAppointment: TimeWindow;
  /** In item code order. */
  items: {
    id: string;
    itemCode: string;
    itemUnit: ItemUnit;
    weight?: number;
    weightUnit?: WeightUnit;
  }[];
  /** At least one TRANSIT point. */
  routed: boolean;
}

/** `ItemResponse` */
export interface Item {
  id: string;
  itemCode: string;
  /** Null until the first inbound assigns one. */
  barcode: string | null;
  description?: string;
  itemUnit: ItemUnit;
  weight?: number;
  weightUnit?: WeightUnit;
  dimensions?: Dimensions;
  status: 'CREATED' | 'IN_TRANSIT' | 'AT_DOCK' | 'DELIVERED' | 'EXCEPTION';
  currentLocationId?: string;
  /** The booking (root shipment) the item belongs to. */
  shipmentId: string;
  /** The leg carrying the item; only set while it is IN_TRANSIT. */
  currentLegId?: string;
}

export const ROUTE_STATUSES = ['PLANNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'] as const;
export type RouteStatus = (typeof ROUTE_STATUSES)[number];

export const ROUTE_SLOTS = ['MORNING', 'EVENING'] as const;
export type RouteSlot = (typeof ROUTE_SLOTS)[number];

/** `RouteEndResponse`: one end of a route in a list. A missing Location keeps only its id. */
export interface RouteEnd {
  id: string;
  name: string | null;
  type: LocationType | null;
  province: string | null;
}

export const DOCK_DIRECTIONS = ['inbound', 'outbound'] as const;
export type DockDirection = (typeof DOCK_DIRECTIONS)[number];

/** `DockRouteEndResponse`: the stop that is not this dock. */
export interface DockRouteEnd {
  id: string;
  name: string | null;
  province: string | null;
}

/** `DockRouteResponse`: one row of `GET /docks/:locationId/routes`. */
export interface DockRoute {
  id: string;
  routeNumber: string;
  status: RouteStatus;
  /** Set with `slot` on a dock–dock route; absent on a dedicated route. */
  serviceDate?: string;
  slot?: RouteSlot;
  appointment: TimeWindow;
  shipmentCount: number;
  otherEnd: DockRouteEnd;
  /** `2` inbound, `1` outbound. */
  stopSequence: number;
  stopStatus: DeliveryInfo['status'];
  pendingTaskCount: number;
}

export const DOCK_TASK_TYPES = [
  'SCAN_INBOUND',
  'SCAN_OUTBOUND',
  'PHOTO',
  'INSPECTION',
  'EXCEPTION',
] as const;

export type DockTaskType = (typeof DOCK_TASK_TYPES)[number];

/** One row of `GET /dock-tasks`. The waiting table shows these fields. */
export interface DockTaskRow {
  id: string;
  type: DockTaskType;
  status: 'PENDING' | 'COMPLETED';
  itemId: string;
  itemCode: string | null;
  barcode: string | null;
  shipmentCode: string | null;
  description: string | null;
  itemUnit: string | null;
  weight: number | null;
  weightUnit: string | null;
}

/** `DockTaskResponse`: the fields the work page reads. */
export interface DockTask {
  id: string;
  taskNumber: string;
  type: DockTaskType;
  status: 'PENDING' | 'COMPLETED';
  itemId: string;
  routeId: string;
  locationId: string;
  metadata?: { podPath?: string; reason?: string };
}

/**
 * `DockActionResponse`: the answer of every dock action. `pendingTasks` is always
 * empty: a queue creates the next scan and photo tasks after the action is done.
 */
export interface DockActionResult {
  completedTasks: DockTask[];
  pendingTasks: DockTask[];
}

/** Body of `POST /dock-tasks/barcode`: the pending scan-in task of the item. */
export interface AssignBarcodeRequest {
  taskId: string;
}

/** Answer of `POST /dock-tasks/barcode`. */
export interface AssignBarcodeResult {
  barcode: string;
}

/** Body of `POST /dock-tasks/missing`. */
export interface MarkMissingRequest {
  routeId: string;
  locationId: string;
  itemId: string;
  note: string;
}

/** Body of `POST /dock-tasks/scan`: the scan task and the barcode read for it. */
export interface ScanRequest {
  taskId: string;
  barcode: string;
}

/** Text field of `POST /dock-tasks/photo`: the PHOTO task. The photo itself is a JPEG `Blob`. */
export interface PhotoRequest {
  taskId: string;
}

/** `RouteSummaryResponse`: one row of `GET /routes`. */
export interface RouteSummary {
  id: string;
  routeNumber: string;
  status: RouteStatus;
  driverName: string;
  vehiclePlate: string;
  /** Set with `slot` on a dock–dock route; absent on a dedicated route. */
  serviceDate?: string;
  slot?: RouteSlot;
  appointment: TimeWindow;
  shipmentCount: number;
  /** Stop 1. */
  from: RouteEnd;
  /** Stop 2. */
  to: RouteEnd;
}

/** `RouteLocationResponse`: one stop's Location on `GET /routes/:id`. */
export interface RouteLocation {
  id: string;
  name: string;
  type: LocationType;
  address: Address;
}

/** `RouteShipmentResponse`: one child shipment on `GET /routes/:id`. */
export interface RouteShipment {
  id: string;
  code: string;
  status: ShipmentStatus;
  parentId: string | null;
  customerName: string | null;
  itemCount: number;
  /** The booking's final destination store. */
  lastStop?: { id: string; name: string; address: Address } | null;
}

/** `RouteViewResponse`: `GET /routes/:id` and the answer of the move. */
export interface RouteView {
  route: Route;
  /** The two stop Locations, in stop order. A missing one is omitted. */
  locations: RouteLocation[];
  /** In `route.shipmentIds` order. A missing shipment is omitted. */
  shipments: RouteShipment[];
}

/** `RouteCandidateResponse`: a CREATED child that may be moved onto the route. */
export interface RouteCandidate {
  id: string;
  code: string;
  parentCode: string | null;
  customerName: string | null;
  itemCount: number;
}

/** `RouteStopResponse` */
export interface RouteStop {
  sequence: number;
  locationId: string;
  type: DeliveryInfo['type'];
  shipmentIds: string[];
  appointment: TimeWindow;
  actualWindow: TimeWindow;
  status: DeliveryInfo['status'];
}

/** `RouteResponse`. `items` is the snapshot taken when the leg was assigned. */
export interface Route {
  id: string;
  routeNumber: string;
  status: RouteStatus;
  driverName: string;
  vehiclePlate: string;
  /** Set with `slot` on a dock–dock route; absent on a dedicated route. */
  serviceDate?: string;
  slot?: RouteSlot;
  appointment: TimeWindow;
  fromLocationId: string;
  toLocationId: string;
  shipmentIds: string[];
  stops: RouteStop[];
  items: {
    itemId: string;
    shipmentId: string;
    itemCode: string;
    barcode: string | null;
    description?: string | null;
    itemUnit?: string | null;
    weight?: number | null;
    weightUnit?: string | null;
  }[];
}

/** `ShipmentViewResponse`: `GET /shipments/:id/view` and the answer of two PUTs. */
export interface ShipmentView {
  shipment: Shipment;
  /** Every Location the booking and its legs reference; match by `id`. */
  locations: Location[];
  /** In item code order. */
  items: Item[];
  /** In `childrenIds` order. */
  children: Shipment[];
  routes: Route[];
}

/** Body of `PUT /shipments/:id/appointments`. Dates are ISO 8601 strings. */
export interface AppointmentsUpdate {
  pickup: { from: string; to: string };
  dropoff: { from: string; to: string };
}

/** `BookingBatchResponse` from `GET /shipments/book/imports/:id`. */
export interface BookingBatch {
  id: string;
  customerName: string;
  uploadedBy: string;
  status: 'PENDING' | 'FINISHED';
  rows: BookingBatchRow[];
}

/** One Excel data row. `PENDING`, the shipment code when `BOOKED`, or `error` when `FAILED`. */
export interface BookingBatchRow {
  rowNumber: number;
  status: 'PENDING' | 'BOOKED' | 'FAILED';
  shipmentId?: string;
  shipmentCode?: string;
  error?: string;
  planStatus?: 'PENDING' | 'PLANNED' | 'FAILED';
  planError?: string;
}

export type UserRole = 'SYS_ADMIN' | 'ADMIN' | 'DOCK_MANAGER' | 'DOCK_OPERATOR';

/** `UserResponse`; never contains the password hash. */
export interface User {
  id: string;
  fullName: string;
  email: string;
  roles: UserRole[];
  status: 'ACTIVE' | 'INACTIVE';
  lastLoginAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** `LoginResponse`: the answer of `POST /auth/login`. */
export interface LoginResponse {
  accessToken: string;
  tokenType: 'Bearer';
  /** Seconds until the token expires. */
  expiresIn: number;
  user: User;
}

/** Body of `PUT /shipments/:id/items/:itemId`; `description: null` removes it. */
export interface ItemUpdate {
  description: string | null;
  itemUnit: ItemUnit;
  weight: number;
  weightUnit: WeightUnit;
  dimensions?: Dimensions;
}
