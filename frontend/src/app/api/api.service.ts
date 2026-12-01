import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';
import {
  AppointmentsUpdate,
  ItemUpdate,
  AssignBarcodeRequest,
  AssignBarcodeResult,
  DockActionResult,
  MarkMissingRequest,
  PhotoActionResult,
  DockRoute,
  DockTaskRow,
  Location,
  LoginResponse,
  Page,
  PhotoRequest,
  RouteCandidate,
  RouteSummary,
  RouteView,
  ScanRequest,
  BookingBatch,
  Shipment,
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

  getShipment(id: string): Observable<Shipment> {
    return this.http.get<Shipment>(this.shipmentUrl(id));
  }

  getShipmentView(id: string): Observable<ShipmentView> {
    return this.http.get<ShipmentView>(`${this.shipmentUrl(id)}/view`);
  }

  updateCustomer(id: string, customerName: string): Observable<Shipment> {
    return this.http.put<Shipment>(this.shipmentUrl(id), { customerName });
  }

  updateAppointments(id: string, body: AppointmentsUpdate): Observable<ShipmentView> {
    return this.http.put<ShipmentView>(`${this.shipmentUrl(id)}/appointments`, body);
  }

  getRoutes(query: ListQuery): Observable<Page<RouteSummary>> {
    return this.http.get<Page<RouteSummary>>(`${this.baseUrl}/routes`, {
      params: toHttpParams(query),
    });
  }

  getRoute(id: string): Observable<RouteView> {
    return this.http.get<RouteView>(this.routeUrl(id));
  }

  getRouteCandidates(id: string): Observable<RouteCandidate[]> {
    return this.http.get<RouteCandidate[]>(`${this.routeUrl(id)}/candidates`);
  }

  /** Inbound or outbound routes at one cross-dock. `query.direction` is required. */
  getDockRoutes(locationId: string, query: ListQuery): Observable<Page<DockRoute>> {
    return this.http.get<Page<DockRoute>>(
      `${this.baseUrl}/docks/${encodeURIComponent(locationId)}/routes`,
      { params: toHttpParams(query) },
    );
  }

  /** PENDING dock tasks of one route at one dock, unless `query.status` says otherwise. */
  getDockTasks(query: ListQuery): Observable<DockTaskRow[]> {
    return this.http.get<DockTaskRow[]>(`${this.baseUrl}/dock-tasks`, {
      params: toHttpParams(query),
    });
  }

  /** Assigns a barcode on the first inbound, or returns the one the item already has. */
  assignBarcode(body: AssignBarcodeRequest): Observable<AssignBarcodeResult> {
    return this.http.post<AssignBarcodeResult>(`${this.baseUrl}/dock-tasks/barcode`, body);
  }

  /** Matches one barcode. The task stays PENDING; the photo commits it. */
  scan(body: ScanRequest): Observable<DockActionResult> {
    return this.http.post<DockActionResult>(`${this.baseUrl}/dock-tasks/scan`, body);
  }

  /** Marks one item missing. A photo is not required. */
  markMissing(body: MarkMissingRequest): Observable<DockActionResult> {
    return this.http.post<DockActionResult>(`${this.baseUrl}/dock-tasks/missing`, body);
  }

  /** Confirms the truck took the goods at the store. The answer is not the route. */
  confirmPickup(routeId: string): Observable<DockActionResult> {
    return this.http.post<DockActionResult>(`${this.baseUrl}/dock-tasks/pickup`, { routeId });
  }

  /** Confirms the goods were handed over at the store. The answer is not the route. */
  confirmDelivery(routeId: string): Observable<DockActionResult> {
    return this.http.post<DockActionResult>(`${this.baseUrl}/dock-tasks/delivery`, { routeId });
  }

  /** The first photo commits the scan. A later photo only adds another PHOTO task. */
  addPhoto(fields: PhotoRequest, photo: Blob): Observable<PhotoActionResult> {
    const form = new FormData();
    form.append('routeId', fields.routeId);
    form.append('locationId', fields.locationId);
    form.append('scanTaskId', fields.scanTaskId);
    form.append('photo', photo, 'photo.jpg');
    return this.http.post<PhotoActionResult>(`${this.baseUrl}/dock-tasks/photo`, form);
  }

  /** Moves these child shipments onto the route. The answer is the route view. */
  addRouteShipments(id: string, shipmentIds: string[]): Observable<RouteView> {
    return this.http.post<RouteView>(`${this.routeUrl(id)}/shipments`, { shipmentIds });
  }

  updateItem(id: string, itemId: string, body: ItemUpdate): Observable<ShipmentView> {
    return this.http.put<ShipmentView>(
      `${this.shipmentUrl(id)}/items/${encodeURIComponent(itemId)}`,
      body,
    );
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
  return `${error.status}: ${message ?? error.statusText}`;
}
