import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { environment } from '../../environments/environment';
import { BookingImport, bookingRowLine } from './booking-import';

describe('bookingRowLine', () => {
  it('shows PENDING, the shipment code, or the error', () => {
    expect(bookingRowLine({ rowNumber: 4, status: 'PENDING' })).toBe('4 PENDING');
    expect(
      bookingRowLine({
        rowNumber: 5,
        status: 'BOOKED',
        shipmentCode: 'S-0001-1126',
        planStatus: 'PENDING',
      }),
    ).toBe('5 S-0001-1126 PENDING');
    expect(
      bookingRowLine({
        rowNumber: 5,
        status: 'BOOKED',
        shipmentCode: 'S-0001-1126',
        planStatus: 'PLANNED',
      }),
    ).toBe('5 S-0001-1126 PLANNED');
    expect(
      bookingRowLine({ rowNumber: 6, status: 'FAILED', error: 'Barcodes already registered' }),
    ).toBe('6 Barcodes already registered');
  });
});

describe('BookingImport', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'shipments/imports/:id', component: BookingImport }]),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
  });

  it('shows the customer and one line per row', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/shipments/imports/01ARZ3NDEKTSV4RRFFQ69G5FAV');
    const http = TestBed.inject(HttpTestingController);
    const request = http.expectOne(
      `${environment.apiBaseUrl}/shipments/book/imports/01ARZ3NDEKTSV4RRFFQ69G5FAV`,
    );
    request.flush({
      id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
      customerName: 'Acme',
      uploadedBy: 'U1',
      status: 'FINISHED',
      rows: [
        {
          rowNumber: 4,
          status: 'BOOKED',
          shipmentCode: 'S-0001-1126',
          planStatus: 'PLANNED',
        },
        { rowNumber: 5, status: 'FAILED', error: 'pickup and dropoff are the same Location' },
        { rowNumber: 6, status: 'PENDING' },
        {
          rowNumber: 7,
          status: 'BOOKED',
          shipmentCode: 'S-0002-1126',
          planStatus: 'FAILED',
          planError: 'routes are down',
        },
      ],
    });
    harness.detectChanges();

    const text = harness.routeNativeElement?.textContent ?? '';
    expect(text).toContain('Acme');
    expect(text).toContain('4 S-0001-1126 PLANNED');
    expect(text).toContain('pickup and dropoff are the same Location');
    expect(text).toContain('6 PENDING');
    expect(text).toContain('7 S-0002-1126');
    expect(text).toContain('routes are down');
    http.verify();
  });
});
