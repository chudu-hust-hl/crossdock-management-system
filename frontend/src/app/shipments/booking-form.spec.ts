import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { environment } from '../../environments/environment';
import { signInAs, signOut } from '../auth/test-session';
import { BookingForm } from './booking-form';

const API = environment.apiBaseUrl;

describe('BookingForm', () => {
  let http: HttpTestingController;
  let harness: RouterTestingHarness;
  let element: HTMLElement;

  beforeEach(async () => {
    signInAs(['ADMIN']);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'shipments/book', component: BookingForm },
          { path: 'shipments/:id', children: [] },
          { path: 'shipments', children: [] },
        ]),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/shipments/book');
    element = harness.routeNativeElement as HTMLElement;
  });

  afterEach(() => {
    http.verify();
    signOut();
  });

  function set(name: string, value: string): void {
    (element.querySelector(`[name="${name}"]`) as HTMLInputElement).value = value;
  }

  function fillValid(): void {
    set('customerName', 'Cong ty ABC');
    for (const [end, postal, from, to] of [
      ['pickup', '100000', '2026-12-20T08:00', '2026-12-20T10:00'],
      ['dropoff', '180000', '2026-12-22T13:00', '2026-12-22T17:00'],
    ]) {
      set(`${end}-name`, `${end} store`);
      set(`${end}-contactName`, `${end} contact`);
      set(`${end}-addressLine1`, `1 ${end} street`);
      set(`${end}-postalCode`, postal);
      set(`${end}-from`, from);
      set(`${end}-to`, to);
    }
    set('pickup-province', 'Hanoi');
    set('weight-0', '2.5');
  }

  function submit(): void {
    element.querySelector('form')?.dispatchEvent(new SubmitEvent('submit', { cancelable: true }));
    harness.detectChanges();
  }

  it('does not send a form with a required field missing', () => {
    fillValid();
    set('customerName', '');
    submit();

    http.expectNone(`${API}/shipments/book`);
    expect(element.querySelector('.error')?.textContent).toContain('customer name');
  });

  it('rejects a window that ends before it starts and a weight of zero', () => {
    fillValid();
    set('pickup-to', '2026-12-20T07:00');
    submit();
    expect(element.querySelector('.error')?.textContent).toContain('Pickup: the window');

    set('pickup-to', '2026-12-20T10:00');
    set('weight-0', '0');
    submit();
    expect(element.querySelector('.error')?.textContent).toContain('weight above zero');
    http.expectNone(`${API}/shipments/book`);
  });

  it('rejects the same store at both ends', () => {
    fillValid();
    for (const field of ['name', 'contactName', 'postalCode']) {
      set(
        `dropoff-${field}`,
        (element.querySelector(`[name="pickup-${field}"]`) as HTMLInputElement).value,
      );
    }
    submit();

    expect(element.querySelector('.error')?.textContent).toContain('same store');
    http.expectNone(`${API}/shipments/book`);
  });

  it('posts the booking with two items and opens the new shipment', async () => {
    fillValid();
    set('description-0', 'Carton A');
    [...element.querySelectorAll('button')].find((b) => b.textContent === 'Add item')?.click();
    harness.detectChanges();
    set('weight-1', '1');
    set('weightUnit-1', 'LB');
    submit();

    const post = http.expectOne(`${API}/shipments/book`);
    expect(post.request.method).toBe('POST');
    expect(post.request.body).toEqual({
      customerName: 'Cong ty ABC',
      pickup: {
        location: {
          name: 'pickup store',
          contactName: 'pickup contact',
          address: { addressLine1: '1 pickup street', province: 'Hanoi', postalCode: '100000' },
        },
        appointment: {
          from: new Date('2026-12-20T08:00').toISOString(),
          to: new Date('2026-12-20T10:00').toISOString(),
        },
      },
      dropoff: {
        location: {
          name: 'dropoff store',
          contactName: 'dropoff contact',
          address: { addressLine1: '1 dropoff street', postalCode: '180000' },
        },
        appointment: {
          from: new Date('2026-12-22T13:00').toISOString(),
          to: new Date('2026-12-22T17:00').toISOString(),
        },
      },
      items: [
        { description: 'Carton A', itemUnit: 'BOX', weight: 2.5, weightUnit: 'KG' },
        { itemUnit: 'BOX', weight: 1, weightUnit: 'LB' },
      ],
    });
    post.flush({ id: 'S1', code: 'S-0001-1226' });
    await harness.fixture.whenStable();

    expect(TestBed.inject(Router).url).toBe('/shipments/S1');
  });

  it('shows the error of a failed booking and lets the user try again', () => {
    fillValid();
    submit();
    http
      .expectOne(`${API}/shipments/book`)
      .flush(
        { message: 'Pickup and drop-off are the same Location' },
        { status: 400, statusText: 'Bad Request' },
      );
    harness.detectChanges();

    expect(element.querySelector('.error')?.textContent).toContain('400: Pickup and drop-off');
    expect(element.querySelector<HTMLButtonElement>('button.primary')?.disabled).toBe(false);
  });

  it('keeps at least one item row', () => {
    expect(element.querySelectorAll('.item-row').length).toBe(1);
    expect(element.querySelector('.item-row button')).toBeNull();
  });
});
