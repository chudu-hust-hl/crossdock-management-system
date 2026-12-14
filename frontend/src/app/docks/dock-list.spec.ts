import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { environment } from '../../environments/environment';
import { signInAs, signOut } from '../auth/test-session';
import { DockList } from './dock-list';

const DOCK = '01DOCK0000000000000000000000';
const OTHER = '01DOCK0000000000000000000001';
const API = environment.apiBaseUrl;

function dock(id: string, name: string) {
  return {
    id,
    name,
    type: 'CROSS_DOCK',
    address: { province: 'Hanoi' },
    status: 'ACTIVE',
  };
}

describe('DockList', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'docks', component: DockList }]),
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

  it('lists every cross-dock for an admin and links each one to its desk', async () => {
    signInAs(['ADMIN']);
    const harness = await RouterTestingHarness.create();

    await harness.navigateByUrl('/docks?page=1');

    const listed = http.expectOne((req) => req.url === `${API}/locations`);
    expect(listed.request.params.toString()).toBe('type=CROSS_DOCK&page=1&limit=20');
    listed.flush({ items: [dock(DOCK, 'Hanoi Dock')], page: 1, limit: 20, total: 1 });
    await harness.fixture.whenStable();
    harness.detectChanges();

    const link = harness.routeNativeElement?.querySelector('a.key');
    expect(link?.textContent?.trim()).toBe('Hanoi Dock');
    expect(link?.getAttribute('href')).toBe(`/docks/${DOCK}`);
    expect(harness.routeNativeElement?.textContent).toContain('Hanoi');
    expect(harness.routeNativeElement?.textContent).toContain('ACTIVE');
    expect(harness.routeNativeElement?.textContent).not.toContain('Pending tasks');
  });

  it('lists only the assigned docks for a dock operator, without asking for all docks', async () => {
    signInAs(['DOCK_OPERATOR'], [DOCK]);
    const harness = await RouterTestingHarness.create();

    await harness.navigateByUrl('/docks');

    http.expectNone((req) => req.url === `${API}/locations`);
    http.expectOne(`${API}/locations/${DOCK}`).flush(dock(DOCK, 'Hanoi Dock'));
    await harness.fixture.whenStable();
    harness.detectChanges();

    const links = [...(harness.routeNativeElement?.querySelectorAll('a.key') ?? [])];
    expect(links.map((link) => link.textContent?.trim())).toEqual(['Hanoi Dock']);
    expect(harness.routeNativeElement?.textContent).not.toContain('Pending tasks');
  });

  it('says so when a dock user has no dock', async () => {
    signInAs(['DOCK_OPERATOR'], []);
    const harness = await RouterTestingHarness.create();

    await harness.navigateByUrl('/docks');
    await harness.fixture.whenStable();
    harness.detectChanges();

    expect(harness.routeNativeElement?.textContent).toContain('No docks found');
  });

  it('shows a dock manager the routes and pending tasks of each of their docks', async () => {
    signInAs(['DOCK_MANAGER'], [DOCK, OTHER]);
    const harness = await RouterTestingHarness.create();

    await harness.navigateByUrl('/docks');

    http.expectOne(`${API}/locations/${DOCK}`).flush(dock(DOCK, 'Hanoi Dock'));
    http.expectOne(`${API}/locations/${OTHER}`).flush(dock(OTHER, 'Hai Phong Dock'));
    await harness.fixture.whenStable();

    const route = (type: string, pending: number, at: string) => ({
      id: 'R',
      routeNumber: 'R-1',
      status: 'PLANNED',
      appointment: {} as Record<string, string | null>,
      shipmentCount: 1,
      stops: [{ locationId: at, type, status: 'PENDING', pendingTaskCount: pending }],
    });
    for (const [id, inbound, outbound] of [
      [DOCK, 2, 3],
      [OTHER, 0, 0],
    ] as const) {
      const requests = http.match(
        (req) => req.url === `${API}/routes` && req.params.get('stopLocationId') === id,
      );
      expect(requests.length).toBe(2);
      for (const request of requests) {
        const type = request.request.params.get('stopType') ?? '';
        const total = type === 'DROPOFF' ? inbound : outbound;
        request.flush({
          items: total ? [route(type, total, id)] : [],
          page: 1,
          limit: 100,
          total,
        });
      }
    }
    await harness.fixture.whenStable();
    harness.detectChanges();

    const cells = [
      ...(harness.routeNativeElement?.querySelectorAll('tbody tr:first-child td') ?? []),
    ].map((cell) => cell.textContent?.trim());
    expect(cells.slice(-3)).toEqual(['2', '3', '5']);
  });
});
