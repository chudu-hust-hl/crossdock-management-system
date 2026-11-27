import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { environment } from '../../environments/environment';
import { DockActionResult, DockRoute, DockTaskRow, RouteView } from '../api/api.models';
import { SESSION_STORAGE_KEY } from '../auth/session';
import { DockCamera } from './dock-camera';
import { DOCK_ROUTES } from './docks.routes';

const DOCK = '01DOCK0000000000000000000000';
const ROUTE = '01ROUTE00000000000000000000';
const TASK_1 = '01TASK100000000000000000000';
const TASK_2 = '01TASK200000000000000000000';
const API = environment.apiBaseUrl;

/** Everything the pending rows hold that must never reach the page. */
const HIDDEN = ['BC-1', 'BC-2', 'T-0001-1126', 'T-0002-1126'];

function view(): RouteView {
  return {
    route: {
      id: ROUTE,
      routeNumber: 'R-0001-1126',
      status: 'IN_PROGRESS',
      driverName: 'Nguyen Van Tai',
      vehiclePlate: '29A-000.01',
      appointment: { from: '2026-11-18T01:00:00.000Z', to: '2026-11-18T05:00:00.000Z' },
      fromLocationId: '01FROM0000000000000000000000',
      toLocationId: DOCK,
      shipmentIds: [],
      stops: [],
      items: [],
    },
    locations: [],
    shipments: [],
  };
}

function dockRow(stopStatus: DockRoute['stopStatus'] = 'PENDING'): DockRoute {
  return {
    id: ROUTE,
    routeNumber: 'R-0001-1126',
    status: 'IN_PROGRESS',
    appointment: { from: '2026-11-18T01:00:00.000Z', to: '2026-11-18T05:00:00.000Z' },
    shipmentCount: 1,
    otherEnd: { id: '01FROM0000000000000000000000', name: 'Bac Bo Store', province: 'Hanoi' },
    stopSequence: 2,
    stopStatus,
    pendingTaskCount: 2,
  };
}

function pendingRows(): DockTaskRow[] {
  return [
    { id: TASK_1, itemCode: 'T-0001-1126', barcode: 'BC-1', type: 'SCAN_INBOUND' },
    { id: TASK_2, itemCode: 'T-0002-1126', barcode: 'BC-2', type: 'SCAN_INBOUND' },
  ];
}

/** The answer to scanning BC-1: its task is done, the next one is on another route. */
function scanResult(): DockActionResult {
  const task = { itemId: '01ITEM10000000000000000000', locationId: DOCK };
  return {
    completedTasks: [
      { ...task, id: TASK_1, taskNumber: '0001-1126', type: 'SCAN_INBOUND', status: 'COMPLETED', routeId: ROUTE },
    ],
    pendingTasks: [
      {
        ...task,
        id: '01TASK300000000000000000000',
        taskNumber: '0003-1126',
        type: 'SCAN_OUTBOUND',
        status: 'PENDING',
        routeId: '01NEXTROUTE0000000000000000',
      },
    ],
  };
}

function signIn(...roles: string[]): void {
  localStorage.setItem(
    SESSION_STORAGE_KEY,
    JSON.stringify({
      accessToken: 'token',
      expiresAt: Date.now() + 60_000,
      user: { id: 'U1', fullName: 'Ada', email: 'ada@example.com', roles, status: 'ACTIVE' },
    }),
  );
}

function root(harness: RouterTestingHarness): HTMLElement {
  const element = harness.routeNativeElement;
  if (!element) {
    throw new Error('The route has no element');
  }
  return element;
}

function button(harness: RouterTestingHarness, label: string): HTMLButtonElement | undefined {
  return [...root(harness).querySelectorAll('button')].find(
    (candidate) => candidate.textContent?.trim() === label,
  );
}

/** A camera that decodes whatever the test passes to `decode`. */
class FakeCamera {
  private onCode: ((code: string) => void) | null = null;
  readonly scanBarcodes = vi.fn(async (_video: HTMLVideoElement, onCode: (code: string) => void) => {
    this.onCode = onCode;
  });
  readonly showPhotoCamera = vi.fn(async () => undefined);
  readonly capture = vi.fn(async () => new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }));
  readonly stop = vi.fn();

  decode(code: string): void {
    this.onCode?.(code);
  }
}

