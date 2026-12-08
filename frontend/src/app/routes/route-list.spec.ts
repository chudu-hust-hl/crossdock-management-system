import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { environment } from '../../environments/environment';
import { RouteEnd } from '../api/api.models';
import { placeLabel, RouteList, scheduleLabel } from './route-list';

const end = (name: string | null, province: string | null): RouteEnd => ({
  id: 'LOC',
  name,
  type: name ? 'CROSS_DOCK' : null,
  province,
  stopStatus: 'PENDING',
  pendingTaskCount: 0,
});

describe('route list labels', () => {
  it('joins the location name and province', () => {
    expect(placeLabel(end('Hanoi Dock', 'Hanoi'))).toBe('Hanoi Dock, Hanoi');
    expect(placeLabel(end('Hanoi Dock', null))).toBe('Hanoi Dock');
    expect(placeLabel(end(null, null))).toBe('Unknown location');
  });

  it('shows the slot and service date, or Dedicated', () => {
    expect(scheduleLabel({ serviceDate: '2026-11-18', slot: 'MORNING' })).toBe(
      'MORNING 2026-11-18',
    );
    expect(scheduleLabel({})).toBe('Dedicated');
  });
});

describe('RouteList', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'routes', component: RouteList }]),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
  });

  it('sends the filters from the URL, and Clear drops them', async () => {
    const harness = await RouterTestingHarness.create();
    const http = TestBed.inject(HttpTestingController);
    const router = TestBed.inject(Router);

    await harness.navigateByUrl('/routes?status=PLANNED&routeNumber=R-0001&page=2');

    const listed = http.expectOne((req) => req.url === `${environment.apiBaseUrl}/routes`);
    expect(listed.request.params.toString()).toBe(
      'page=2&limit=20&routeNumber=R-0001&status=PLANNED',
    );
    listed.flush({ items: [], page: 2, limit: 20, total: 0 });

    const element = harness.routeNativeElement;
    if (!element) {
      throw new Error('The route has no element');
    }
    (element.querySelector('button[type="button"]') as HTMLButtonElement).click();
    await harness.fixture.whenStable();

    expect(router.url).toBe('/routes');
    const cleared = http.expectOne((req) => req.url === `${environment.apiBaseUrl}/routes`);
    expect(cleared.request.params.toString()).toBe('limit=20');
    cleared.flush({ items: [], page: 1, limit: 20, total: 0 });
    http.verify();
  });

  it('opens the route and both of its locations from a row', async () => {
    const harness = await RouterTestingHarness.create();
    const http = TestBed.inject(HttpTestingController);
    await harness.navigateByUrl('/routes');
    http
      .expectOne((req) => req.url === `${environment.apiBaseUrl}/routes`)
      .flush({
        items: [
          {
            id: 'ROUTE',
            routeNumber: 'R-0001-1126',
            status: 'PLANNED',
            driverName: 'Nguyen Van Tai',
            vehiclePlate: '29A-123.45',
            appointment: { from: null, to: null },
            shipmentCount: 2,
            from: { id: 'FROM', name: 'Hanoi Dock', type: 'CROSS_DOCK', province: 'Hanoi' },
            to: { id: 'TO', name: null, type: null, province: null },
          },
        ],
        page: 1,
        limit: 20,
        total: 1,
      });
    await harness.fixture.whenStable();
    harness.detectChanges();

    const links = [...(harness.routeNativeElement?.querySelectorAll('tbody a') ?? [])].map(
      (link) => [link.textContent?.trim(), link.getAttribute('href')],
    );
    // A location that no longer exists is shown, but is not a link.
    expect(links).toEqual([
      ['R-0001-1126', '/routes/ROUTE'],
      ['Hanoi Dock, Hanoi', '/locations/FROM'],
    ]);
    expect(harness.routeNativeElement?.textContent).toContain('Unknown location');
    http.verify();
  });
});
