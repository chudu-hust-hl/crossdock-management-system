import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { environment } from '../../environments/environment';
import { DockStats as DockStatsData } from '../api/api.models';
import { DockStats } from './dock-stats';

const DOCK = '01DOCK0000000000000000000000';

function stats(days: number): DockStatsData {
  return {
    locationId: DOCK,
    days,
    daily: [
      { date: '2026-03-01', scannedIn: 4, scannedOut: 0 },
      { date: '2026-03-02', scannedIn: 2, scannedOut: 8 },
    ],
    handling: { stops: 3, averageMinutes: 12.5, longestMinutes: 30 },
    losses: { missing: 2, found: 1, stillMissing: 1 },
  };
}

describe('DockStats', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'docks/:locationId/stats', component: DockStats }]),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  async function open(): Promise<{ page: HTMLElement; harness: RouterTestingHarness }> {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/docks/${DOCK}/stats`);
    http
      .expectOne(`${environment.apiBaseUrl}/locations/${DOCK}`)
      .flush({ id: DOCK, name: 'Hanoi Dock' });
    return { page: harness.routeNativeElement as HTMLElement, harness };
  }

  const statsRequest = (days: number) =>
    http.expectOne(
      (req) =>
        req.url === `${environment.apiBaseUrl}/dock-tasks/stats` &&
        req.params.get('locationId') === DOCK &&
        req.params.get('days') === String(days),
    );

  it('shows the three views of the dock and sizes the bars by the busiest day', async () => {
    const { page, harness } = await open();
    statsRequest(14).flush(stats(14));
    harness.detectChanges();

    expect(page.querySelector('h1')?.textContent).toContain('Hanoi Dock');
    expect(page.textContent).toContain('In: 6 · Out: 8');
    const bars = Array.from(page.querySelectorAll<HTMLElement>('.bar')).map(
      (bar) => bar.style.height,
    );
    // The busiest value is 8, so 8 is full height and 4 is half.
    expect(bars).toEqual(['50%', '0%', '25%', '100%']);
    expect(page.textContent).toContain('12.5 min');
    expect(page.textContent).toContain('30 min');
    expect(page.textContent).toContain('Missing now');
  });

  it('reads the period again when another one is picked', async () => {
    const { page, harness } = await open();
    statsRequest(14).flush(stats(14));
    harness.detectChanges();

    const select = page.querySelector<HTMLSelectElement>('select')!;
    select.value = '30';
    select.dispatchEvent(new Event('change'));
    // The period is a signal; the new request starts when change detection runs its effect.
    harness.detectChanges();
    statsRequest(30).flush(stats(30));
    harness.detectChanges();

    expect(page.textContent).toContain('in 30 days');
  });

  it('shows a dash where no stop could be measured', async () => {
    const { page, harness } = await open();
    statsRequest(14).flush({
      ...stats(14),
      handling: { stops: 0, averageMinutes: null, longestMinutes: null },
    });
    harness.detectChanges();

    expect(page.textContent).toContain('–');
    expect(page.textContent).not.toContain('NaN');
  });

  it('shows the error of a refused request', async () => {
    const { page, harness } = await open();
    statsRequest(14).flush(
      { message: 'You are not assigned to this dock.' },
      { status: 403, statusText: 'Forbidden' },
    );
    harness.detectChanges();

    expect(page.querySelector('.error')?.textContent).toContain('not assigned');
  });
});