describe('DockWork', () => {
  let http: HttpTestingController;
  let camera: FakeCamera;

  beforeEach(() => {
    localStorage.removeItem(SESSION_STORAGE_KEY);
    // Only the reload interval is faked, so the harness keeps its real timeouts.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    URL.createObjectURL = vi.fn(() => 'blob:preview');
    URL.revokeObjectURL = vi.fn();
    camera = new FakeCamera();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'docks', children: DOCK_ROUTES }]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: DockCamera, useValue: camera },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    localStorage.removeItem(SESSION_STORAGE_KEY);
    vi.useRealTimers();
    http.verify();
  });

  function flushWork(): void {
    http.expectOne(`${API}/routes/${ROUTE}`).flush(view());
    const list = http.expectOne((req) => req.url === `${API}/docks/${DOCK}/routes`);
    expect(list.request.params.get('direction')).toBe('inbound');
    expect(list.request.params.has('routeNumber')).toBe(false);
    list.flush({ items: [dockRow()], page: 1, limit: 100, total: 1 });
  }

  /** Opens the inbound work page as a user with these roles, with two pending tasks. */
  async function openWork(...roles: string[]): Promise<RouterTestingHarness> {
    signIn(...roles);
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/docks/${DOCK}/routes/${ROUTE}?direction=inbound`);
    flushWork();
    const tasks = http.expectOne((req) => req.url === `${API}/dock-tasks`);
    expect(tasks.request.params.toString()).toBe(`locationId=${DOCK}&routeId=${ROUTE}`);
    tasks.flush(pendingRows());
    await settle(harness);
    return harness;
  }

  async function settle(harness: RouterTestingHarness): Promise<void> {
    await harness.fixture.whenStable();
    harness.detectChanges();
  }

  /** Decodes BC-1 and answers the scan with 201. */
  async function scanBc1(harness: RouterTestingHarness): Promise<void> {
    camera.decode('BC-1');
    const scan = http.expectOne(`${API}/dock-tasks/scan`);
    expect(scan.request.method).toBe('POST');
    expect(scan.request.body).toEqual({ routeId: ROUTE, locationId: DOCK, barcode: 'BC-1' });
    scan.flush(scanResult(), { status: 201, statusText: 'Created' });
    await settle(harness);
  }

  function expectNothingHidden(harness: RouterTestingHarness, except: string[] = []): void {
    const html = root(harness).innerHTML;
    for (const value of HIDDEN.filter((hidden) => !except.includes(hidden))) {
      expect(html).not.toContain(value);
    }
  }

  it('returns to the dock when direction is missing', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/docks/${DOCK}/routes/${ROUTE}`);

    expect(TestBed.inject(Router).url).toBe(`/docks/${DOCK}`);
    http.expectOne(`${API}/locations/${DOCK}`).flush({ id: DOCK, name: 'Hanoi Dock' });
    const lists = http.match((req) => req.url === `${API}/docks/${DOCK}/routes`);
    expect(lists).toHaveLength(2);
    for (const req of lists) {
      req.flush({ items: [], page: 1, limit: 20, total: 0 });
    }
    http.expectNone(`${API}/routes/${ROUTE}`);
    http.expectNone((req) => req.url === `${API}/dock-tasks`);
  });

  it('shows only the count and type of the pending tasks and opens the camera', async () => {
    const harness = await openWork('DOCK_OPERATOR');

    const element = root(harness);
    const text = element.textContent ?? '';
    expect(text).toContain('R-0001-1126');
    expect(text).toContain('inbound');
    expect(text).toContain('Bac Bo Store, Hanoi');
    expect(text).toContain('PENDING');
    const cells = [...element.querySelectorAll('tbody td')].map((cell) => cell.textContent?.trim());
    expect(cells).toEqual(['SCAN_INBOUND', '2']);
    expectNothingHidden(harness);
    expect(element.querySelector('input[type="file"]')).toBeNull();
    expect(text).not.toContain('Mark missing');
    expect(text).not.toContain('You cannot work this dock.');

    const video = element.querySelector('video');
    expect(camera.scanBarcodes).toHaveBeenCalledTimes(1);
    expect(camera.scanBarcodes.mock.calls[0][0]).toBe(video);
    expect(video?.hidden).toBe(false);

    const links = [...element.querySelectorAll('a')].map((link) => link.getAttribute('href'));
    expect(links).toContain(`/docks/${DOCK}`);
    expect(links).toContain(`/routes/${ROUTE}`);
  });

  it('keeps the camera open for a code that is not on this route', async () => {
    const harness = await openWork('DOCK_OPERATOR');

    camera.decode('NOT-HERE');
    harness.detectChanges();

    expect(root(harness).textContent).toContain('Not on this route');
    expect(camera.stop).not.toHaveBeenCalled();
    http.expectNone(`${API}/dock-tasks/scan`);
  });

  it('scans a matching code, replaces the rows, and reloads the stop until it changes', async () => {
    const harness = await openWork('DOCK_OPERATOR');

    camera.decode('BC-1');
    expect(camera.stop).toHaveBeenCalled();
    harness.detectChanges();
    expect(button(harness, "Can't scan")?.disabled).toBe(true);
    const scan = http.expectOne(`${API}/dock-tasks/scan`);
    expect(scan.request.body).toEqual({ routeId: ROUTE, locationId: DOCK, barcode: 'BC-1' });
    scan.flush(scanResult(), { status: 201, statusText: 'Created' });
    await settle(harness);

    const element = root(harness);
    const cells = [...element.querySelectorAll('tbody td')].map((cell) => cell.textContent?.trim());
    expect(cells).toEqual(['SCAN_INBOUND', '1']);
    expect(element.textContent).toContain('Scanned T-0001-1126.');
    expectNothingHidden(harness, ['T-0001-1126']);
    expect(button(harness, 'Take photo')).toBeDefined();
    expect(button(harness, 'Skip')).toBeDefined();

    // The rollup has not run yet, then it has: the reloads stop at the change.
    vi.advanceTimersByTime(500);
    http
      .expectOne((req) => req.url === `${API}/docks/${DOCK}/routes`)
      .flush({ items: [dockRow('PENDING')], page: 1, limit: 100, total: 1 });
    vi.advanceTimersByTime(500);
    const reload = http.expectOne((req) => req.url === `${API}/docks/${DOCK}/routes`);
    expect(reload.request.params.get('direction')).toBe('inbound');
    reload.flush({ items: [dockRow('PROCESSING')], page: 1, limit: 100, total: 1 });
    harness.detectChanges();
    expect(element.querySelector('h1 .status')?.textContent).toBe('PROCESSING');

    vi.advanceTimersByTime(5000);
    http.expectNone((req) => req.url === `${API}/docks/${DOCK}/routes`);
  });

  it('reloads the stop at most six times', async () => {
    const harness = await openWork('SYS_ADMIN');
    await scanBc1(harness);

    for (let reload = 0; reload < 6; reload++) {
      vi.advanceTimersByTime(500);
      http
        .expectOne((req) => req.url === `${API}/docks/${DOCK}/routes`)
        .flush({ items: [dockRow('PENDING')], page: 1, limit: 100, total: 1 });
    }
    vi.advanceTimersByTime(5000);
    http.expectNone((req) => req.url === `${API}/docks/${DOCK}/routes`);
  });

  it('leaves the rows as they were and shows the error when the scan fails', async () => {
    const harness = await openWork('DOCK_OPERATOR');

    camera.decode('BC-1');
    http
      .expectOne(`${API}/dock-tasks/scan`)
      .flush(
        { statusCode: 503, message: 'RABBITMQ_URL is not set; dock events cannot be published.' },
        { status: 503, statusText: 'Service Unavailable' },
      );
    await settle(harness);

    const element = root(harness);
    expect(element.textContent).toContain(
      '503: RABBITMQ_URL is not set; dock events cannot be published.',
    );
    const cells = [...element.querySelectorAll('tbody td')].map((cell) => cell.textContent?.trim());
    expect(cells).toEqual(['SCAN_INBOUND', '2']);
    expectNothingHidden(harness);

    // The camera stays closed until Scan again, so the same code is not resent.
    expect(camera.scanBarcodes).toHaveBeenCalledTimes(1);
    button(harness, 'Scan again')?.click();
    await settle(harness);
    expect(camera.scanBarcodes).toHaveBeenCalledTimes(2);
  });

  it("checks and sends a typed code through the same function after Can't scan", async () => {
    const harness = await openWork('DOCK_OPERATOR');

    button(harness, "Can't scan")?.click();
    harness.detectChanges();
    const element = root(harness);
    expect(camera.stop).toHaveBeenCalled();
    expect(element.querySelector('video')?.hidden).toBe(true);
    const inputs = element.querySelectorAll('input');
    expect(inputs).toHaveLength(1);
    const form = element.querySelector('form') as HTMLFormElement;

    inputs[0].value = 'NOT-HERE';
    form.dispatchEvent(new Event('submit'));
    harness.detectChanges();
    expect(element.textContent).toContain('Not on this route');
    http.expectNone(`${API}/dock-tasks/scan`);

    inputs[0].value = ' BC-2 ';
    form.dispatchEvent(new Event('submit'));
    harness.detectChanges();
    const scan = http.expectOne(`${API}/dock-tasks/scan`);
    expect(scan.request.body).toEqual({ routeId: ROUTE, locationId: DOCK, barcode: 'BC-2' });
    expect((element.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(
      true,
    );
    scan.flush({ ...scanResult(), completedTasks: [{ ...scanResult().completedTasks[0], id: TASK_2 }] });
    await settle(harness);
    expect(element.textContent).toContain('Scanned T-0002-1126.');
    expectNothingHidden(harness, ['BC-2', 'T-0002-1126']);
  });

  it('returns to the barcode camera on Skip without creating anything', async () => {
    const harness = await openWork('DOCK_OPERATOR');
    await scanBc1(harness);

    button(harness, 'Skip')?.click();
    await settle(harness);

    expect(camera.scanBarcodes).toHaveBeenCalledTimes(2);
    expect(camera.showPhotoCamera).not.toHaveBeenCalled();
    http.expectNone(`${API}/dock-tasks/photo`);
    expect(root(harness).textContent).not.toContain('Scanned');
  });

  it('takes a photo, keeps the preview when saving fails, and saves it as a JPEG Blob', async () => {
    const harness = await openWork('DOCK_OPERATOR');
    await scanBc1(harness);
    const element = root(harness);

    button(harness, 'Take photo')?.click();
    harness.detectChanges();
    expect(camera.showPhotoCamera).toHaveBeenCalledWith(element.querySelector('video'));
    expect(element.querySelector('video')?.hidden).toBe(false);

    button(harness, 'Shutter')?.click();
    await settle(harness);
    expect(camera.capture).toHaveBeenCalled();
    expect(element.querySelector('img')?.getAttribute('src')).toBe('blob:preview');
    expect(button(harness, 'Retake')).toBeDefined();
    expect(element.querySelector('input[type="file"]')).toBeNull();

    button(harness, 'Save')?.click();
    harness.detectChanges();
    expect(button(harness, 'Save')?.disabled).toBe(true);
    const failed = http.expectOne(`${API}/dock-tasks/photo`);
    failed.flush(
      { statusCode: 404, message: 'No COMPLETED scan task' },
      { status: 404, statusText: 'Not Found' },
    );
    await settle(harness);
    expect(element.textContent).toContain('404: No COMPLETED scan task');
    expect(element.querySelector('img')?.getAttribute('src')).toBe('blob:preview');

    button(harness, 'Save')?.click();
    const saved = http.expectOne(`${API}/dock-tasks/photo`);
    const form = saved.request.body as FormData;
    expect(form.get('routeId')).toBe(ROUTE);
    expect(form.get('locationId')).toBe(DOCK);
    expect(form.get('scanTaskId')).toBe(TASK_1);
    const photo = form.get('photo') as File;
    expect(photo).toBeInstanceOf(Blob);
    expect(photo.type).toBe('image/jpeg');
    saved.flush({ id: '01PHOTO0000000000000000000', type: 'PHOTO', status: 'COMPLETED' });
    await settle(harness);

    expect(element.querySelector('img')).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview');
    expect(camera.scanBarcodes).toHaveBeenCalledTimes(2);
    expectNothingHidden(harness);
  });

  it('shows the list but not the camera to a dock manager', async () => {
    const harness = await openWork('DOCK_MANAGER');

    const element = root(harness);
    const cells = [...element.querySelectorAll('tbody td')].map((cell) => cell.textContent?.trim());
    expect(cells).toEqual(['SCAN_INBOUND', '2']);
    expect(element.querySelector('video')).toBeNull();
    expect(button(harness, "Can't scan")).toBeUndefined();
    expect(camera.scanBarcodes).not.toHaveBeenCalled();
    expect(element.textContent).toContain('Scanning is done by a SYS_ADMIN or a DOCK_OPERATOR.');
    expectNothingHidden(harness);
  });

  it('stops the camera when the page is left', async () => {
    const harness = await openWork('DOCK_OPERATOR');
    camera.stop.mockClear();

    await harness.navigateByUrl('/docks');
    http.expectOne((req) => req.url === `${API}/locations`).flush({
      items: [],
      page: 1,
      limit: 20,
      total: 0,
    });

    expect(camera.stop).toHaveBeenCalled();
  });

  it('does not load tasks for a user who cannot work the dock', async () => {
    signIn('ADMIN');
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/docks/${DOCK}/routes/${ROUTE}?direction=inbound`);
    flushWork();
    await settle(harness);

    http.expectNone((req) => req.url === `${API}/dock-tasks`);
    expect(root(harness).textContent).toContain('You cannot work this dock.');
    expect(root(harness).querySelector('video')).toBeNull();
    expect(camera.scanBarcodes).not.toHaveBeenCalled();
  });
});
