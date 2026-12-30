import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { environment } from '../../environments/environment';
import { RouteSummary } from '../api/api.models';
import { signInAs, signOut } from '../auth/test-session';
import { DockLocation } from './dock-location';

const DOCK = '01DOCK0000000000000000000000';
const INBOUND = '01INBOUND000000000000000000';
const OUTBOUND = '01OUTBOUND00000000000000000';

/** A route as `GET /routes` returns it: the dock is its DROPOFF stop when inbound, its PICKUP stop when outbound. */
function row(id: string, routeNumber: string, direction: 'inbound' | 'outbound'): RouteSummary {
  const stop = (sequence: number, type: 'PICKUP' | 'DROPOFF', here: boolean) => ({
    sequence,
    type,
    locationId: here ? DOCK : '01OTHER00000000000000000000',
    locationName: here ? 'Hanoi Dock' : 'Hai Phong Dock',
    locationType: 'CROSS_DOCK' as const,
    province: here ? 'Hanoi' : 'Hai Phong',
    status: here ? ('PROCESSING' as const) : ('PENDING' as const),
    pendingTaskCount: here ? 3 : 0,
  });
  return {
    id,
    routeNumber,
    status: 'PLANNED',
    driverName: 'Driver',
    vehiclePlate: '29A-000.01',
    appointment: { from: '2026-11-18T01:00:00.000Z', to: '2026-11-18T05:00:00.000Z' },
    shipmentCount: 2,
    stops:
      direction === 'inbound'
        ? [stop(1, 'PICKUP', false), stop(2, 'DROPOFF', true)]
        : [stop(1, 'PICKUP', true), stop(2, 'DROPOFF', false)],
  };
}

describe('DockLocation', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'docks/:locationId', component: DockLocation }]),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    signOut();
  });

  function requests(harness: RouterTestingHarness) {
    const location = http.expectOne(`${environment.apiBaseUrl}/locations/${DOCK}`);
    const lists = http.match((req) => req.url === `${environment.apiBaseUrl}/routes`);
    return { harness, location, lists };
  }

  it('loads inbound and outbound with the URL filters, and an inbound route stays out of outbound', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/docks/${DOCK}?status=PLANNED&routeNumber=R-0001&page=2`);
    const { location, lists } = requests(harness);

    expect(lists.map((req) => req.request.params.get('stopType')).sort()).toEqual([
      'DROPOFF',
      'PICKUP',
    ]);
    for (const req of lists) {
      expect(req.request.params.get('stopLocationId')).toBe(DOCK);
      expect(req.request.params.get('status')).toBe('PLANNED');
      expect(req.request.params.get('routeNumber')).toBe('R-0001');
      expect(req.request.params.get('page')).toBe('2');
      expect(req.request.params.get('limit')).toBe('20');
    }

    location.flush({ id: DOCK, name: 'Hanoi Dock' });
    const inbound = lists.find((req) => req.request.params.get('stopType') === 'DROPOFF');
    const outbound = lists.find((req) => req.request.params.get('stopType') === 'PICKUP');
    inbound?.flush({
      items: [row(INBOUND, 'R-0001-1126', 'inbound')],
      page: 2,
      limit: 20,
      total: 1,
    });
    outbound?.flush({
      items: [row(OUTBOUND, 'R-0009-1126', 'outbound')],
      page: 2,
      limit: 20,
      total: 1,
    });
    await harness.fixture.whenStable();
    harness.detectChanges();

    const text = harness.routeNativeElement?.textContent ?? '';
    expect(text).toContain('Hanoi Dock');
    const root = harness.routeNativeElement as HTMLElement;
    const keys = () =>
      [...root.querySelectorAll('a.key')].map((link) => [
        link.textContent?.trim(),
        link.getAttribute('href'),
      ]);
    // Two tabs with the totals; the inbound list is the one shown first.
    const tabs = [...root.querySelectorAll('nav.tabs a')].map((tab) =>
      tab.textContent?.replace(/\s+/g, ' ').trim(),
    );
    expect(tabs).toEqual(['Inbound 1', 'Outbound 1']);
    expect(keys()).toEqual([['R-0001-1126', `/docks/${DOCK}/routes/${INBOUND}`]]);
    // Each row also offers the route itself.
    expect([...root.querySelectorAll('a.sub')].map((link) => link.getAttribute('href'))).toEqual([
      `/routes/${INBOUND}`,
    ]);
    // `?list=outbound` shows the other list, with no new request.
    await harness.navigateByUrl(
      `/docks/${DOCK}?status=PLANNED&routeNumber=R-0001&page=2&list=outbound`,
    );
    await harness.fixture.whenStable();
    harness.detectChanges();
    expect(keys()).toEqual([['R-0009-1126', `/docks/${DOCK}/routes/${OUTBOUND}`]]);
    expect(text).toContain('Hai Phong Dock, Hai Phong → Hanoi Dock, Hanoi');
    expect(text).toContain('2 stops');
    expect(text).toContain('PROCESSING');
    expect(text).toContain('3');
  });

  it('shows a 404 from the API on the page', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/docks/${DOCK}`);
    const { location, lists } = requests(harness);

    location.flush(
      { statusCode: 404, message: `Location ${DOCK} not found`, error: 'Not Found' },
      { status: 404, statusText: 'Not Found' },
    );
    for (const req of lists) {
      req.flush(
        { statusCode: 404, message: `Location ${DOCK} is not a cross-dock`, error: 'Not Found' },
        { status: 404, statusText: 'Not Found' },
      );
    }
    await harness.fixture.whenStable();
    harness.detectChanges();

    expect(harness.routeNativeElement?.textContent).toContain(`404: Location ${DOCK} not found`);
  });

  it('drops the filters when Clear is clicked', async () => {
    const harness = await RouterTestingHarness.create();
    const router = TestBed.inject(Router);
    await harness.navigateByUrl(`/docks/${DOCK}?status=PLANNED`);
    const first = requests(harness);
    first.location.flush({ id: DOCK, name: 'Hanoi Dock' });
    for (const req of first.lists) {
      req.flush({ items: [], page: 1, limit: 20, total: 0 });
    }
    await harness.fixture.whenStable();

    (
      harness.routeNativeElement?.querySelector('button[type="button"]') as HTMLButtonElement
    ).click();
    await harness.fixture.whenStable();

    expect(router.url).toBe(`/docks/${DOCK}`);
    const again = http.match((req) => req.url === `${environment.apiBaseUrl}/routes`);
    expect(again).toHaveLength(2);
    for (const req of again) {
      expect(req.request.params.get('stopLocationId')).toBe(DOCK);
      expect(req.request.params.get('limit')).toBe('20');
      expect(req.request.params.get('status')).toBeNull();
      req.flush({ items: [], page: 1, limit: 20, total: 0 });
    }
  });
  it.each([
    [['DOCK_MANAGER'] as const, true],
    [['ADMIN'] as const, true],
    [['DOCK_OPERATOR'] as const, false],
  ])('shows the statistics link for %j: %s', async (roles, shown) => {
    signInAs([...roles], [DOCK]);
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/docks/${DOCK}`);
    const { location, lists } = requests(harness);
    location.flush({ id: DOCK, name: 'Hanoi Dock' });
    lists.forEach((req) => req.flush({ items: [], page: 1, limit: 20, total: 0 }));
    await harness.fixture.whenStable();
    harness.detectChanges();

    const link = (harness.routeNativeElement as HTMLElement).querySelector(
      `a[href="/docks/${DOCK}/stats"]`,
    );
    expect(link !== null).toBe(shown);
  });
});
