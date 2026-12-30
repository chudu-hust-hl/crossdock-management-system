import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { environment } from '../../environments/environment';
import {
  DockActionResult,
  DockTask,
  DockTaskRow,
  PointStatus,
  RouteStop,
  RouteView,
} from '../api/api.models';
import { SESSION_STORAGE_KEY } from '../auth/session';
import { signInAs } from '../auth/test-session';
import { DockCamera } from './dock-camera';
import { DOCK_ROUTES } from './docks.routes';

const DOCK = '01DOCK0000000000000000000000';
const ROUTE = '01ROUTE00000000000000000000';
const TASK_1 = '01TASK100000000000000000000';
const TASK_2 = '01TASK200000000000000000000';
const PHOTO_1 = '01PHOTO100000000000000000';
const PHOTO_2 = '01PHOTO200000000000000000';
const ITEM_1 = '01ITEM10000000000000000000';
const ITEM_2 = '01ITEM20000000000000000000';
const API = environment.apiBaseUrl;

/**
 * The route as `GET /routes/:id` returns it. Inbound, the dock is the DROPOFF stop (after a
 * store PICKUP stop); outbound, it is the PICKUP stop (before a store DROPOFF stop).
 */
function view(
  here: 'inbound' | 'outbound' = 'inbound',
  status: PointStatus = 'PENDING',
): RouteView {
  const stop = (
    sequence: number,
    type: 'PICKUP' | 'DROPOFF',
    locationId: string,
    stopStatus: PointStatus,
    shipmentIds: string[],
  ): RouteStop => ({
    sequence,
    type,
    locationId,
    shipmentIds,
    appointment: { from: null, to: null },
    actualWindow: { from: null, to: null },
    status: stopStatus,
    statusChangeLog: [],
  });
  const legs = ['S1', 'S2', 'S9'];
  const stops =
    here === 'inbound'
      ? [
          stop(1, 'PICKUP', '01FROM0000000000000000000000', 'COMPLETED', legs),
          stop(2, 'DROPOFF', DOCK, status, legs),
        ]
      : [
          stop(1, 'PICKUP', DOCK, status, legs),
          stop(2, 'DROPOFF', '01TO000000000000000000000000', 'PENDING', legs),
        ];
  return {
    route: {
      id: ROUTE,
      routeNumber: 'R-0001-1126',
      status: 'IN_PROGRESS',
      driverName: 'Nguyen Van Tai',
      vehiclePlate: '29A-000.01',
      appointment: { from: '2026-11-18T01:00:00.000Z', to: '2026-11-18T05:00:00.000Z' },
      statusChangeLog: [],
      shipmentIds: [],
      stops,
      items: [],
    },
    locations: [],
    shipments: [
      {
        id: 'S1',
        code: 'S-0002-1126',
        status: 'IN_TRANSIT',
        parentId: 'ROOT1',
        customerName: 'Cong ty ABC',
        itemCount: 1,
        lastStop: {
          id: 'STORE-B',
          name: 'Store B',
          address: {
            addressLine1: '1 B Street',
            postalCode: '700000',
            province: 'Ho Chi Minh City',
          },
        },
      },
      {
        id: 'S2',
        code: 'S-0003-1126',
        status: 'IN_TRANSIT',
        parentId: 'ROOT2',
        customerName: null,
        itemCount: 1,
        lastStop: null,
      },
    ],
    warnings: [],
  };
}

function pendingRows(): DockTaskRow[] {
  return [
    ...pairRows({
      scanId: TASK_1,
      photoId: PHOTO_1,
      itemId: ITEM_1,
      itemCode: 'T-0001-1126',
      barcode: 'BC-1',
    }),
    ...pairRows({
      scanId: TASK_2,
      photoId: PHOTO_2,
      itemId: ITEM_2,
      itemCode: 'T-0002-1126',
      barcode: 'BC-2',
      shipmentCode: 'S-0003-1126',
    }),
  ];
}

/** The two PENDING tasks of one item: its scan task and its PHOTO task. */
function pairRows(
  overrides: Pick<DockTaskRow, 'itemId' | 'itemCode' | 'barcode'> &
    Partial<DockTaskRow> & { scanId: string; photoId: string },
): DockTaskRow[] {
  const { scanId, photoId, ...rest } = overrides;
  return [taskRow({ ...rest, id: scanId }), taskRow({ ...rest, id: photoId, type: 'PHOTO' })];
}

function taskRow(
  overrides: Partial<DockTaskRow> & Pick<DockTaskRow, 'id' | 'itemId' | 'itemCode' | 'barcode'>,
): DockTaskRow {
  return {
    type: 'SCAN_INBOUND',
    status: 'PENDING',
    shipmentCode: 'S-0002-1126',
    description: 'Tea',
    itemUnit: 'BOX',
    weight: 1,
    weightUnit: 'KG',
    ...overrides,
  };
}

