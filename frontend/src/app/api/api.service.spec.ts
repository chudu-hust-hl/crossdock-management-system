import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, toArray } from 'rxjs';
import { environment } from '../../environments/environment';
import { ApiService, errorMessage } from './api.service';
import { ItemUpdate } from './api.models';
import { load } from './load-state';

const ULID = '01M5HJ2FXJ9RYWMT6YT7YX9KH7';

describe('ApiService', () => {
  let api: ApiService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(ApiService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('lists with the given query and leaves out empty filters', () => {
    api.getShipments({ page: 2, limit: 20, status: 'CREATED', code: '' }).subscribe();

    const request = http.expectOne((req) => req.url === `${environment.apiBaseUrl}/shipments`);
    expect(request.request.method).toBe('GET');
    expect(request.request.params.toString()).toBe('page=2&limit=20&status=CREATED');
    request.flush({ items: [], page: 2, limit: 20, total: 0 });
  });

  it('reads one record by its ULID', () => {
    api.getLocation(ULID).subscribe();

    http.expectOne(`${environment.apiBaseUrl}/locations/${ULID}`).flush({ id: ULID });
  });

  it('reads the booking view', () => {
    api.getShipmentView(ULID).subscribe();

    const request = http.expectOne(`${environment.apiBaseUrl}/shipments/${ULID}`);
    expect(request.request.method).toBe('GET');
    request.flush({});
  });

  it('sends booking corrections with PUT /shipments/:id', () => {
    const itemId = '01M5HM0P9Q8R7S6T5V4W3X2Y1Z';
    const windows = {
      pickup: { from: '2026-11-10T01:00:00.000Z', to: '2026-11-10T03:00:00.000Z' },
      dropoff: { from: '2026-11-12T06:00:00.000Z', to: '2026-11-12T10:00:00.000Z' },
    };
    const item: ItemUpdate = {
      description: null,
      itemUnit: 'BOX' as const,
      weight: 3,
      weightUnit: 'KG' as const,
    };

    const bodies = [{ customerName: 'Cong ty XYZ' }, windows, { items: [{ itemId, ...item }] }];
    bodies.forEach((body) => api.updateShipment(ULID, body).subscribe());

    const requests = http.match(`${environment.apiBaseUrl}/shipments/${ULID}`);
    requests.forEach((request) => request.flush({}));
    expect(requests.map((request) => [request.request.method, request.request.body])).toEqual(
      bodies.map((body) => ['PUT', body]),
    );
  });

  it('lists routes, reads one, and changes it with one PUT', () => {
    const update = {
      addShipmentCodes: ['S-0017-1226'],
      stopOrder: [{ type: 'PICKUP' as const, locationId: ULID }],
    };
    api.getRoutes({ page: 1, limit: 20, status: 'PLANNED', routeNumber: '' }).subscribe();
    api.getRoute(ULID).subscribe();
    api.updateRoute(ULID, update).subscribe();

    const list = http.expectOne((req) => req.url === `${environment.apiBaseUrl}/routes`);
    expect(list.request.params.toString()).toBe('page=1&limit=20&status=PLANNED');
    list.flush({ items: [], page: 1, limit: 20, total: 0 });

    const routeUrl = `${environment.apiBaseUrl}/routes/${ULID}`;
    http.expectOne({ method: 'GET', url: routeUrl }).flush({});
    const change = http.expectOne({ method: 'PUT', url: routeUrl });
    expect(change.request.body).toEqual(update);
    change.flush({});
  });

  it('confirms one store stop', () => {
    const body = { routeId: ULID, locationId: ULID, type: 'PICKUP' as const };
    api.confirmStop(body).subscribe();

    const request = http.expectOne(`${environment.apiBaseUrl}/dock-tasks/confirm`);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual(body);
    request.flush({ completedTasks: [], pendingTasks: [] });
  });

  it('marks an item found again and reads its history', () => {
    const body = { routeId: ULID, locationId: ULID, itemId: ULID };
    api.foundItem(body).subscribe();
    api.getItemHistory(ULID).subscribe();

    const found = http.expectOne(`${environment.apiBaseUrl}/dock-tasks/found`);
    expect(found.request.method).toBe('POST');
    expect(found.request.body).toEqual(body);
    found.flush({ completedTasks: [], pendingTasks: [] });
    const history = http.expectOne(
      (req) => req.url === `${environment.apiBaseUrl}/dock-tasks/history`,
    );
    expect(history.request.method).toBe('GET');
    expect(history.request.params.get('itemId')).toBe(ULID);
    history.flush({});
  });

  it('lists a dock’s routes by their stop and its tasks', () => {
    api
      .getRoutes({ stopLocationId: ULID, stopType: 'DROPOFF', page: 1, limit: 20, status: '' })
      .subscribe();
    api.getDockTasks({ locationId: ULID, routeId: ULID }).subscribe();

    const routes = http.expectOne((req) => req.url === `${environment.apiBaseUrl}/routes`);
    expect(routes.request.method).toBe('GET');
    expect(routes.request.params.toString()).toBe(
      `stopLocationId=${ULID}&stopType=DROPOFF&page=1&limit=20`,
    );
    routes.flush({ items: [], page: 1, limit: 20, total: 0 });

    const tasks = http.expectOne((req) => req.url === `${environment.apiBaseUrl}/dock-tasks`);
    expect(tasks.request.params.toString()).toBe(`locationId=${ULID}&routeId=${ULID}`);
    tasks.flush([]);
  });

  it('reports loading, then the data', async () => {
    const states = firstValueFrom(load(api.getShipmentView(ULID)).pipe(toArray()));
    http.expectOne(`${environment.apiBaseUrl}/shipments/${ULID}`).flush({ id: ULID });

    expect(await states).toEqual([{ status: 'loading' }, { status: 'loaded', data: { id: ULID } }]);
  });

  it('reports the message of an error body', async () => {
    const states = firstValueFrom(load(api.getShipmentView(ULID)).pipe(toArray()));
    http.expectOne(`${environment.apiBaseUrl}/shipments/${ULID}`).flush(
      {
        statusCode: 404,
        message: `Shipment ${ULID} not found`,
        error: 'Not Found',
      },
      { status: 404, statusText: 'Not Found' },
    );

    expect((await states)[1]).toEqual({
      status: 'error',
      message: `404: Shipment ${ULID} not found`,
    });
  });
});

describe('errorMessage', () => {
  it('joins the validation messages of a 400', () => {
    const error = new HttpErrorResponse({
      status: 400,
      error: {
        statusCode: 400,
        message: ['page must not be less than 1', 'limit must be an integer'],
        error: 'Bad Request',
      },
    });

    expect(errorMessage(error)).toBe('400: page must not be less than 1; limit must be an integer');
  });

  it('explains when the API cannot be reached', () => {
    expect(errorMessage(new HttpErrorResponse({ status: 0 }))).toBe(
      `Cannot reach the API at ${environment.apiBaseUrl}.`,
    );
  });

  it('falls back to the status text when the body has no message', () => {
    const error = new HttpErrorResponse({
      status: 502,
      statusText: 'Bad Gateway',
    });

    expect(errorMessage(error)).toBe('502: Bad Gateway');
  });
});
