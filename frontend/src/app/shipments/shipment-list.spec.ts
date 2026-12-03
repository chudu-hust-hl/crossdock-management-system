import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { environment } from '../../environments/environment';
import { ShipmentSummary, UserRole } from '../api/api.models';
import { SESSION_STORAGE_KEY } from '../auth/session';
import { itemsLine, ShipmentList } from './shipment-list';

@Component({ selector: 'app-import-stub', template: 'Imported' })
class ImportStub {}

function item(counter: number): ShipmentSummary['items'][number] {
  return {
    id: `ITEM${counter}`,
    itemCode: `T-000${counter}-1126`,
    itemUnit: 'BOX',
    weight: 2.5,
    weightUnit: 'KG',
  };
}

describe('itemsLine', () => {
  it('joins code, unit and weight of each item', () => {
    expect(itemsLine([item(1), { ...item(2), itemUnit: 'PALLET', weight: 120 }])).toBe(
      'T-0001-1126 · BOX · 2.5 KG, T-0002-1126 · PALLET · 120 KG',
    );
  });

  it('shows three items and counts the rest', () => {
    expect(itemsLine([1, 2, 3, 4, 5].map(item))).toBe(
      'T-0001-1126 · BOX · 2.5 KG, T-0002-1126 · BOX · 2.5 KG, T-0003-1126 · BOX · 2.5 KG +2',
    );
  });
});

describe('ShipmentList', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'shipments', component: ShipmentList }]),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
  });

  it('adds isRoot=true to the URL before it loads, keeping the other filters', async () => {
    const harness = await RouterTestingHarness.create();
    const http = TestBed.inject(HttpTestingController);

    await harness.navigateByUrl('/shipments?status=CREATED&isRoot=false');

    expect(TestBed.inject(Router).url).toBe('/shipments?status=CREATED&isRoot=true');
    const request = http.expectOne((req) => req.url === `${environment.apiBaseUrl}/shipments`);
    expect(request.request.params.toString()).toBe('limit=20&status=CREATED&isRoot=true');
    request.flush({ items: [], page: 1, limit: 20, total: 0 });
    http.verify();
  });
});

describe('ShipmentList rows', () => {
  it('has a column per fact and opens the booking and both stores', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'shipments', component: ShipmentList }]),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    const harness = await RouterTestingHarness.create();
    const http = TestBed.inject(HttpTestingController);
    await harness.navigateByUrl('/shipments?isRoot=true');
    const store = (id: string, name: string) => ({ id, name, type: 'STORE', province: 'Hanoi' });
    http
      .expectOne((req) => req.url === `${environment.apiBaseUrl}/shipments`)
      .flush({
        items: [
          {
            id: 'ROOT',
            code: 'S-0001-1126',
            status: 'CREATED',
            customerName: 'Acme',
            cost: 25000,
            createdAt: '2026-12-01T00:00:00.000Z',
            origin: store('A', 'Store A'),
            destination: store('B', 'Store B'),
            pickupAppointment: { from: '2026-12-10T01:00:00.000Z', to: '2026-12-10T03:00:00.000Z' },
            dropoffAppointment: { from: null, to: null },
            items: [item(1), item(2)],
            routed: false,
          },
        ],
        page: 1,
        limit: 20,
        total: 1,
      });
    await harness.fixture.whenStable();
    harness.detectChanges();

    const root = harness.routeNativeElement as HTMLElement;
    expect([...root.querySelectorAll('th')].map((cell) => cell.textContent?.trim())).toEqual([
      'Shipment',
      'Customer',
      'Lane',
      'Pickup',
      'Drop-off',
      'Items',
      'Cost (VND)',
    ]);
    const cells = [...root.querySelectorAll('tbody td')].map((cell) => cell.textContent?.trim());
    expect(cells[0]).toContain('S-0001-1126');
    expect(cells[0]).toContain('Not routed');
    expect(cells[1]).toBe('Acme');
    expect(cells[2]).toBe('Store A→Store B');
    expect(cells[4]).toBe('–');
    expect(cells[5]).toBe('2');
    expect(cells[6]).toBe('25,000');
    const links = [...root.querySelectorAll('tbody a')].map((link) => link.getAttribute('href'));
    expect(links).toEqual(['/shipments/ROOT', '/locations/A', '/locations/B']);
    http.verify();
  });
});

describe('ShipmentList booking file', () => {
  afterEach(() => localStorage.removeItem(SESSION_STORAGE_KEY));

  async function open(roles: UserRole[]): Promise<RouterTestingHarness> {
    localStorage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify({
        accessToken: 'token',
        expiresAt: Date.now() + 60_000,
        user: { id: 'U1', fullName: 'Ada', email: 'ada@example.com', roles, status: 'ACTIVE' },
      }),
    );
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'shipments', component: ShipmentList },
          { path: 'shipments/imports/:id', component: ImportStub },
        ]),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/shipments');
    TestBed.inject(HttpTestingController)
      .expectOne((req) => req.url === `${environment.apiBaseUrl}/shipments`)
      .flush({ items: [], page: 1, limit: 20, total: 0 });
    return harness;
  }

  it('hides the file actions from a dock operator', async () => {
    const harness = await open(['DOCK_OPERATOR']);
    expect(harness.routeNativeElement?.textContent).not.toContain('Download template');
    expect(harness.routeNativeElement?.textContent).not.toContain('Upload');
  });

  it('uploads the workbook and opens the batch', async () => {
    const harness = await open(['ADMIN']);
    expect(harness.routeNativeElement?.textContent).toContain('Download template');

    const input = harness.routeNativeElement?.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    const file = new File(['sheet'], 'bookings.xlsx');
    Object.defineProperty(input, 'files', { value: { 0: file, length: 1, item: () => file } });
    input.dispatchEvent(new Event('change'));

    const http = TestBed.inject(HttpTestingController);
    const request = http.expectOne(`${environment.apiBaseUrl}/shipments/book/import`);
    expect(request.request.body).toBeInstanceOf(FormData);
    request.flush({ id: '01ARZ3NDEKTSV4RRFFQ69G5FAV' });
    await harness.fixture.whenStable();

    expect(TestBed.inject(Router).url).toBe('/shipments/imports/01ARZ3NDEKTSV4RRFFQ69G5FAV');
    http.verify();
  });
});