function dockTask(
  overrides: Partial<DockTask> & Pick<DockTask, 'id' | 'type' | 'status'>,
): DockTask {
  return {
    taskNumber: '0001-1126',
    itemId: ITEM_1,
    routeId: ROUTE,
    locationId: DOCK,
    ...overrides,
  };
}

/** The scan task is completed. The photo task is a separate call, and no pending task comes back. */
function scanResult(taskId = TASK_1): DockActionResult {
  return {
    completedTasks: [dockTask({ id: taskId, type: 'SCAN_INBOUND', status: 'COMPLETED' })],
    pendingTasks: [],
  };
}

/** The photo task is completed. A queue creates the next tasks later. */
function photoResult(photoId = PHOTO_1): DockActionResult {
  return {
    completedTasks: [dockTask({ id: photoId, type: 'PHOTO', status: 'COMPLETED' })],
    pendingTasks: [],
  };
}

function signIn(...roles: string[]): void {
  localStorage.setItem(
    SESSION_STORAGE_KEY,
    JSON.stringify({
      accessToken: 'token',
      expiresAt: Date.now() + 60_000,
      user: {
        id: 'U1',
        fullName: 'Ada',
        email: 'ada@example.com',
        roles,
        status: 'ACTIVE',
        locationIds: [DOCK],
      },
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

/** The tile with this aria-label, or undefined. */
function tile(harness: RouterTestingHarness, label: string): HTMLButtonElement | undefined {
  return [...root(harness).querySelectorAll('button')].find(
    (candidate) => candidate.getAttribute('aria-label') === label,
  );
}

/** A camera that decodes whatever the test passes to `decode`. */
class FakeCamera {
  private onCode: ((code: string) => void) | null = null;
  readonly scanBarcodes = vi.fn(
    async (_video: HTMLVideoElement, onCode: (code: string) => void) => {
      this.onCode = onCode;
    },
  );
  readonly showPhotoCamera = vi.fn(async () => undefined);
  readonly capture = vi.fn(
    async () => new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }),
  );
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

  function flushWork(routeView: RouteView = view()): void {
    http.expectOne(`${API}/routes/${ROUTE}`).flush(routeView);
    http.expectNone((req) => req.url === `${API}/routes`);
  }

  function flushTasks(pending: DockTaskRow[] = pendingRows(), completed: DockTaskRow[] = []): void {
    const requests = http.match((req) => req.url === `${API}/dock-tasks`);
    expect(requests).toHaveLength(1);
    expect(requests[0].request.params.get('locationId')).toBe(DOCK);
    expect(requests[0].request.params.get('routeId')).toBe(ROUTE);
    expect(requests[0].request.params.has('status')).toBe(false);
    requests[0].flush([...pending, ...completed]);
  }

  /**
   * One reload tick after the last task of an item: the route and the task list.
   * The server answers with `pending` and `completed` together, as one list.
   */
  function flushReload(
    stopStatus: PointStatus,
    pending: DockTaskRow[] = [],
    completed: DockTaskRow[] = [],
  ): void {
    vi.advanceTimersByTime(500);
    http.expectOne(`${API}/routes/${ROUTE}`).flush(view('inbound', stopStatus));
    const tasks = http.match((req) => req.url === `${API}/dock-tasks`);
    expect(tasks).toHaveLength(1);
    tasks[0].flush([...pending, ...completed]);
  }

  /** Opens the inbound work page as a user with these roles, with two pending tasks. */
  async function openWork(...roles: string[]): Promise<RouterTestingHarness> {
    signIn(...roles);
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/docks/${DOCK}/routes/${ROUTE}`);
    flushWork();
    flushTasks();
    await settle(harness);
    return harness;
  }

  async function settle(harness: RouterTestingHarness): Promise<void> {
    await harness.fixture.whenStable();
    harness.detectChanges();
  }

  /** Opens Scan for the first item, decodes BC-1, and answers 201. The scanner then closes. */
  async function scanBc1(harness: RouterTestingHarness): Promise<void> {
    tile(harness, 'Scan in T-0001-1126')?.click();
    await settle(harness);
    camera.decode('BC-1');
    const scan = http.expectOne(`${API}/dock-tasks/scan`);
    expect(scan.request.method).toBe('POST');
    expect(scan.request.body).toEqual({ taskId: TASK_1, barcode: 'BC-1' });
    scan.flush(scanResult(), { status: 201, statusText: 'Created' });
    await settle(harness);
  }

  function buttons(harness: RouterTestingHarness, label: string): HTMLButtonElement[] {
    return [...root(harness).querySelectorAll('button')].filter(
      (candidate) => candidate.textContent?.trim() === label,
    );
  }

  /** The tiles whose aria-label starts with this caption and that can be pressed. */
  function liveTiles(harness: RouterTestingHarness, caption: string): HTMLButtonElement[] {
    return [...root(harness).querySelectorAll(`button.tile[aria-label^="${caption} "]`)].filter(
      (candidate) => !(candidate as HTMLButtonElement).disabled,
    ) as HTMLButtonElement[];
  }

  it('shows one card per shipment with the customer, the last stop, and a row per item', async () => {
    const harness = await openWork('DOCK_OPERATOR');

    const element = root(harness);
    const text = element.textContent ?? '';
    expect(text).toContain('R-0001-1126');
    expect(text).toContain('inbound PENDING');
    expect(text).toContain('PENDING');
    expect(text).toContain('BC-1');
    expect(text).toContain('Tea');
    expect(text).toContain('1 KG');
    expect(text).toContain('2 to scan');
    expect(text).toContain('2 photo due');
    expect(text).toContain('0 done');
    expect(text).toContain('Reprint');
    expect(text).not.toContain('Not arrived');
    expect(text).not.toContain('You cannot work this dock.');
    expect(element.querySelector('table')).toBeNull();

    const cards = [...element.querySelectorAll('.card')];
    expect(cards).toHaveLength(2);
    expect(cards.map((card) => card.querySelector('.shipment-number')?.textContent)).toEqual([
      '1',
      '2',
    ]);
    expect(cards[0].querySelector('h2')?.textContent).toBe('S-0002-1126');
    // The code opens the booking of the leg, never the leg.
    expect(cards[0].querySelector('h2 a')?.getAttribute('href')).toBe('/shipments/ROOT1');
    expect(cards[1].querySelector('h2 a')?.getAttribute('href')).toBe('/shipments/ROOT2');
    expect(cards[0].textContent).toContain('1 item');
    expect(cards[0].textContent).toContain('Customer');
    expect(cards[0].textContent).toContain('Cong ty ABC');
    expect(cards[0].textContent).toContain('Last stop');
    expect(cards[0].textContent).toContain('Store B – Ho Chi Minh City');
    expect(cards[0].textContent).toContain('T-0001-1126');
    expect(cards[1].querySelector('h2')?.textContent).toBe('S-0003-1126');
    expect(cards[1].querySelector('dd')?.textContent).toBe('–');
    expect(cards[1].textContent).toContain('T-0002-1126');

    // Every item has its three tiles, with a red dot on the two that are work to do.
    for (const code of ['T-0001-1126', 'T-0002-1126']) {
      for (const caption of ['Scan in', 'Photo', 'Missing']) {
        expect(tile(harness, `${caption} ${code}`)?.disabled).toBe(false);
      }
      expect(tile(harness, `Scan in ${code}`)?.querySelector('.dot')).not.toBeNull();
      expect(tile(harness, `Photo ${code}`)?.querySelector('.dot')).not.toBeNull();
      expect(tile(harness, `Scan in ${code}`)?.classList.contains('done')).toBe(false);
    }
    expect(button(harness, 'Bulk scan')).toBeDefined();
    expect(element.querySelector('input[type="file"]')).toBeNull();
    expect(element.querySelector('video')).toBeNull();
    expect(camera.scanBarcodes).not.toHaveBeenCalled();

    const links = [...element.querySelectorAll('a')].map((link) => link.getAttribute('href'));
    expect(links).toContain(`/docks/${DOCK}`);
    expect(links).toContain(`/routes/${ROUTE}`);
  });

  it('lists items that have not reached this dock on an outbound page', async () => {
    signIn('DOCK_OPERATOR');
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/docks/${DOCK}/routes/${ROUTE}`);
    const routeView = view('outbound');
    routeView.route.items = [
      {
        itemId: ITEM_1,
        shipmentId: 'S1',
        itemCode: 'T-0001-1126',
        barcode: 'BC-1',
      },
      {
        itemId: '01ITEM30000000000000000000',
        shipmentId: 'S9',
        itemCode: 'T-0009-1126',
        barcode: 'BC-9',
        description: 'Rice',
        itemUnit: 'BAG',
        weight: 5,
        weightUnit: 'KG',
      },
    ];
    routeView.shipments = [{ id: 'S9', code: 'S-0009-1126' } as RouteView['shipments'][number]];
    expect(routeView.shipments).toHaveLength(1);
    flushWork(routeView);
    flushTasks(
      [
        taskRow({
          id: TASK_1,
          itemId: ITEM_1,
          itemCode: 'T-0001-1126',
          barcode: 'BC-1',
          type: 'SCAN_OUTBOUND',
        }),
        taskRow({
          id: PHOTO_1,
          itemId: ITEM_1,
          itemCode: 'T-0001-1126',
          barcode: 'BC-1',
          type: 'PHOTO',
        }),
      ],
      [
        taskRow({
          id: '01EXCEPTION000000000000000',
          itemId: ITEM_2,
          itemCode: 'T-0002-1126',
          barcode: 'BC-2',
          type: 'EXCEPTION',
          status: 'COMPLETED',
        }),
      ],
    );
    await settle(harness);

    expect(root(harness).querySelector('table')).toBeNull();
    expect(root(harness).querySelector('.card')).not.toBeNull();
    expect(tile(harness, 'Scan out T-0001-1126')?.disabled).toBe(false);
    // The item that has not reached this dock cannot be handled here, not even marked
    // missing: a loss on the way is marked on the inbound page when its truck arrives.
    expect(tile(harness, 'Scan out T-0009-1126')?.disabled).toBe(true);
    expect(tile(harness, 'Photo T-0009-1126')?.disabled).toBe(true);
    expect(tile(harness, 'Missing T-0009-1126')?.disabled).toBe(true);
    expect(tile(harness, 'Scan out T-0009-1126')?.querySelector('.dot')).toBeNull();
    expect(root(harness).querySelector('[data-kind="missing"]')?.textContent).toContain('Missing');
    expect(root(harness).textContent).toContain('Not arrived');
    expect(root(harness).textContent).not.toContain('Assign');
    expect(root(harness).textContent).toContain('BC-9');
    expect(root(harness).textContent).toContain('S-0009-1126');
    expect(root(harness).textContent).toContain('Rice');
    expect(root(harness).textContent).not.toContain('BC-2');
  });

  it('assigns a barcode, prints the label, scans the item at once, and does not reload the stop', async () => {
    signIn('DOCK_OPERATOR');
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/docks/${DOCK}/routes/${ROUTE}`);
    flushWork();
    flushTasks(
      pairRows({
        scanId: TASK_1,
        photoId: PHOTO_1,
        itemId: ITEM_1,
        itemCode: 'T-0001-1126',
        barcode: null,
      }),
    );
    await settle(harness);

    expect(root(harness).textContent).toContain('1 to label');
    expect(root(harness).textContent).toContain('–');
    expect(tile(harness, 'Assign T-0001-1126')?.disabled).toBe(false);
    expect(tile(harness, 'Scan in T-0001-1126')).toBeUndefined();
    expect(button(harness, 'Reprint')).toBeUndefined();
    expect(button(harness, 'Bulk scan')).toBeUndefined();
    expect(camera.scanBarcodes).not.toHaveBeenCalled();

    const labels: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      labels.push(blob as Blob);
      return 'blob:label';
    });
    vi.spyOn(window, 'open').mockImplementation(() => {
      return {
        addEventListener: (): void => undefined,
        print: (): void => undefined,
      } as unknown as Window;
    });

    tile(harness, 'Assign T-0001-1126')?.click();
    const posted = http.expectOne(`${API}/dock-tasks/barcode`);
    expect(posted.request.body).toEqual({ taskId: TASK_1 });
    posted.flush({ barcode: 'B-0001-1126' });
    await settle(harness);

    // The operator picked this item, so the new barcode is scanned for it without a scanner.
    const scan = http.expectOne(`${API}/dock-tasks/scan`);
    expect(scan.request.body).toEqual({ taskId: TASK_1, barcode: 'B-0001-1126' });
    scan.flush(scanResult(), { status: 201, statusText: 'Created' });
    await settle(harness);

    expect(tile(harness, 'Assign T-0001-1126')).toBeUndefined();
    expect(tile(harness, 'Scan in T-0001-1126')?.classList.contains('done')).toBe(true);
    expect(root(harness).textContent).toContain('B-0001-1126');
    expect(root(harness).querySelector('video')).toBeNull();
    expect(camera.scanBarcodes).not.toHaveBeenCalled();
    const label = await labels[0].text();
    expect(label).toContain('T-0001-1126');
    expect(label).toContain('B-0001-1126');
    expect(label).toContain('S-0002-1126');
    expect(label).toContain('R-0001-1126');
    expect(label).toContain('<svg');
    vi.mocked(window.open).mockRestore();
    vi.mocked(URL.createObjectURL).mockRestore();

    vi.advanceTimersByTime(5000);
    http.expectNone((req) => req.url === `${API}/routes`);
  });

  it('lets an unlabelled item be assigned at its scan-out, as after a loss on arrival', async () => {
    signIn('DOCK_OPERATOR');
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/docks/${DOCK}/routes/${ROUTE}`);
    flushWork();
    flushTasks(
      pairRows({
        scanId: TASK_1,
        photoId: PHOTO_1,
        itemId: ITEM_1,
        itemCode: 'T-0001-1126',
        barcode: null,
        type: 'SCAN_OUTBOUND',
      }),
    );
    await settle(harness);

    expect(tile(harness, 'Assign T-0001-1126')?.disabled).toBe(false);
    expect(tile(harness, 'Scan out T-0001-1126')).toBeUndefined();
    expect(root(harness).textContent).toContain('1 to label');
  });

  it('shows the stored photo of a finished item to a dock manager, and closes it', async () => {
    signIn('DOCK_MANAGER');
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/docks/${DOCK}/routes/${ROUTE}`);
    flushWork();
    const done = {
      itemId: ITEM_1,
      itemCode: 'T-0001-1126',
      barcode: 'BC-1',
      status: 'COMPLETED' as const,
    };
    flushTasks([
      taskRow({ ...done, id: TASK_1 }),
      taskRow({ ...done, id: PHOTO_1, type: 'PHOTO' }),
    ]);
    await settle(harness);

    expect(tile(harness, 'Photo T-0001-1126')?.disabled).toBe(false);
    tile(harness, 'Photo T-0001-1126')?.click();
    const request = http.expectOne(`${API}/dock-tasks/${PHOTO_1}/photo`);
    expect(request.request.responseType).toBe('blob');
    request.flush(new Blob(['x'], { type: 'image/jpeg' }));
    await settle(harness);

    expect(root(harness).querySelector('img[alt="Stored photo of the item"]')).not.toBeNull();
    button(harness, 'Close')?.click();
    await settle(harness);
    expect(root(harness).querySelector('img[alt="Stored photo of the item"]')).toBeNull();
  });

  it('keeps the camera open for a code that is not on this route', async () => {
    const harness = await openWork('DOCK_OPERATOR');
    tile(harness, 'Scan in T-0001-1126')?.click();
    await settle(harness);
    camera.stop.mockClear();

    camera.decode('NOT-HERE');
    harness.detectChanges();
    expect(root(harness).textContent).toContain('Not on this route');
    expect(camera.stop).not.toHaveBeenCalled();
    http.expectNone(`${API}/dock-tasks/scan`);

    camera.decode('BC-2');
    harness.detectChanges();
    http.expectNone(`${API}/dock-tasks/scan`);
  });

  it('checks the scan tile and does not reload the stop when the scan task is completed', async () => {
    const harness = await openWork('DOCK_OPERATOR');
    tile(harness, 'Scan in T-0001-1126')?.click();
    await settle(harness);

    camera.decode('BC-1');
    expect(camera.stop).toHaveBeenCalled();
    harness.detectChanges();
    expect(button(harness, "Can't scan")?.disabled).toBe(true);
    const scan = http.expectOne(`${API}/dock-tasks/scan`);
    expect(scan.request.body).toEqual({ taskId: TASK_1, barcode: 'BC-1' });
    scan.flush(scanResult(), { status: 201, statusText: 'Created' });
    await settle(harness);

    const scanTile = tile(harness, 'Scan in T-0001-1126')!;
    expect(scanTile.classList.contains('done')).toBe(true);
    expect(scanTile.disabled).toBe(true);
    expect(scanTile.querySelector('.dot')).toBeNull();
    expect(scanTile.querySelector('.mark')?.textContent).toBe('✓');
    expect(tile(harness, 'Photo T-0001-1126')?.disabled).toBe(false);
    expect(tile(harness, 'Photo T-0001-1126')?.classList.contains('done')).toBe(false);
    expect(root(harness).textContent).toContain('BC-1');
    expect(button(harness, 'Shutter')).toBeUndefined();
    expect(button(harness, 'Skip')).toBeUndefined();
    expect(camera.showPhotoCamera).not.toHaveBeenCalled();
    expect(root(harness).querySelector('video')).toBeNull();

    vi.advanceTimersByTime(5000);
    http.expectNone((req) => req.url === `${API}/routes`);
  });

  it('reloads the stop at most six times after the photo', async () => {
    const harness = await openWork('SYS_ADMIN');
    await scanBc1(harness);
    tile(harness, 'Photo T-0001-1126')?.click();
    await settle(harness);
    button(harness, 'Shutter')?.click();
    await settle(harness);
    button(harness, 'Save')?.click();
    http.expectOne(`${API}/dock-tasks/photo`).flush(photoResult());
    await settle(harness);

    for (let reload = 0; reload < 6; reload++) {
      flushReload('PENDING', pendingRows().slice(2));
    }
    vi.advanceTimersByTime(5000);
    http.expectNone((req) => req.url === `${API}/routes`);
    http.expectNone((req) => req.url === `${API}/dock-tasks`);
  });

  it('leaves the rows as they were and shows the error when the scan fails', async () => {
    const harness = await openWork('DOCK_OPERATOR');
    tile(harness, 'Scan in T-0001-1126')?.click();
    await settle(harness);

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
    expect(liveTiles(harness, 'Scan in')).toHaveLength(2);
    expect(element.textContent).toContain('BC-1');

    // The camera stays closed until Scan again, so the same code is not resent.
    expect(camera.scanBarcodes).toHaveBeenCalledTimes(1);
    button(harness, 'Scan again')?.click();
    await settle(harness);
    expect(camera.scanBarcodes).toHaveBeenCalledTimes(2);
  });

  it("checks and sends a typed code through the same function after Can't scan", async () => {
    const harness = await openWork('DOCK_OPERATOR');
    button(harness, 'Bulk scan')?.click();
    await settle(harness);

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
    expect(scan.request.body).toEqual({ taskId: TASK_2, barcode: 'BC-2' });
    expect((element.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(
      true,
    );
    scan.flush(scanResult(TASK_2), { status: 201, statusText: 'Created' });
    await settle(harness);
    expect(tile(harness, 'Scan in T-0002-1126')?.classList.contains('done')).toBe(true);
    expect(tile(harness, 'Photo T-0002-1126')?.disabled).toBe(false);
    expect(liveTiles(harness, 'Scan in')).toHaveLength(1);
    expect(button(harness, 'Shutter')).toBeUndefined();
    expect(element.textContent).toContain('BC-2');
    expect(button(harness, 'Skip')).toBeUndefined();
  });

  it('takes a photo, keeps the preview when saving fails, and saves it as a JPEG Blob', async () => {
    const harness = await openWork('DOCK_OPERATOR');
    await scanBc1(harness);
    tile(harness, 'Photo T-0001-1126')?.click();
    await settle(harness);
    const element = root(harness);

    expect(camera.showPhotoCamera).toHaveBeenCalledWith(element.querySelector('video'));
    expect(element.querySelector('video')?.hidden).toBe(false);
    // Closing the photo screen saves nothing, so the button says Cancel, not Done.
    expect(button(harness, 'Cancel')).toBeDefined();
    expect(button(harness, 'Done')).toBeUndefined();

    button(harness, 'Shutter')?.click();
    await settle(harness);
    expect(camera.capture).toHaveBeenCalled();
    expect(element.querySelector('img')?.getAttribute('src')).toBe('blob:preview');
    expect(button(harness, 'Retake')).toBeDefined();
    expect(button(harness, 'Cancel')).toBeDefined();
    expect(element.querySelector('input[type="file"]')).toBeNull();

    button(harness, 'Save')?.click();
    harness.detectChanges();
    expect(button(harness, 'Save')?.disabled).toBe(true);
    const failed = http.expectOne(`${API}/dock-tasks/photo`);
    failed.flush(
      { statusCode: 404, message: 'No PENDING photo task' },
      { status: 404, statusText: 'Not Found' },
    );
    await settle(harness);
    expect(element.textContent).toContain('404: No PENDING photo task');
    expect(element.querySelector('img')?.getAttribute('src')).toBe('blob:preview');

    button(harness, 'Save')?.click();
    const saved = http.expectOne(`${API}/dock-tasks/photo`);
    const form = saved.request.body as FormData;
    expect(form.get('taskId')).toBe(PHOTO_1);
    expect(form.get('scanTaskId')).toBeNull();
    const photo = form.get('photo') as File;
    expect(photo).toBeInstanceOf(Blob);
    expect(photo.type).toBe('image/jpeg');
    saved.flush(photoResult());
    await settle(harness);

    expect(element.querySelector('img')).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview');
    // Both tiles of the item are checked and its row is finished.
    expect(tile(harness, 'Scan in T-0001-1126')?.classList.contains('done')).toBe(true);
    expect(tile(harness, 'Photo T-0001-1126')?.classList.contains('done')).toBe(true);
    expect(element.querySelector('.dock-item.finished')?.textContent).toContain('Scanned');
    expect(element.textContent).toContain('1 done');
    expect(liveTiles(harness, 'Scan in')).toHaveLength(1);
    expect(camera.scanBarcodes).toHaveBeenCalledTimes(1);

    // A queue created the next tasks meanwhile: the reload brings them in.
    const next = pairRows({
      scanId: '01TASK300000000000000000000',
      photoId: '01PHOTO300000000000000000',
      itemId: ITEM_1,
      itemCode: 'T-0001-1126',
      barcode: 'BC-1',
      type: 'SCAN_OUTBOUND',
    });
    flushReload('PROCESSING', [...pendingRows().slice(2), ...next]);
    await settle(harness);
    expect(element.querySelector('h1 .status')?.textContent).toBe('PROCESSING');
    vi.advanceTimersByTime(5000);
    http.expectNone((req) => req.url === `${API}/routes`);
    http.expectNone((req) => req.url === `${API}/dock-tasks`);
  });

  it('takes the photo before the scan: either order finishes the item', async () => {
    const harness = await openWork('DOCK_OPERATOR');
    tile(harness, 'Photo T-0001-1126')?.click();
    await settle(harness);
    button(harness, 'Shutter')?.click();
    await settle(harness);
    button(harness, 'Save')?.click();
    const saved = http.expectOne(`${API}/dock-tasks/photo`);
    expect((saved.request.body as FormData).get('taskId')).toBe(PHOTO_1);
    saved.flush(photoResult());
    await settle(harness);

    // The photo alone does not finish the item: no reload yet, the scan is still to do.
    expect(tile(harness, 'Photo T-0001-1126')?.classList.contains('done')).toBe(true);
    expect(tile(harness, 'Scan in T-0001-1126')?.disabled).toBe(false);
    vi.advanceTimersByTime(5000);
    http.expectNone((req) => req.url === `${API}/routes`);

    tile(harness, 'Scan in T-0001-1126')?.click();
    await settle(harness);
    camera.decode('BC-1');
    http
      .expectOne(`${API}/dock-tasks/scan`)
      .flush(scanResult(), { status: 201, statusText: 'Created' });
    await settle(harness);

    expect(root(harness).querySelector('.dock-item.finished')?.textContent).toContain('Scanned');
    flushReload('COMPLETED', pendingRows().slice(2));
  });

  it('shows the cards and Missing, but not the scan or photo tiles, to a dock manager', async () => {
    const harness = await openWork('DOCK_MANAGER');

    const element = root(harness);
    expect(element.textContent).toContain('BC-1');
    expect(element.textContent).toContain('S-0002-1126');
    expect(tile(harness, 'Missing T-0001-1126')?.disabled).toBe(false);
    expect(tile(harness, 'Scan in T-0001-1126')?.disabled).toBe(true);
    expect(tile(harness, 'Photo T-0001-1126')?.disabled).toBe(true);
    expect(button(harness, 'Reprint')).toBeDefined();
    expect(element.querySelector('table')).toBeNull();
    expect(element.querySelector('.card')).not.toBeNull();
    expect(button(harness, 'Bulk scan')).toBeUndefined();
    expect(element.querySelector('video')).toBeNull();
    expect(button(harness, "Can't scan")).toBeUndefined();
    expect(camera.scanBarcodes).not.toHaveBeenCalled();
  });

  it('requires a note, then marks the row missing and reloads the stop', async () => {
    const harness = await openWork('DOCK_OPERATOR');
    tile(harness, 'Missing T-0001-1126')?.click();
    harness.detectChanges();
    const form = root(harness).querySelector('form.inline') as HTMLFormElement;
    const note = form.querySelector('input') as HTMLInputElement;
    note.value = '   ';
    form.dispatchEvent(new Event('submit'));
    harness.detectChanges();
    http.expectNone(`${API}/dock-tasks/missing`);

    note.value = 'Not on the truck';
    form.dispatchEvent(new Event('submit'));
    const posted = http.expectOne(`${API}/dock-tasks/missing`);
    expect(posted.request.body).toEqual({
      routeId: ROUTE,
      locationId: DOCK,
      itemId: ITEM_1,
      note: 'Not on the truck',
    });
    posted.flush({
      completedTasks: [
        dockTask({ id: TASK_1, type: 'SCAN_INBOUND', status: 'COMPLETED' }),
        dockTask({ id: PHOTO_1, type: 'PHOTO', status: 'COMPLETED' }),
        dockTask({ id: '01EXCEPTION000000000000000', type: 'EXCEPTION', status: 'COMPLETED' }),
      ],
      pendingTasks: [],
    });
    await settle(harness);

    const missing = root(harness).querySelector('[data-kind="missing"]');
    expect(missing?.textContent).toContain('Missing');
    expect(missing?.querySelector('.tile')).toBeNull();
    expect(liveTiles(harness, 'Scan in')).toHaveLength(1);
    expect(root(harness).textContent).toContain('1 done');
    flushReload('PROCESSING', pendingRows().slice(2));
  });

  /** Item 1 was marked missing here: its pair is closed and an EXCEPTION task is open. */
  function missingRows(): DockTaskRow[] {
    const closed = { status: 'COMPLETED' as const, metadata: { reason: 'MISSING' } };
    const base = { itemId: ITEM_1, itemCode: 'T-0001-1126', barcode: 'BC-1' };
    return [
      taskRow({ ...base, ...closed, id: TASK_1 }),
      taskRow({ ...base, ...closed, id: PHOTO_1, type: 'PHOTO' }),
      taskRow({ ...base, ...closed, id: '01EXCEPTION000000000000000', type: 'EXCEPTION' }),
    ];
  }

  it('shows Found for an item marked missing here and sends it; its new pair then replaces Missing', async () => {
    signIn('DOCK_OPERATOR');
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/docks/${DOCK}/routes/${ROUTE}`);
    flushWork();
    flushTasks(missingRows());
    await settle(harness);

    expect(root(harness).querySelector('[data-kind="missing"]')).not.toBeNull();
    expect(liveTiles(harness, 'Scan in')).toHaveLength(0);
    button(harness, 'Found')?.click();
    const posted = http.expectOne(`${API}/dock-tasks/found`);
    expect(posted.request.method).toBe('POST');
    expect(posted.request.body).toEqual({ routeId: ROUTE, locationId: DOCK, itemId: ITEM_1 });
    posted.flush({ completedTasks: [], pendingTasks: [] }, { status: 201, statusText: 'Created' });
    await settle(harness);

    // The API resolved the EXCEPTION task and created a new pair next to the closed one.
    const resolved = missingRows();
    resolved[2] = {
      ...resolved[2],
      metadata: { reason: 'MISSING', foundAt: '2026-11-18T01:00:00Z' },
    };
    flushReload(
      'PROCESSING',
      pairRows({
        scanId: 'NEWSCAN',
        photoId: 'NEWPHOTO',
        itemId: ITEM_1,
        itemCode: 'T-0001-1126',
        barcode: 'BC-1',
      }),
      resolved,
    );
    await settle(harness);

    expect(root(harness).querySelector('[data-kind="missing"]')).toBeNull();
    expect(liveTiles(harness, 'Scan in')).toHaveLength(1);
    expect(button(harness, 'Found')).toBeUndefined();
  });

  it('shows the error and keeps Found when the API refuses', async () => {
    signIn('DOCK_OPERATOR');
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/docks/${DOCK}/routes/${ROUTE}`);
    flushWork();
    flushTasks(missingRows());
    await settle(harness);

    button(harness, 'Found')?.click();
    http
      .expectOne(`${API}/dock-tasks/found`)
      .flush(
        { message: 'Item T-0001-1126 is not EXCEPTION' },
        { status: 409, statusText: 'Conflict' },
      );
    await settle(harness);

    expect(root(harness).textContent).toContain('Item T-0001-1126 is not EXCEPTION');
    expect(button(harness, 'Found')).toBeDefined();
  });

  it('offers Found to a dock manager at their own dock', async () => {
    signIn('DOCK_MANAGER');
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/docks/${DOCK}/routes/${ROUTE}`);
    flushWork();
    flushTasks(missingRows());
    await settle(harness);

    expect(root(harness).querySelector('[data-kind="missing"]')).not.toBeNull();
    expect(button(harness, 'Found')).toBeDefined();
  });

  it('sends an operator of another dock to the dock list instead of the work page', async () => {
    signInAs(['DOCK_OPERATOR'], ['01OTHERDOCK00000000000000']);
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/docks/${DOCK}/routes/${ROUTE}`);

    http.expectNone(`${API}/routes/${ROUTE}`);
    http.expectNone((req) => req.url === `${API}/dock-tasks`);
    http.expectOne(`${API}/locations/01OTHERDOCK00000000000000`).flush({
      id: '01OTHERDOCK00000000000000',
      name: 'Other Dock',
      type: 'CROSS_DOCK',
      address: {},
      status: 'ACTIVE',
    });
    expect(TestBed.inject(Router).url).toBe('/docks');
  });

  it('stops the camera when the page is left', async () => {
    const harness = await openWork('DOCK_OPERATOR');
    camera.stop.mockClear();

    await harness.navigateByUrl('/docks');
    http.expectOne(`${API}/locations/${DOCK}`).flush({
      id: DOCK,
      name: 'Hanoi Dock',
      type: 'CROSS_DOCK',
      address: {},
      status: 'ACTIVE',
    });

    expect(camera.stop).toHaveBeenCalled();
  });

  it('does not load tasks for a user who cannot work the dock', async () => {
    signIn('ADMIN');
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/docks/${DOCK}/routes/${ROUTE}`);
    flushWork();
    await settle(harness);

    http.expectNone((req) => req.url === `${API}/dock-tasks`);
    expect(root(harness).textContent).toContain('You cannot work this dock.');
    expect(root(harness).querySelector('video')).toBeNull();
    expect(camera.scanBarcodes).not.toHaveBeenCalled();
  });
});
