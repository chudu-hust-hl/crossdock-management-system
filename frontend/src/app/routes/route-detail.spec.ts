import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { environment } from '../../environments/environment';
import { LocationType, PointStatus, RouteView } from '../api/api.models';
import { SESSION_STORAGE_KEY } from '../auth/session';
import { signInAs } from '../auth/test-session';
import { RouteDetail } from './route-detail';
import { RouteList } from './route-list';
import { StopOrderEditor } from './stop-order-editor';

const ROUTE_ID = '01ROUTE00000000000000000000';
const FROM = '01FROM0000000000000000000000';
const TO = '01TO000000000000000000000000';
const CHILD = '01CHILD000000000000000000000';
const CHILD_2 = '01CHILD200000000000000000000';

interface Options {
  status?: RouteView['route']['status'];
  /** Types of the Locations of the first (PICKUP) and last (DROPOFF) stop. */
  ends?: { from?: LocationType; to?: LocationType };
  /** Status of the PICKUP and of the DROPOFF stop. */
  stops?: { from?: PointStatus; to?: PointStatus };
  warnings?: string[];
  /** A second leg on the route, so that a leg may be taken off. */
  twoLegs?: boolean;
}

function view(options: Options = {}): RouteView {
  const fromType = options.ends?.from ?? 'CROSS_DOCK';
  const toType = options.ends?.to ?? 'CROSS_DOCK';
  return {
    route: {
      id: ROUTE_ID,
      routeNumber: 'R-0001-1126',
      status: options.status ?? 'PLANNED',
      driverName: 'Nguyen Van Tai',
      vehiclePlate: '29A-000.01',
      appointment: { from: '2026-11-18T01:00:00.000Z', to: '2026-11-18T05:00:00.000Z' },
      statusChangeLog: [{ planned: { when: '2026-11-17T08:00:00.000Z' } }],
      shipmentIds: options.twoLegs ? [CHILD, CHILD_2] : [CHILD],
      stops: [
        stop(2, TO, 'DROPOFF', options.stops?.to ?? 'PENDING'),
        stop(1, FROM, 'PICKUP', options.stops?.from ?? 'PENDING'),
      ],
      items: [{ itemId: 'ITEM', shipmentId: CHILD, itemCode: 'T-0001-1126', barcode: 'BC-1' }],
    },
    locations: [
      {
        id: FROM,
        name: fromType === 'STORE' ? 'Hanoi Store' : 'Hanoi Dock',
        type: fromType,
        address: { addressLine1: '1 Dai Co Viet', postalCode: '10000', province: 'Hanoi' },
      },
      {
        id: TO,
        name: toType === 'STORE' ? 'Da Nang Store' : 'Da Nang Dock',
        type: toType,
        address: { addressLine1: '2 Bach Dang', postalCode: '50000', province: 'Da Nang' },
      },
    ],
    shipments: [
      {
        id: CHILD,
        code: 'S-0002-1126',
        status: 'CREATED',
        parentId: 'ROOT',
        customerName: 'Cong ty ABC',
        itemCount: 1,
      },
      ...(options.twoLegs
        ? [
            {
              id: CHILD_2,
              code: 'S-0003-1126',
              status: 'CREATED' as const,
              parentId: 'ROOT_2',
              customerName: 'Cong ty XYZ',
              itemCount: 1,
            },
          ]
        : []),
    ],
    warnings: options.warnings ?? [],
  };
}

function stop(
  sequence: number,
  locationId: string,
  type: 'PICKUP' | 'DROPOFF',
  status: PointStatus,
): RouteView['route']['stops'][number] {
  return {
    sequence,
    locationId,
    type,
    shipmentIds: [CHILD],
    appointment: { from: null, to: null },
    actualWindow: { from: null, to: null },
    status,
    statusChangeLog: [{ pending: { when: '2026-11-17T08:00:00.000Z' } }],
  };
}

function root(harness: RouterTestingHarness): HTMLElement {
  const element = harness.routeNativeElement;
  if (!element) {
    throw new Error('The route has no element');
  }
  return element;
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
        locationIds: [FROM, TO],
      },
    }),
  );
}

