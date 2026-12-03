import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { environment } from '../../environments/environment';
import { BookingImport, resultLabel, resultStatus } from './booking-import';

describe('resultLabel and resultStatus', () => {
  it('shows PENDING, the plan of a booked row, or FAILED', () => {
    expect(resultLabel({ rowNumber: 4, status: 'PENDING' })).toBe('PENDING');
    expect(resultLabel({ rowNumber: 5, status: 'BOOKED' })).toBe('PENDING');
    expect(resultLabel({ rowNumber: 5, status: 'BOOKED', planStatus: 'PLANNED' })).toBe('PLANNED');
    expect(
      resultLabel({ rowNumber: 6, status: 'FAILED', error: 'Barcodes already registered' }),
    ).toBe('FAILED');
  });

  it('colours a planned row as done, a failed one as an exception, the rest as waiting', () => {
    expect(resultStatus({ rowNumber: 1, status: 'BOOKED', planStatus: 'PLANNED' })).toBe(
      'COMPLETED',
    );
    expect(resultStatus({ rowNumber: 2, status: 'FAILED' })).toBe('EXCEPTION');
    expect(resultStatus({ rowNumber: 3, status: 'BOOKED', planStatus: 'FAILED' })).toBe(
      'EXCEPTION',
    );
    expect(resultStatus({ rowNumber: 4, status: 'PENDING' })).toBe('PENDING');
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
          shipmentId: 'SHIP1',
          shipmentCode: 'S-0001-1126',
          planStatus: 'PLANNED',
        },
        { rowNumber: 5, status: 'FAILED', error: 'pickup and dropoff are the same Location' },
        { rowNumber: 6, status: 'PENDING' },
        {
          rowNumber: 7,
          status: 'BOOKED',
          shipmentId: 'SHIP2',
          shipmentCode: 'S-0002-1126',
          planStatus: 'FAILED',
          planError: 'routes are down',
        },
      ],
    });
    harness.detectChanges();

    const text = harness.routeNativeElement?.textContent ?? '';
    expect(text).toContain('Acme');
    const rows = [...harness.routeNativeElement!.querySelectorAll('tbody tr')].map((row) =>
      [...row.querySelectorAll('td')].map((cell) => cell.textContent?.trim()),
    );
    expect(rows).toEqual([
      ['4', 'S-0001-1126', 'PLANNED', '–'],
      ['5', '–', 'FAILED', 'pickup and dropoff are the same Location'],
      ['6', '–', 'PENDING', '–'],
      ['7', 'S-0002-1126', 'FAILED', 'routes are down'],
    ]);
    // A booked row opens its booking.
    const links = [...harness.routeNativeElement!.querySelectorAll('tbody a')].map((link) => [
      link.textContent?.trim(),
      link.getAttribute('href'),
    ]);
    expect(links).toEqual([
      ['S-0001-1126', '/shipments/SHIP1'],
      ['S-0002-1126', '/shipments/SHIP2'],
    ]);
    http.verify();
  });
});
