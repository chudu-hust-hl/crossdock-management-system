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
  'COMPLETED',
  'CANCELLED',
  'EXCEPTION',
] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

export interface TimeWindow {
  from: string | null;
  to: string | null;
}

/**
 * `statusChangeLog`: one object per status reached, oldest first. The key is the status
 * in camelCase, e.g. `{ atDock: { when: '2026-12-09T08:00:00.000Z' } }`.
 */
export type StatusChangeLog = Record<string, { when: string }>[];

/** Status of a route stop (and of a shipment delivery point, which never is `FAILED`). */
export type PointStatus = 'PENDING' | 'ARRIVED' | 'PROCESSING' | 'COMPLETED' | 'FAILED';

/** `DeliveryInfoResponse` */
export interface DeliveryInfo {
  sequence: number;
  locationId: string;
  type: 'PICKUP' | 'TRANSIT' | 'DROPOFF';
  appointment: TimeWindow;
  actualWindow: TimeWindow;
  status: PointStatus;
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
  statusChangeLog: StatusChangeLog;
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

/** Type of a route stop: the goods are loaded (`PICKUP`) or unloaded (`DROPOFF`) there. */
export type StopType = 'PICKUP' | 'DROPOFF';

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
  /** `reason: 'MISSING'` marks a task closed by "mark missing"; `foundAt` marks a resolved EXCEPTION task. */
  metadata?: { reason?: string; foundAt?: string };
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

/** Body of `POST /dock-tasks/found`: the item marked missing at this stop is back at the dock. */
export interface FoundItemRequest {
  routeId: string;
  locationId: string;
  itemId: string;
  note?: string;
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

/** `RouteStopSummaryResponse`: one stop of a route in a list. */
export interface RouteStopSummary {
  sequence: number;
  type: StopType;
  locationId: string;
  /** Null when the Location is missing. */
  locationName: string | null;
  locationType: LocationType | null;
  province: string | null;
  status: PointStatus;
  /** PENDING dock tasks of the route at this Location (shared by a PICKUP and a DROPOFF stop there). */
  pendingTaskCount: number;
}

/** `RouteSummaryResponse`: one row of `GET /routes`. */
export interface RouteSummary {
  id: string;
  routeNumber: string;
  status: RouteStatus;
  driverName: string;
  vehiclePlate: string;
  appointment: TimeWindow;
  shipmentCount: number;
  /** In `sequence` order; the first is where the route starts. */
  stops: RouteStopSummary[];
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

/** `RouteViewResponse`: `GET /routes/:id` and the answer of `PUT /routes/:id`. */
export interface RouteView {
  route: Route;
  /** The Locations of the stops, in stop order, each once. A missing one is omitted. */
  locations: RouteLocation[];
  /** In `route.shipmentIds` order. A missing shipment is omitted. */
  shipments: RouteShipment[];
  /** Timing problems that block nothing. */
  warnings: string[];
}

/** A stop is identified by its Location and type. */
export interface StopRef {
  type: StopType;
  locationId: string;
}

/**
 * Body of `PUT /routes/:id`. Every field is optional but at least one is required;
 * the route must be `PLANNED` except for `failStops`.
 */
export interface RouteUpdate {
  /** Codes of the legs to put on the route, e.g. `S-0017-1226`. */
  addShipmentCodes?: string[];
  removeShipmentIds?: string[];
  /** All stops of the route after the changes, in the new order. */
  stopOrder?: StopRef[];
  /** Stops the operator marks `FAILED`. */
  failStops?: StopRef[];
}

/** Body of `POST /dock-tasks/confirm`: the pickup or the delivery at one store stop. */
export interface ConfirmStopRequest extends StopRef {
  routeId: string;
}

/** `RouteStopResponse` */
export interface RouteStop {
  sequence: number;
  locationId: string;
  type: StopType;
  shipmentIds: string[];
  appointment: TimeWindow;
  actualWindow: TimeWindow;
  status: PointStatus;
  statusChangeLog: StatusChangeLog;
}

/** `RouteResponse`. `items` are the rows of the route with their item data. */
export interface Route {
  id: string;
  routeNumber: string;
  status: RouteStatus;
  driverName: string;
  vehiclePlate: string;
  appointment: TimeWindow;
  statusChangeLog: StatusChangeLog;
  shipmentIds: string[];
  /** In `sequence` order. */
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

/** `ShipmentViewResponse`: `GET /shipments/:id` and the answer of two PUTs. */
export interface ShipmentView {
  shipment: Shipment;
  /** Every Location the booking and its legs reference; match by `id`. */
  locations: Location[];
  /** In item code order. */
  items: Item[];
  /** In `childrenIds` order. */
  children: Shipment[];
  routes: Route[];
  /** How many points at the start of the path have started and cannot change; at least 1. */
  lockedPoints: number;
}

/**
 * Body of `PUT /shipments/:id`. Every field is optional but at least one is required;
 * `pickup` and `dropoff` go together. Dates are ISO 8601 strings.
 */
export interface ShipmentUpdate {
  customerName?: string;
  pickup?: { from: string; to: string };
  dropoff?: { from: string; to: string };
  items?: (ItemUpdate & { itemId: string })[];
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

export const USER_ROLES = ['SYS_ADMIN', 'ADMIN', 'DOCK_MANAGER', 'DOCK_OPERATOR'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const USER_STATUSES = ['ACTIVE', 'INACTIVE', 'LOCKED'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

/** `UserResponse`; never contains the password hash. */
export interface User {
  id: string;
  fullName: string;
  email: string;
  roles: UserRole[];
  status: UserStatus;
  /** The docks (CROSS_DOCK locations) a dock manager or operator works at. */
  locationIds: string[];
  lastLoginAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** Body of `POST /users`. */
export interface CreateUserRequest {
  fullName: string;
  email: string;
  password: string;
  roles: UserRole[];
  locationIds: string[];
}

/** Body of `PUT /users/:id`; only the fields that are sent change. */
export interface UpdateUserRequest {
  fullName?: string;
  email?: string;
  password?: string;
  roles?: UserRole[];
  status?: UserStatus;
  locationIds?: string[];
}

/** `LoginResponse`: the answer of `POST /auth/login`. */
export interface LoginResponse {
  accessToken: string;
  tokenType: 'Bearer';
  /** Seconds until the token expires. */
  expiresIn: number;
  user: User;
}

/** One item correction inside `ShipmentUpdate`; `description: null` removes it. */
export interface ItemUpdate {
  description: string | null;
  itemUnit: ItemUnit;
  weight: number;
  weightUnit: WeightUnit;
  dimensions?: Dimensions;
}

export const ITEM_EVENT_TYPES = [
  'PICKED_UP',
  'SCANNED_IN',
  'SCANNED_OUT',
  'PHOTO',
  'MISSING',
  'FOUND',
  'DELIVERED',
] as const;
export type ItemEventType = (typeof ITEM_EVENT_TYPES)[number];

/** A place as the item page names it. */
export interface PlaceRef {
  id: string;
  name: string;
}

/** `ItemHistoryResponse`: one item, the legs that carry it, and what happened to it. */
export interface ItemHistory {
  item: {
    id: string;
    itemCode: string;
    barcode: string | null;
    description: string | null;
    itemUnit: string;
    weight: number | null;
    weightUnit: string | null;
    status: 'CREATED' | 'IN_TRANSIT' | 'AT_DOCK' | 'DELIVERED' | 'EXCEPTION';
    currentLocation: PlaceRef | null;
    currentLegId: string | null;
    shipmentId: string;
    shipmentCode: string;
  };
  legs: {
    id: string;
    code: string;
    status: string;
    routeId: string | null;
    routeNumber: string | null;
    from: PlaceRef;
    to: PlaceRef;
  }[];
  events: {
    at: string;
    type: ItemEventType;
    location: PlaceRef | null;
    routeId: string;
    routeNumber: string;
    legCode: string | null;
    performedBy: { id: string; name: string | null } | null;
    note: string | null;
  }[];
}

/** `ShipmentEndpointDto`: a store and the appointment window at one end of a booking. */
export interface BookingEndpoint {
  location: {
    name: string;
    contactName: string;
    address: { addressLine1: string; province?: string; postalCode: string };
  };
  appointment: { from: string; to: string };
}

/** `CreateShipmentDto`: the body of `POST /shipments/book`. */
export interface BookShipmentRequest {
  customerName: string;
  pickup: BookingEndpoint;
  dropoff: BookingEndpoint;
  items: {
    description?: string;
    itemUnit: ItemUnit;
    weight: number;
    weightUnit: WeightUnit;
  }[];
}

/** `GET /dock-tasks/stats`: three views of one dock over the last `days` UTC days. */
export interface DockStats {
  locationId: string;
  days: number;
  /** One entry per UTC day, oldest first, zeros included. */
  daily: { date: string; scannedIn: number; scannedOut: number }[];
  /** Minutes from PROCESSING to COMPLETED of the stops completed in the period. */
  handling: { stops: number; averageMinutes: number | null; longestMinutes: number | null };
  losses: { missing: number; found: number; stillMissing: number };
}
