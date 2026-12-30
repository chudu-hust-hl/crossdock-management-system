import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';
import {
  AssignBarcodeRequest,
  AssignBarcodeResult,
  CreateUserRequest,
  ConfirmStopRequest,
  DockActionResult,
  MarkMissingRequest,
  DockStats,
  DockTaskRow,
  FoundItemRequest,
  ItemHistory,
  Location,
  LoginResponse,
  Page,
  UpdateUserRequest,
  User,
  PhotoRequest,
  RouteSummary,
  RouteUpdate,
  RouteView,
  ScanRequest,
  BookingBatch,
  BookShipmentRequest,
  Shipment,
  ShipmentUpdate,
  ShipmentSummary,
  ShipmentView,
} from './api.models';

/** Query parameters of a list endpoint; empty values are not sent. */
export type ListQuery = Record<string, string | number | undefined>;

/** The only class that talks to the backend; it uses the one app-wide `HttpClient`. */
@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = environment.apiBaseUrl;

  login(email: string, password: string): Observable<LoginResponse> {
    return this.http.post<LoginResponse>(`${this.baseUrl}/auth/login`, { email, password });
  }

  /** The logged-in user, read fresh from the database (roles and docks may have changed). */
  getMe(): Observable<User> {
    return this.http.get<User>(`${this.baseUrl}/auth/me`);
  }

  getUsers(query: ListQuery): Observable<Page<User>> {
    return this.http.get<Page<User>>(`${this.baseUrl}/users`, { params: toHttpParams(query) });
  }

  getUser(id: string): Observable<User> {
    return this.http.get<User>(`${this.baseUrl}/users/${encodeURIComponent(id)}`);
  }

  createUser(body: CreateUserRequest): Observable<User> {
    return this.http.post<User>(`${this.baseUrl}/users`, body);
  }

  updateUser(id: string, body: UpdateUserRequest): Observable<User> {
    return this.http.put<User>(`${this.baseUrl}/users/${encodeURIComponent(id)}`, body);
  }

  getLocations(query: ListQuery): Observable<Page<Location>> {
    return this.http.get<Page<Location>>(`${this.baseUrl}/locations`, {
      params: toHttpParams(query),
    });
  }

  getLocation(id: string): Observable<Location> {
    return this.http.get<Location>(`${this.baseUrl}/locations/${encodeURIComponent(id)}`);
  }

  getShipments(query: ListQuery): Observable<Page<ShipmentSummary>> {
    return this.http.get<Page<ShipmentSummary>>(`${this.baseUrl}/shipments`, {
      params: toHttpParams(query),
    });
  }

  downloadBookingTemplate(): Observable<Blob> {
    return this.http.get(`${this.baseUrl}/shipments/book/template`, { responseType: 'blob' });
  }

  bookShipment(body: BookShipmentRequest): Observable<Shipment> {
    return this.http.post<Shipment>(`${this.baseUrl}/shipments/book`, body);
  }

  importBookings(file: File): Observable<{ id: string }> {
    const body = new FormData();
    body.set('file', file);
    return this.http.post<{ id: string }>(`${this.baseUrl}/shipments/book/import`, body);
  }

  getBookingBatch(id: string): Observable<BookingBatch> {
    return this.http.get<BookingBatch>(
      `${this.baseUrl}/shipments/book/imports/${encodeURIComponent(id)}`,
    );
  }

  getShipmentView(id: string): Observable<ShipmentView> {
    return this.http.get<ShipmentView>(this.shipmentUrl(id));
  }

  /** Edits customer, appointments and/or items in one call. The answer is the booking view. */
  updateShipment(id: string, body: ShipmentUpdate): Observable<ShipmentView> {
    return this.http.put<ShipmentView>(this.shipmentUrl(id), body);
  }

  /** Sets the cross-docks between the two stores, in order. The answer is the booking view. */
  updateShipmentPath(id: string, dockLocationIds: string[]): Observable<ShipmentView> {
    return this.http.put<ShipmentView>(`${this.shipmentUrl(id)}/path`, { dockLocationIds });
  }

  getRoutes(query: ListQuery): Observable<Page<RouteSummary>> {
    return this.http.get<Page<RouteSummary>>(`${this.baseUrl}/routes`, {
      params: toHttpParams(query),
    });
  }

  getRoute(id: string): Observable<RouteView> {
    return this.http.get<RouteView>(this.routeUrl(id));
  }

  /** Every task (scan, PHOTO and EXCEPTION, PENDING and COMPLETED) of one route at one dock. */
  getDockTasks(query: { locationId: string; routeId: string }): Observable<DockTaskRow[]> {
    return this.http.get<DockTaskRow[]>(`${this.baseUrl}/dock-tasks`, {
      params: toHttpParams(query),
    });
  }

  /** The numbers of one dock over the last `days` days (managers and admins only). */
  getDockStats(query: { locationId: string; days: number }): Observable<DockStats> {
    return this.http.get<DockStats>(`${this.baseUrl}/dock-tasks/stats`, {
      params: toHttpParams(query),
    });
  }

  /** Assigns a barcode on the first inbound, or returns the one the item already has. */
  assignBarcode(body: AssignBarcodeRequest): Observable<AssignBarcodeResult> {
    return this.http.post<AssignBarcodeResult>(`${this.baseUrl}/dock-tasks/barcode`, body);
  }

  /** Completes one scan task if the barcode is the one of its item. The photo task is separate. */
  scan(body: ScanRequest): Observable<DockActionResult> {
    return this.http.post<DockActionResult>(`${this.baseUrl}/dock-tasks/scan`, body);
  }

  /** Marks one item missing. A photo is not required. */
  markMissing(body: MarkMissingRequest): Observable<DockActionResult> {
    return this.http.post<DockActionResult>(`${this.baseUrl}/dock-tasks/missing`, body);
  }

  /** The item marked missing at this stop was found again: it is back at the dock. */
  foundItem(body: FoundItemRequest): Observable<DockActionResult> {
    return this.http.post<DockActionResult>(`${this.baseUrl}/dock-tasks/found`, body);
  }

  /** One item with its legs and its timeline. */
  getItemHistory(itemId: string): Observable<ItemHistory> {
    return this.http.get<ItemHistory>(`${this.baseUrl}/dock-tasks/history`, {
      params: { itemId },
    });
  }

  /**
   * Confirms one store stop of a route: the pickup (PICKUP stop) or the delivery (DROPOFF
   * stop). The answer is not the route.
   */
  confirmStop(body: ConfirmStopRequest): Observable<DockActionResult> {
    return this.http.post<DockActionResult>(`${this.baseUrl}/dock-tasks/confirm`, body);
  }

  /** The stored picture of a COMPLETED PHOTO task, to look at again. */
  photo(taskId: string): Observable<Blob> {
    return this.http.get(`${this.baseUrl}/dock-tasks/${taskId}/photo`, { responseType: 'blob' });
  }

  /** Completes one PHOTO task. The item changes once its scan task is also done. */
  addPhoto(fields: PhotoRequest, photo: Blob): Observable<DockActionResult> {
    const form = new FormData();
    form.append('taskId', fields.taskId);
    form.append('photo', photo, 'photo.jpg');
    return this.http.post<DockActionResult>(`${this.baseUrl}/dock-tasks/photo`, form);
  }

  /**
   * Puts legs on the route, takes legs off it, reorders its stops and/or marks stops
   * failed, in one call. The answer is the route view.
   */
  updateRoute(id: string, body: RouteUpdate): Observable<RouteView> {
    return this.http.put<RouteView>(this.routeUrl(id), body);
  }

  private shipmentUrl(id: string): string {
    return `${this.baseUrl}/shipments/${encodeURIComponent(id)}`;
  }

  private routeUrl(id: string): string {
    return `${this.baseUrl}/routes/${encodeURIComponent(id)}`;
  }
}

function toHttpParams(query: ListQuery): HttpParams {
  let params = new HttpParams();
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') {
      params = params.set(name, value);
    }
  }
  return params;
}

/**
 * The text to show for a failed request. Nest's error body is
 * `{ statusCode, message, error }`, where `message` is a string or, for
 * validation errors, a list of strings.
 */
export function errorMessage(error: unknown): string {
  if (!(error instanceof HttpErrorResponse)) {
    return 'Unexpected error.';
  }
  if (error.status === 0) {
    return `Cannot reach the API at ${environment.apiBaseUrl}.`;
  }
  const body = error.error as { message?: string | string[] } | null;
  const message = Array.isArray(body?.message) ? body.message.join('; ') : body?.message;
  if (error.status === 403) {
    return `403: ${message ?? 'You do not have permission to do this.'}`;
  }
  return `${error.status}: ${message ?? error.statusText}`;
}
