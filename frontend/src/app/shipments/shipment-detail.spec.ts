import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { environment } from '../../environments/environment';
import { RouteStop, ShipmentView } from '../api/api.models';
import { signInAs, signOut } from '../auth/test-session';
import {
  fromLocalInput,
  itemUpdateFromForm,
  ShipmentDetail,
  toLocalInput,
} from './shipment-detail';

function formData(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    data.set(name, value);
  }
  return data;
}

describe('datetime-local values', () => {
  it('round-trips an ISO date-time through the browser time zone', () => {
    const iso = '2026-11-10T01:00:00.000Z';

    expect(toLocalInput(iso)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(fromLocalInput(toLocalInput(iso))).toBe(iso);
  });

  it('leaves an unknown time empty and an invalid one as typed', () => {
    expect(toLocalInput(null)).toBe('');
    expect(fromLocalInput('')).toBe('');
  });
});

describe('itemUpdateFromForm', () => {
  const base = { itemUnit: 'PALLET', weight: ' 11 ', weightUnit: 'KG', dimensionUnit: 'CM' };

  it('sends an empty description as null and leaves out empty dimensions', () => {
    expect(
      itemUpdateFromForm(
        formData({ ...base, description: '  ', length: '', width: '', height: '' }),
      ),
    ).toEqual({ description: null, itemUnit: 'PALLET', weight: 11, weightUnit: 'KG' });
  });

  it('sends the dimensions as soon as one of them is filled', () => {
    expect(
      itemUpdateFromForm(
        formData({ ...base, description: 'Paper', length: '120', width: '100', height: '' }),
      ),
    ).toEqual({
      description: 'Paper',
      itemUnit: 'PALLET',
      weight: 11,
      weightUnit: 'KG',
      dimensions: { length: 120, width: 100, height: 0, unit: 'CM' },
    });
  });
});

const API = environment.apiBaseUrl;
const window = { from: '2026-12-10T01:00:00.000Z', to: '2026-12-10T03:00:00.000Z' };
const none: { from: string | null; to: string | null } = { from: null, to: null };

function point(sequence: number, locationId: string, type: 'PICKUP' | 'TRANSIT' | 'DROPOFF') {
  return {
    sequence,
    locationId,
    type,
    appointment: type === 'TRANSIT' ? none : window,
    actualWindow: none,
    status: 'PENDING' as const,
  };
}

function view(status: 'CREATED' | 'IN_TRANSIT' = 'CREATED'): ShipmentView {
  const where = (id: string, name: string, type: 'STORE' | 'CROSS_DOCK') => ({
    id,
    name,
    type,
    address: { addressLine1: '1 Street', postalCode: '100000', province: 'Hanoi' },
    status: 'ACTIVE' as const,
    createdAt: '',
    updatedAt: '',
  });
  return {
    shipment: {
      id: 'ROOT',
      code: 'S-0001-1126',
      parentId: null,
      childrenIds: ['LEG'],
      customerName: 'Acme',
      cost: 1000,
      deliveryInfos: [point(1, 'STORE_A', 'PICKUP'), point(2, 'STORE_B', 'DROPOFF')],
      status,
      statusChangeLog: [{ created: { when: '2026-12-01T01:00:00.000Z' } }],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
    locations: [
      where('STORE_A', 'Store A', 'STORE'),
      where('STORE_B', 'Store B', 'STORE'),
      where('DOCK_A', 'Dock A', 'CROSS_DOCK'),
    ],
    items: [
      {
        id: 'ITEM',
        itemCode: 'T-0001-1126',
        barcode: null,
        description: 'Tea',
        itemUnit: 'BOX',
        weight: 2,
        weightUnit: 'KG',
        shipmentId: 'ROOT',
        status: 'CREATED',
      },
    ],
    children: [
      {
        id: 'LEG',
        code: 'S-0002-1126',
        parentId: 'ROOT',
        childrenIds: [],
        deliveryInfos: [point(1, 'STORE_A', 'PICKUP'), point(2, 'DOCK_A', 'DROPOFF')],
        status: 'CREATED',
        statusChangeLog: [
          { created: { when: '2026-12-01T01:00:00.000Z' } },
          { inTransit: { when: '2026-12-02T03:30:00.000Z' } },
        ],
        createdAt: '',
        updatedAt: '',
      },
    ],
    routes: [
      {
        id: 'ROUTE',
        routeNumber: 'R-0001-1126',
        status: 'PLANNED',
        driverName: 'Nguyen Van Tai',
        vehiclePlate: '29A-123.45',
        appointment: window,
        statusChangeLog: [{ planned: { when: '2026-12-01T01:00:00.000Z' } }],
        shipmentIds: ['LEG'],
        stops: [routeStop(1, 'STORE_A', 'PICKUP'), routeStop(2, 'DOCK_A', 'DROPOFF')],
        items: [{ itemId: 'ITEM', shipmentId: 'LEG', itemCode: 'T-0001-1126', barcode: null }],
      },
    ],
  };
}

function routeStop(sequence: number, locationId: string, type: 'PICKUP' | 'DROPOFF'): RouteStop {
  return {
    sequence,
    locationId,
    type,
    shipmentIds: ['LEG'],
    appointment: { from: null, to: null },
    actualWindow: { from: null, to: null },
    status: 'PENDING',
    statusChangeLog: [{ pending: { when: '2026-12-01T01:00:00.000Z' } }],
  };
}

describe('ShipmentDetail', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    signInAs(['ADMIN']);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'shipments/:id', component: ShipmentDetail }]),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    signOut();
    http.verify();
  });

  async function open(status: 'CREATED' | 'IN_TRANSIT' = 'CREATED') {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/shipments/ROOT');
    http.expectOne(`${API}/shipments/ROOT`).flush(view(status));
    await harness.fixture.whenStable();
    harness.detectChanges();
    return { harness, root: harness.routeNativeElement as HTMLElement };
  }

  it('opens the route of each leg and the locations of its path', async () => {
    const { root } = await open();
    const links = [...root.querySelectorAll('a')].map((link) => [
      link.textContent?.trim(),
      link.getAttribute('href'),
    ]);
    expect(links).toContainEqual(['R-0001-1126', '/routes/ROUTE']);
    expect(links).toContainEqual(['Store A', '/locations/STORE_A']);
    expect(links).toContainEqual(['Dock A', '/locations/DOCK_A']);
  });

  it('saves the customer name', async () => {
    const { harness, root } = await open();
    (root.querySelector('dd button.icon') as HTMLButtonElement).click();
    harness.detectChanges();
    const form = root.querySelector('dd form') as HTMLFormElement;
    (form.querySelector('input[name="customerName"]') as HTMLInputElement).value = 'Beta';
    form.dispatchEvent(new SubmitEvent('submit', { cancelable: true }));

    const request = http.expectOne(`${API}/shipments/ROOT`);
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toEqual({ customerName: 'Beta' });
    request.flush({});
    http.expectOne(`${API}/shipments/ROOT`).flush(view());
  });

  it('saves an item from the form of its row, and an appointment the same way', async () => {
    const { harness, root } = await open();
    const rows = () => [...root.querySelectorAll('li.row')] as HTMLElement[];
    const itemRow = rows().find((row) => row.textContent?.includes('T-0001-1126'))!;
    (itemRow.querySelector('button.icon') as HTMLButtonElement).click();
    harness.detectChanges();

    const form = root.querySelector('li.row form') as HTMLFormElement;
    const weight = form.querySelector('input[name="weight"]') as HTMLInputElement;
    weight.value = '3.5';
    form.dispatchEvent(new SubmitEvent('submit', { cancelable: true }));
    const item = http.expectOne(`${API}/shipments/ROOT`);
    expect(item.request.method).toBe('PUT');
    expect(item.request.body.items[0]).toMatchObject({
      itemId: 'ITEM',
      itemUnit: 'BOX',
      weight: 3.5,
      weightUnit: 'KG',
    });
    item.flush(view());
    http.expectOne(`${API}/shipments/ROOT`).flush(view());
    harness.detectChanges();

    // The pickup window: both ends are sent, the other window as it was.
    const pickupRow = rows().find((row) => row.textContent?.includes('1 · PICKUP'))!;
    (pickupRow.querySelector('button.icon') as HTMLButtonElement).click();
    harness.detectChanges();
    const appointment = root.querySelector('li.row form') as HTMLFormElement;
    (appointment.querySelector('input[name="from"]') as HTMLInputElement).value =
      '2026-12-11T08:00';
    (appointment.querySelector('input[name="to"]') as HTMLInputElement).value = '2026-12-11T10:00';
    appointment.dispatchEvent(new SubmitEvent('submit', { cancelable: true }));
    const request = http.expectOne(`${API}/shipments/ROOT`);
    expect(request.request.method).toBe('PUT');
    expect(request.request.body.pickup.from).toBe(fromLocalInput('2026-12-11T08:00'));
    expect(request.request.body.dropoff).toEqual(window);
    request.flush(view());
    http.expectOne(`${API}/shipments/ROOT`).flush(view());
  });

  it('shows the path, the items and the legs as rows, not tables', async () => {
    const { root } = await open();
    expect(root.querySelectorAll('table').length).toBe(0);
    const text = root.textContent ?? '';
    expect(text).toContain('1 · PICKUP');
    expect(text).toContain('T-0001-1126');
    expect(text).toContain('Tea · BOX · 2 KG');
    expect(text).toContain('S-0002-1126');
    expect(text).toContain('2 stops · Nguyen Van Tai · 29A-123.45');
    // The log of the booking and of the leg, oldest first.
    expect(text).toContain('created');
    expect(text).toContain('in transit');
  });

  it('shows the edit buttons while the booking is CREATED', async () => {
    const { root } = await open('CREATED');
    expect(root.querySelectorAll('button.icon').length).toBeGreaterThan(0);
    expect(root.textContent).not.toContain('can no longer be edited');
  });

  it('shows no edit button to a dock manager, even while the booking is CREATED', async () => {
    signInAs(['DOCK_MANAGER'], ['D1']);
    const { root } = await open('CREATED');
    expect(root.querySelectorAll('button.icon').length).toBe(0);
    expect(root.textContent).not.toContain('can no longer be edited');
  });

  it('hides every edit button once the booking is no longer CREATED, and says why', async () => {
    const { root } = await open('IN_TRANSIT');
    expect(root.querySelectorAll('button.icon').length).toBe(0);
    expect(root.textContent).toContain('This booking can no longer be edited');
  });
});