describe('RouteDetail', () => {
  let http: HttpTestingController;
  const routeUrl = `${environment.apiBaseUrl}/routes/${ROUTE_ID}`;

  beforeEach(() => {
    localStorage.removeItem(SESSION_STORAGE_KEY);
    // Only the reload interval is faked, so the harness keeps its real timeouts.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'routes', component: RouteList },
          { path: 'routes/:id', component: RouteDetail },
        ]),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    localStorage.removeItem(SESSION_STORAGE_KEY);
    vi.useRealTimers();
    http.verify();
  });

  async function open(options: Options = {}): Promise<RouterTestingHarness> {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/routes/${ROUTE_ID}`);
    http.expectOne(routeUrl).flush(view(options));
    await harness.fixture.whenStable();
    harness.detectChanges();
    return harness;
  }

  async function settle(harness: RouterTestingHarness): Promise<void> {
    await harness.fixture.whenStable();
    harness.detectChanges();
  }

  it('shows the stops in sequence order with type, status and log, the legs and the items', async () => {
    signIn('DOCK_MANAGER');
    const harness = await open({
      warnings: ['S-0002-1126 leaves before the previous hop arrives'],
    });
    const text = root(harness).textContent ?? '';

    expect(text).toContain('R-0001-1126');
    expect(text).toContain('Nguyen Van Tai');
    // The history is behind an icon: not in the text until it is pressed.
    expect(text).not.toContain('planned');
    expect(text).toContain('S-0002-1126 leaves before the previous hop arrives');
    const cards = [...root(harness).querySelectorAll('section.card h2')].map((heading) =>
      heading.textContent?.replace(/\s+/g, ' ').trim(),
    );
    expect(cards.slice(0, 2)).toEqual(['Stop 1 · PICKUP PENDING', 'Stop 2 · DROPOFF PENDING']);
    const shipmentLinks = [...root(harness).querySelectorAll('a[href^="/shipments/"]')].map(
      (link) => [link.textContent?.trim(), link.getAttribute('href')],
    );
    // One link per stop, and one in the item list: each opens the booking.
    expect(shipmentLinks).toEqual([
      ['S-0002-1126', '/shipments/ROOT'],
      ['S-0002-1126', '/shipments/ROOT'],
      ['S-0002-1126', '/shipments/ROOT'],
    ]);
    expect(text).toContain('T-0001-1126');
    expect(text).toContain('BC-1');
  });

  it('shows the history of the route and of a stop only from their clock icons', async () => {
    signIn('DOCK_MANAGER');
    const harness = await open();
    const element = root(harness);
    expect(element.querySelector('.seq-pop')).toBeNull();
    (element.querySelector('h1 button[aria-label="Status history"]') as HTMLButtonElement).click();
    harness.detectChanges();
    expect(element.querySelector('h1 .seq-pop')?.textContent).toContain('planned');
    element.querySelector('dl')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    harness.detectChanges();
    expect(element.querySelector('.seq-pop')).toBeNull();
    expect(
      element.querySelectorAll('section.card h2 button[aria-label="Status history"]').length,
    ).toBe(2);
  });

  it('has no scan-in or scan-out link: the dock staff open the dock work page themselves', async () => {
    signIn('ADMIN');
    const harness = await open();
    const hrefs = [...root(harness).querySelectorAll('a')].map((anchor) =>
      anchor.getAttribute('href'),
    );
    expect(hrefs.some((href) => href?.startsWith('/docks/'))).toBe(false);
  });

  describe('who may change the route', () => {
    it('offers Add shipments, reorder, remove and Mark failed to a dock manager on a PLANNED route', async () => {
      signIn('DOCK_MANAGER');
      const harness = await open({ twoLegs: true });
      const element = root(harness);
      expect(namedButton(element, 'Add shipments')).toBeTruthy();
      expect(element.querySelector('button[aria-label="Edit stop order"]')).toBeTruthy();
      expect(element.querySelector('button[aria-label="Remove S-0002-1126"]')).toBeTruthy();
      expect(namedButton(element, 'Mark failed')).toBeTruthy();
    });

    it('hides Add shipments, reorder and remove when the route is not PLANNED, but keeps Mark failed', async () => {
      signIn('DOCK_MANAGER');
      const harness = await open({ status: 'IN_PROGRESS' });
      const element = root(harness);
      expect(namedButton(element, 'Add shipments')).toBeUndefined();
      expect(element.querySelector('button[aria-label="Edit stop order"]')).toBeNull();
      expect(element.querySelector('button[aria-label^="Remove"]')).toBeNull();
      expect(namedButton(element, 'Mark failed')).toBeTruthy();
    });

    it('offers the route tools to an ADMIN', async () => {
      signIn('ADMIN');
      const harness = await open();
      const element = root(harness);
      expect(namedButton(element, 'Add shipments')).toBeTruthy();
      expect(namedButton(element, 'Mark failed')).toBeTruthy();
    });

    it('offers nothing to a DOCK_OPERATOR', async () => {
      signIn('DOCK_OPERATOR');
      const harness = await open();
      const element = root(harness);
      expect(namedButton(element, 'Add shipments')).toBeUndefined();
      expect(namedButton(element, 'Mark failed')).toBeUndefined();
      expect(element.querySelector('.stop-tools')).toBeNull();
    });

    it('does not offer Mark failed on a COMPLETED or FAILED stop', async () => {
      signIn('SYS_ADMIN');
      const harness = await open({ stops: { from: 'COMPLETED', to: 'FAILED' } });
      expect(namedButton(root(harness), 'Mark failed')).toBeUndefined();
    });
  });

  describe('adding shipments', () => {
    async function openAdd(): Promise<RouterTestingHarness> {
      signIn('SYS_ADMIN');
      const harness = await open();
      namedButton(root(harness), 'Add shipments')?.click();
      harness.detectChanges();
      return harness;
    }

    function type(harness: RouterTestingHarness, text: string): void {
      const box = root(harness).querySelector('textarea[name="codes"]') as HTMLTextAreaElement;
      box.value = text;
      box.dispatchEvent(new Event('input'));
      harness.detectChanges();
    }

    it('sends one PUT with the typed codes, trimmed, upper case and each once, and reloads the route', async () => {
      const harness = await openAdd();
      const add = namedButton(root(harness).querySelector('section.card') as HTMLElement, 'Add')!;
      expect(add.disabled).toBe(true);
      type(harness, ' s-0004-1126,S-0005-1126\n s-0004-1126  ,, ');
      expect(add.disabled).toBe(false);

      add.click();
      const put = http.expectOne({ method: 'PUT', url: routeUrl });
      expect(put.request.body).toEqual({ addShipmentCodes: ['S-0004-1126', 'S-0005-1126'] });
      put.flush(view());
      http.expectOne({ method: 'GET', url: routeUrl }).flush(view());
      await settle(harness);
      expect(root(harness).querySelector('textarea[name="codes"]')).toBeNull();
    });

    it('keeps the text and shows the message when the PUT fails, and Cancel sends nothing', async () => {
      const harness = await openAdd();
      type(harness, 'S-0004-1126');
      namedButton(root(harness).querySelector('section.card') as HTMLElement, 'Add')?.click();
      http
        .expectOne({ method: 'PUT', url: routeUrl })
        .flush(
          { message: 'Shipment S-0004-1126 is IN_TRANSIT, not CREATED' },
          { status: 409, statusText: 'Conflict' },
        );
      await settle(harness);

      expect(root(harness).textContent).toContain('409: Shipment S-0004-1126 is IN_TRANSIT');
      expect(
        (root(harness).querySelector('textarea[name="codes"]') as HTMLTextAreaElement).value,
      ).toBe('S-0004-1126');

      namedButton(root(harness), 'Cancel')?.click();
      harness.detectChanges();
      expect(root(harness).querySelector('textarea[name="codes"]')).toBeNull();
      http.expectNone({ method: 'PUT', url: routeUrl });
    });
  });

  describe('reordering and removing', () => {
    /** Opens the stop order editor, drags the first stop to the second place, and presses Save. */
    async function dragFirstDown(harness: RouterTestingHarness): Promise<void> {
      (
        root(harness).querySelector('button[aria-label="Edit stop order"]') as HTMLButtonElement
      ).click();
      harness.detectChanges();
      const editor = harness.fixture.debugElement.query(By.directive(StopOrderEditor))
        .componentInstance as {
        drop: (event: { previousIndex: number; currentIndex: number }) => void;
      };
      editor.drop({ previousIndex: 0, currentIndex: 1 });
      harness.detectChanges();
      (
        root(harness).querySelector('.stop-order button[aria-label="Save"]') as HTMLButtonElement
      ).click();
    }

    it('sends the whole new stop order once a stop is dragged and Save is pressed', async () => {
      signIn('DOCK_MANAGER');
      const harness = await open();
      await dragFirstDown(harness);
      const put = http.expectOne({ method: 'PUT', url: routeUrl });
      expect(put.request.body).toEqual({
        stopOrder: [
          { type: 'DROPOFF', locationId: TO },
          { type: 'PICKUP', locationId: FROM },
        ],
      });
      put.flush(view());
      http.expectOne({ method: 'GET', url: routeUrl }).flush(view());
      await settle(harness);
      expect(root(harness).querySelector('.stop-order')).toBeNull();
    });

    it('sends nothing when the order is not changed', async () => {
      signIn('DOCK_MANAGER');
      const harness = await open();
      (
        root(harness).querySelector('button[aria-label="Edit stop order"]') as HTMLButtonElement
      ).click();
      harness.detectChanges();
      (
        root(harness).querySelector('.stop-order button[aria-label="Save"]') as HTMLButtonElement
      ).click();
      harness.detectChanges();
      http.expectNone({ method: 'PUT', url: routeUrl });
      expect(root(harness).querySelector('.stop-order')).toBeNull();
    });

    it('shows the message of a rejected order, and keeps the editor open', async () => {
      signIn('DOCK_MANAGER');
      const harness = await open();
      await dragFirstDown(harness);
      http
        .expectOne({ method: 'PUT', url: routeUrl })
        .flush(
          { message: 'S-0002-1126 would be dropped off before it is picked up' },
          { status: 400, statusText: 'Bad Request' },
        );
      await settle(harness);
      expect(root(harness).textContent).toContain(
        '400: S-0002-1126 would be dropped off before it is picked up',
      );
      expect(root(harness).querySelector('.stop-order')).not.toBeNull();
    });

    it('removes a leg with removeShipmentIds and reloads the route', async () => {
      signIn('SYS_ADMIN');
      const harness = await open({ twoLegs: true });
      (
        root(harness).querySelector('button[aria-label="Remove S-0002-1126"]') as HTMLButtonElement
      ).click();
      const put = http.expectOne({ method: 'PUT', url: routeUrl });
      expect(put.request.body).toEqual({ removeShipmentIds: [CHILD] });
      put.flush(view());
      await settle(harness);

      http.expectOne({ method: 'GET', url: routeUrl }).flush(view());
      await settle(harness);
      expect(root(harness).querySelector('button[aria-label^="Remove"]')).toBeNull();
    });

    it('does not offer Remove for the only leg of a route; it is moved by adding it elsewhere', async () => {
      signIn('SYS_ADMIN');
      const harness = await open();

      expect(root(harness).querySelector('button[aria-label^="Remove"]')).toBeNull();
      expect(namedButton(root(harness), 'Add shipments')).toBeTruthy();
    });
  });

  describe('marking a stop failed', () => {
    it('asks first, then sends failStops for that stop', async () => {
      signIn('DOCK_MANAGER');
      const harness = await open({ status: 'IN_PROGRESS' });
      namedButton(root(harness), 'Mark failed')?.click();
      harness.detectChanges();
      http.expectNone({ method: 'PUT', url: routeUrl });

      namedButton(root(harness), 'Confirm failed')?.click();
      const put = http.expectOne({ method: 'PUT', url: routeUrl });
      expect(put.request.body).toEqual({ failStops: [{ type: 'PICKUP', locationId: FROM }] });
      put.flush(view({ status: 'IN_PROGRESS', stops: { from: 'FAILED' } }));
      http
        .expectOne({ method: 'GET', url: routeUrl })
        .flush(view({ status: 'IN_PROGRESS', stops: { from: 'FAILED' } }));
      await settle(harness);
      expect(root(harness).textContent).toContain('FAILED');
    });

    it('sends nothing when the question is cancelled', async () => {
      signIn('DOCK_MANAGER');
      const harness = await open();
      namedButton(root(harness), 'Mark failed')?.click();
      harness.detectChanges();
      namedButton(root(harness), 'Cancel')?.click();
      harness.detectChanges();
      http.expectNone({ method: 'PUT', url: routeUrl });
      expect(namedButton(root(harness), 'Confirm failed')).toBeUndefined();
    });
  });

  describe('confirming a store stop', () => {
    it('shows Confirm pickup on the PICKUP store stop and Confirm delivery on the DROPOFF store stop', async () => {
      signIn('SYS_ADMIN');
      const harness = await open({ ends: { from: 'STORE', to: 'STORE' } });
      expect(namedButton(root(harness), 'Confirm pickup')).toBeTruthy();
      expect(namedButton(root(harness), 'Confirm delivery')).toBeTruthy();
    });

    it('shows neither on a dock–dock route', async () => {
      signIn('DOCK_MANAGER');
      const harness = await open();
      expect(namedButton(root(harness), 'Confirm pickup')).toBeUndefined();
      expect(namedButton(root(harness), 'Confirm delivery')).toBeUndefined();
    });

    it('does not offer it to a dock manager whose docks are not on the route', async () => {
      signInAs(['DOCK_MANAGER'], ['01OTHERDOCK00000000000000']);
      const harness = await open();
      expect(namedButton(root(harness), 'Add shipments')).toBeUndefined();
      expect(namedButton(root(harness), 'Mark failed')).toBeUndefined();
    });

    it('does not let a dock manager confirm a store stop, only a SYS_ADMIN', async () => {
      signIn('DOCK_MANAGER');
      const harness = await open({ ends: { from: 'STORE' } });
      expect(namedButton(root(harness), 'Confirm pickup')).toBeUndefined();
      expect(namedButton(root(harness), 'Mark failed')).toBeTruthy();
    });

    it('does not offer it to a dock operator', async () => {
      signIn('DOCK_OPERATOR');
      const harness = await open({ ends: { from: 'STORE' } });
      expect(namedButton(root(harness), 'Confirm pickup')).toBeUndefined();
    });

    it('does not offer it on a stop that is done', async () => {
      signIn('SYS_ADMIN');
      const harness = await open({ ends: { from: 'STORE' }, stops: { from: 'COMPLETED' } });
      expect(namedButton(root(harness), 'Confirm pickup')).toBeUndefined();
    });

    it('posts the stop and then reloads the route', async () => {
      signIn('SYS_ADMIN');
      const harness = await open({ ends: { from: 'STORE' } });
      const pickup = namedButton(root(harness), 'Confirm pickup') as HTMLButtonElement;
      pickup.click();
      harness.detectChanges();
      expect(pickup.disabled).toBe(true);

      const posted = http.expectOne(`${environment.apiBaseUrl}/dock-tasks/confirm`);
      expect(posted.request.method).toBe('POST');
      expect(posted.request.body).toEqual({ routeId: ROUTE_ID, locationId: FROM, type: 'PICKUP' });
      posted.flush(
        { completedTasks: [], pendingTasks: [] },
        { status: 201, statusText: 'Created' },
      );
      const reloaded = http.expectOne({ method: 'GET', url: routeUrl });
      reloaded.flush(
        view({ status: 'IN_PROGRESS', ends: { from: 'STORE' }, stops: { from: 'COMPLETED' } }),
      );
      await settle(harness);

      expect(root(harness).querySelector('h1 .status')?.textContent?.trim()).toBe('IN_PROGRESS');
      expect(root(harness).querySelector('.error')).toBeNull();
    });

    it('leaves the heading status and shows the message when the confirm is rejected', async () => {
      signIn('SYS_ADMIN');
      const harness = await open({ ends: { from: 'STORE' } });
      namedButton(root(harness), 'Confirm pickup')?.click();
      http
        .expectOne(`${environment.apiBaseUrl}/dock-tasks/confirm`)
        .flush(
          { message: 'Nothing to pick up at this stop' },
          { status: 409, statusText: 'Conflict' },
        );
      http.expectNone({ method: 'GET', url: routeUrl });
      await settle(harness);

      expect(root(harness).querySelector('h1 .status')?.textContent?.trim()).toBe('PLANNED');
      expect(root(harness).textContent).toContain('409: Nothing to pick up at this stop');
    });
  });
});

function namedButton(element: HTMLElement, label: string): HTMLButtonElement | undefined {
  return [...element.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === label,
  ) as HTMLButtonElement | undefined;
}
