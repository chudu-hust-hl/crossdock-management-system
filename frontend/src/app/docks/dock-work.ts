import {
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  linkedSignal,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import {
  combineLatest,
  concatMap,
  forkJoin,
  of,
  Subscription,
  switchMap,
  take,
  takeWhile,
  tap,
  timer,
} from 'rxjs';
import { DockActionResult, DockTaskRow, RouteStop, RouteView, UserRole } from '../api/api.models';
import { ApiService, errorMessage } from '../api/api.service';
import { load, LOADING } from '../api/load-state';
import { Session } from '../auth/session';
import { DockCamera } from './dock-camera';
import { stopsAtDock } from './dock-row';
import { ItemLabel, printLabels } from './dock-label';
import { ItemLink } from '../items/item-modal';

/** Who may see the cards and mark a row missing. */
const CAN_WORK: readonly UserRole[] = ['SYS_ADMIN', 'DOCK_MANAGER', 'DOCK_OPERATOR'];
/** Who may match a barcode and take the photo. A DOCK_MANAGER does not. */
const CAN_SCAN: readonly UserRole[] = ['SYS_ADMIN', 'DOCK_OPERATOR'];

/** The same decoded code within this many milliseconds is ignored. */
const REPEAT_MS = 1000;
/** After the last task of an item or a missing mark, the dock list and the tasks are reloaded this often. */
const RELOAD_MS = 500;
const RELOAD_TIMES = 6;

/** Closed until Scan, Bulk scan, or Photo. Then the camera, the typed code, or the photo. */
type ScanStep = 'closed' | 'camera' | 'typing' | 'photo' | 'preview';

/** Which camera the open scanner should be running. */
type CameraWanted = 'barcode' | 'photo' | null;

/** Which way an item moves at this dock: it is scanned in, or scanned out. */
type ItemDirection = 'inbound' | 'outbound';

/** What is known about one item at this dock: the route snapshot and its tasks here. */
interface ItemRow {
  key: string;
  itemId: string;
  itemCode: string | null;
  shipmentCode: string | null;
  description: string | null;
  itemUnit: string | null;
  weight: number | null;
  weightUnit: string | null;
  barcode: string | null;
  /** Scan in at a DROPOFF stop here, scan out at a PICKUP stop here. */
  direction: ItemDirection;
  /**
   * `work`: the item has its scan and PHOTO task here. `absent`: outbound only, the
   * item has not reached this dock. `missing`: it was marked missing.
   */
  kind: 'work' | 'absent' | 'missing';
  /** The scan task of the pair; null when the item has none here. */
  scan: DockTaskRow | null;
  /** The PHOTO task of the pair. */
  photo: DockTaskRow | null;
}

/** One shipment of this route, with the items it has at this dock. */
interface ShipmentCard {
  key: string;
  /** 1-based position on the route. */
  number: number;
  code: string;
  /** The booking this leg belongs to: the page its code opens. */
  bookingId: string | null;
  itemCount: number;
  customerName: string | null;
  /** The booking's final stop: store name and province. */
  lastStop: string | null;
  items: ItemRow[];
}

@Component({
  selector: 'app-dock-work',
  imports: [ItemLink, RouterLink],
  templateUrl: './dock-work.html',
  host: {
    class: 'soft',
    '[class.has-bulk]': 'showBulk()',
  },
})
export class DockWork {
  private readonly api = inject(ApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly session = inject(Session);
  private readonly camera = inject(DockCamera);
  private readonly destroyRef = inject(DestroyRef);

  /** `GET /routes/:id`: the route number, its stops and the rows of its items. */
  protected readonly state = toSignal(
    this.route.paramMap.pipe(
      switchMap((params) => load(this.api.getRoute(params.get('routeId') ?? ''))),
    ),
    { initialValue: LOADING },
  );

  /**
   * Every task at this dock, pending and completed. Not requested unless the
   * logged-in user may work a dock.
   */
  protected readonly tasks = toSignal(
    this.route.paramMap.pipe(
      switchMap((params) => {
        if (!this.canWork()) {
          return of(null);
        }
        const locationId = params.get('locationId') ?? '';
        const routeId = params.get('routeId') ?? '';
        return load(this.api.getDockTasks({ locationId, routeId }));
      }),
    ),
    { initialValue: null },
  );

  /** Every task of this route at this dock: scan, PHOTO and EXCEPTION, pending and completed. */
  private readonly rows = linkedSignal<DockTaskRow[]>(() => {
    const state = this.tasks();
    return state?.status === 'loaded' ? [...state.data] : [];
  });

  /**
   * Every item of this route at this dock: the route snapshot first, then any item that
   * only appears in the tasks. An item is `work` with its scan task here, `missing` when
   * it was marked missing, and `absent` while an item of a PICKUP stop here has no scan-out task.
   */
  private readonly items = computed<ItemRow[]>(() => {
    const all = this.rows();
    const loaded = this.view();
    const outLegs = new Set(
      this.stopsHere()
        .filter((stop) => stop.type === 'PICKUP')
        .flatMap((stop) => stop.shipmentIds),
    );
    const codeOf = new Map((loaded?.shipments ?? []).map((entry) => [entry.id, entry.code]));
    // Missing and not found again: an EXCEPTION task without `foundAt`.
    const missing = new Set(
      all
        .filter((row) => row.type === 'EXCEPTION' && !row.metadata?.foundAt)
        .map((row) => row.itemId),
    );
    const legOf = new Map(
      (loaded?.route.items ?? []).map((item) => [item.itemId, item.shipmentId]),
    );
    const known = new Map<string, Partial<ItemRow> & { itemId: string }>();
    for (const item of loaded?.route.items ?? []) {
      known.set(item.itemId, {
        itemId: item.itemId,
        itemCode: item.itemCode,
        shipmentCode: codeOf.get(item.shipmentId) ?? null,
        description: item.description ?? null,
        itemUnit: item.itemUnit ?? null,
        weight: item.weight ?? null,
        weightUnit: item.weightUnit ?? null,
        barcode: item.barcode ?? null,
      });
    }
    for (const row of all) {
      if (!known.has(row.itemId)) {
        known.set(row.itemId, { itemId: row.itemId });
      }
    }
    const rows: ItemRow[] = [];
    for (const base of known.values()) {
      const mine = all.filter((row) => row.itemId === base.itemId);
      // Tasks closed by "mark missing" are over; after "found" a new pair replaces them.
      const live = mine.filter(
        (row) => row.type !== 'EXCEPTION' && row.metadata?.reason !== 'MISSING',
      );
      const scan =
        live.find((row) => row.type === 'SCAN_INBOUND' || row.type === 'SCAN_OUTBOUND') ?? null;
      const photo = live.find((row) => row.type === 'PHOTO') ?? null;
      const source = scan ?? mine[0] ?? null;
      const direction: ItemDirection = scan
        ? scan.type === 'SCAN_OUTBOUND'
          ? 'outbound'
          : 'inbound'
        : outLegs.has(legOf.get(base.itemId) ?? '')
          ? 'outbound'
          : 'inbound';
      const kind: ItemRow['kind'] | null = missing.has(base.itemId)
        ? 'missing'
        : scan
          ? 'work'
          : direction === 'outbound'
            ? 'absent'
            : null;
      if (!kind) {
        continue;
      }
      rows.push({
        key: base.itemId,
        itemId: base.itemId,
        itemCode: source?.itemCode ?? base.itemCode ?? null,
        shipmentCode: source?.shipmentCode ?? base.shipmentCode ?? null,
        description: source?.description ?? base.description ?? null,
        itemUnit: source?.itemUnit ?? base.itemUnit ?? null,
        weight: source?.weight ?? base.weight ?? null,
        weightUnit: source?.weightUnit ?? base.weightUnit ?? null,
        barcode: scan?.barcode ?? base.barcode ?? null,
        direction,
        kind,
        scan,
        photo,
      });
    }
    return rows;
  });

  /** The statuses of the stops here as one string; it changes when a stop moves on. */
  private stopsKey(): string {
    return this.stopsHere()
      .map((stop) => stop.status)
      .join(',');
  }

  /** One card per shipment of the route that has an item here, in route order. */
  protected readonly cards = computed<ShipmentCard[]>(() => {
    const current = this.state();
    const shipments = this.view()?.shipments ?? [];
    const groups = new Map<string, ItemRow[]>();
    for (const item of this.items()) {
      const code = item.shipmentCode && item.shipmentCode.length > 0 ? item.shipmentCode : '–';
      groups.set(code, [...(groups.get(code) ?? []), item]);
    }
    const order = [
      ...shipments.map((shipment) => shipment.code),
      ...[...groups.keys()].filter((code) => !shipments.some((shipment) => shipment.code === code)),
    ];
    return order
      .filter((code) => groups.has(code))
      .map((code, index) => {
        const shipment = shipments.find((entry) => entry.code === code);
        const stop = shipment?.lastStop ?? null;
        const province = stop?.address?.province;
        return {
          key: code,
          number: index + 1,
          code,
          bookingId: shipment ? (shipment.parentId ?? shipment.id) : null,
          itemCount: shipment?.itemCount ?? groups.get(code)!.length,
          customerName: shipment?.customerName ?? null,
          lastStop: stop ? (province ? `${stop.name} – ${province}` : stop.name) : null,
          items: groups.get(code)!,
        };
      });
  });

  /** Items whose scan task is still PENDING and that already have a barcode to match. */
  protected readonly scannable = computed<ItemRow[]>(() =>
    this.items().filter(
      (row) => row.kind === 'work' && row.scan?.status === 'PENDING' && !!row.barcode,
    ),
  );

  /** Items of this route at this dock. An item that has not arrived is none of these counts. */
  protected readonly progress = computed(() => {
    const work = this.items().filter((row) => row.kind === 'work');
    return {
      label: work.filter((row) => needsLabel(row)).length,
      scan: work.filter((row) => row.scan?.status === 'PENDING' && row.barcode).length,
      photo: work.filter((row) => row.photo?.status === 'PENDING').length,
      done:
        work.filter((row) => isFinished(row)).length +
        this.items().filter((row) => row.kind === 'missing').length,
    };
  });

  /** The route as the last reload after a photo or a missing mark returned it. */
  private readonly reloadedView = signal<RouteView | null>(null);

  /** The route of the page: from those reloads, else from `state`. */
  protected readonly view = computed<RouteView | null>(() => {
    const current = this.state();
    return this.reloadedView() ?? (current.status === 'loaded' ? current.data : null);
  });

  /** The stops of the route at this dock: a PICKUP stop, a DROPOFF stop, or both. */
  protected readonly stopsHere = computed<RouteStop[]>(() => {
    const view = this.view();
    return view ? stopsAtDock(view, this.locationId()) : [];
  });

  /** Closed until a button opens the scanner. */
  protected readonly stage = signal<ScanStep>('closed');
  /** Bulk scan matches any Scan row. A single Scan matches only that item. */
  protected readonly bulk = signal(false);
  /** A scan, a photo, or a missing request is running. */
  protected readonly busy = signal(false);
  /** The last code has no matching row whose next step is Scan. */
  protected readonly miss = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly previewUrl = signal<string | null>(null);
  /** The stored photo shown to look at again, as an object URL. */
  protected readonly viewUrl = signal<string | null>(null);
  /** The item whose note is open. One note at a time. */
  protected readonly noteFor = signal<string | null>(null);

  private readonly video = viewChild<ElementRef<HTMLVideoElement>>('camera');
  /** The PHOTO task the photo camera is completing. */
  private readonly photoTaskId = signal<string | null>(null);
  /** Set while a single row's Scan is open. Null during bulk scan. */
  private readonly scanItemId = signal<string | null>(null);
  /** The camera the open video should be running. Null leaves every track stopped. */
  private readonly cameraWanted = signal<CameraWanted>(null);
  /** Bumps when the barcode camera must start again on the same video. */
  private readonly cameraKick = signal(0);
  private photo: Blob | null = null;
  private lastCode = { code: '', at: 0 };
  private reload: Subscription | null = null;

  constructor() {
    // The video appears after the stage changes, so the camera starts on the next render.
    effect(() => {
      const video = this.video()?.nativeElement;
      const wanted = this.cameraWanted();
      this.cameraKick();
      if (!video || !wanted || !this.canScan()) {
        return;
      }
      untracked(() => {
        if (wanted === 'barcode') {
          this.openBarcodeCamera(video);
        } else {
          this.openPhotoCamera(video);
        }
      });
    });

    this.destroyRef.onDestroy(() => {
      this.camera.stop();
      this.clearPreview();
      this.closeView();
    });
  }

  /** The user has a dock role and, unless an admin, is assigned to this dock. */
  protected canWork(): boolean {
    return this.hasRole(CAN_WORK) && this.session.canAccessDock(this.locationId());
  }

  protected canScan(): boolean {
    return this.hasRole(CAN_SCAN) && this.session.canAccessDock(this.locationId());
  }

  /** The bottom bar: some row is ready to scan, and this user may scan. */
  protected showBulk(): boolean {
    return this.canScan() && this.scannable().length > 0;
  }

  protected locationId(): string {
    return this.route.snapshot.paramMap.get('locationId') ?? '';
  }

  protected routeId(): string {
    return this.route.snapshot.paramMap.get('routeId') ?? '';
  }

  protected text(value: string | number | null | undefined): string {
    if (value === null || value === undefined || value === '') {
      return '–';
    }
    return String(value);
  }

  protected weight(row: ItemRow): string {
    if (row.weight === null || row.weight === undefined || !row.weightUnit) {
      return '–';
    }
    return `${row.weight} ${row.weightUnit}`;
  }

  /** The caption of the first tile: Assign until the item has a barcode, then Scan in or Scan out. */
  protected scanCaption(row: ItemRow): string {
    if (needsLabel(row)) {
      return 'Assign';
    }
    return row.direction === 'outbound' ? 'Scan out' : 'Scan in';
  }

  protected scanDone(row: ItemRow): boolean {
    return row.scan?.status === 'COMPLETED';
  }

  protected photoDone(row: ItemRow): boolean {
    return row.photo?.status === 'COMPLETED';
  }

  protected finished(row: ItemRow): boolean {
    return isFinished(row);
  }

  /** The scan tile is live for a user who may scan, while the scan task is PENDING. */
  protected scanEnabled(row: ItemRow): boolean {
    return this.canScan() && !this.busy() && row.kind === 'work' && row.scan?.status === 'PENDING';
  }

  /** The photo tile is live while the PHOTO task is PENDING, whether or not the scan is done. */
  protected photoEnabled(row: ItemRow): boolean {
    return this.canScan() && !this.busy() && row.kind === 'work' && row.photo?.status === 'PENDING';
  }

  /** The photo tile is live to take the photo, or, once it is taken, to look at it (any role). */
  protected photoTileEnabled(row: ItemRow): boolean {
    return this.photoDone(row) || this.photoEnabled(row);
  }

  /** Takes the photo while it is due, and shows the stored photo once it is taken. */
  protected photoTile(row: ItemRow): void {
    if (this.photoDone(row)) {
      this.viewPhoto(row);
    } else {
      this.openPhoto(row);
    }
  }

  /** Loads the stored photo of the item and shows it until it is closed. */
  protected viewPhoto(row: ItemRow): void {
    if (!row.photo) {
      return;
    }
    this.closeView();
    this.error.set(null);
    this.api.photo(row.photo.id).subscribe({
      next: (blob) => this.viewUrl.set(URL.createObjectURL(blob)),
      error: (error: unknown) => this.error.set(errorMessage(error)),
    });
  }

  protected closeView(): void {
    const url = this.viewUrl();
    if (url) {
      URL.revokeObjectURL(url);
    }
    this.viewUrl.set(null);
  }

  /** The first tile: assigns and prints when the item has no barcode, otherwise opens the scanner. */
  protected scanTile(row: ItemRow): void {
    if (!this.scanEnabled(row)) {
      return;
    }
    if (needsLabel(row)) {
      this.assign(row);
    } else {
      this.openScan(row);
    }
  }

  /**
   * Assigns the barcode and prints the label. The operator picked this item on the screen, so
   * the item is already identified: the new barcode is scanned for it at once, with no scanner.
   */
  private assign(row: ItemRow): void {
    this.busy.set(true);
    this.error.set(null);
    const stopStatus = this.stopsKey();
    this.api
      .assignBarcode({ taskId: row.scan!.id })
      .pipe(
        tap((result) => {
          this.rows.update((rows) =>
            rows.map((entry) =>
              entry.itemId === row.itemId ? { ...entry, barcode: result.barcode } : entry,
            ),
          );
          const labeled = this.items().find((entry) => entry.itemId === row.itemId);
          if (labeled) {
            this.printRows([labeled]);
          }
        }),
        switchMap((result) => this.api.scan({ taskId: row.scan!.id, barcode: result.barcode })),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (result) => {
          this.applyCompleted(row.itemId, result, stopStatus);
          this.busy.set(false);
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(errorMessage(error));
        },
      });
  }

  /** Prints the label the item already has. It does not call the API. */
  protected reprint(row: ItemRow): void {
    if (row.barcode) {
      this.printRows([row]);
    }
  }

  /** Opens the scanner for one item. Only that item's barcode matches. */
  protected openScan(row: ItemRow): void {
    if (!this.scanEnabled(row) || !row.barcode) {
      return;
    }
    this.bulk.set(false);
    this.scanItemId.set(row.itemId);
    this.beginBarcode();
  }

  /** Opens the same scanner for every Scan row of this route and leaves it open. */
  protected openBulk(): void {
    if (!this.showBulk() || this.busy()) {
      return;
    }
    this.bulk.set(true);
    this.scanItemId.set(null);
    this.beginBarcode();
  }

  /** Opens the photo camera for one item that is ready for its photo. */
  protected openPhoto(row: ItemRow): void {
    if (!this.photoEnabled(row) || !row.photo) {
      return;
    }
    this.camera.stop();
    this.bulk.set(false);
    this.scanItemId.set(null);
    this.photoTaskId.set(row.photo.id);
    this.miss.set(false);
    this.error.set(null);
    this.clearPreview();
    this.stage.set('photo');
    this.cameraWanted.set('photo');
  }

  /** Closes the scanner and returns to the cards. */
  protected closeScanner(): void {
    this.camera.stop();
    this.cameraWanted.set(null);
    this.bulk.set(false);
    this.scanItemId.set(null);
    this.photoTaskId.set(null);
    this.miss.set(false);
    this.error.set(null);
    this.clearPreview();
    this.stage.set('closed');
  }

  /**
   * A bulk code matches any waiting row whose next step is Scan.
   * A single Scan matches only that row. Anything else is not written.
   */
  protected submitCode(raw: string): void {
    const code = raw.trim();
    const now = Date.now();
    const repeated = code === this.lastCode.code && now - this.lastCode.at < REPEAT_MS;
    if (!code || this.busy() || repeated) {
      return;
    }
    this.lastCode = { code, at: now };
    const task = this.bulk()
      ? this.scannable().find((row) => row.barcode === code)
      : this.scannable().find((row) => row.itemId === this.scanItemId() && row.barcode === code);
    if (!task?.scan) {
      this.miss.set(true);
      return;
    }

    const leaveOpen = this.bulk();
    if (!leaveOpen) {
      this.camera.stop();
      this.cameraWanted.set(null);
    }
    this.miss.set(false);
    this.error.set(null);
    this.busy.set(true);
    const stopStatus = this.stopsKey();
    this.api
      .scan({ taskId: task.scan.id, barcode: code })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          this.applyCompleted(task.itemId, result, stopStatus);
          this.busy.set(false);
          if (!leaveOpen) {
            this.scanItemId.set(null);
            this.photoTaskId.set(null);
            this.stage.set('closed');
          }
        },
        error: (error: unknown) => {
          this.error.set(errorMessage(error));
          this.busy.set(false);
        },
      });
  }

  protected scanAgain(): void {
    this.miss.set(false);
    this.error.set(null);
    this.stage.set('camera');
    this.cameraWanted.set('barcode');
  }

  protected cantScan(): void {
    this.camera.stop();
    this.cameraWanted.set(null);
    this.miss.set(false);
    this.error.set(null);
    this.stage.set('typing');
  }

  protected useCamera(): void {
    this.miss.set(false);
    this.error.set(null);
    this.stage.set('camera');
    this.cameraWanted.set('barcode');
  }

  /** The shutter: the current video frame becomes the JPEG preview. */
  protected async shutter(): Promise<void> {
    const video = this.video()?.nativeElement;
    if (!video) {
      return;
    }
    try {
      const photo = await this.camera.capture(video);
      this.camera.stop();
      this.cameraWanted.set(null);
      this.photo = photo;
      this.previewUrl.set(URL.createObjectURL(photo));
      this.stage.set('preview');
    } catch (error) {
      this.error.set(cameraError(error));
    }
  }

  protected retake(): void {
    this.clearPreview();
    this.error.set(null);
    this.stage.set('photo');
    this.cameraWanted.set('photo');
  }

  protected savePhoto(): void {
    const photo = this.photo;
    const photoTaskId = this.photoTaskId();
    if (!photo || !photoTaskId || this.busy()) {
      return;
    }
    const itemId = this.rows().find((row) => row.id === photoTaskId)?.itemId;
    this.error.set(null);
    this.busy.set(true);
    const stopStatus = this.stopsKey();
    this.api
      .addPhoto({ taskId: photoTaskId }, photo)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          this.applyCompleted(itemId, result, stopStatus);
          this.photoTaskId.set(null);
          this.cameraWanted.set(null);
          this.bulk.set(false);
          this.stage.set('closed');
          this.clearPreview();
          this.busy.set(false);
        },
        error: (error: unknown) => {
          this.error.set(errorMessage(error));
          this.busy.set(false);
        },
      });
  }

  protected openNote(itemId: string): void {
    this.noteFor.set(itemId);
  }

  protected closeNote(): void {
    this.noteFor.set(null);
  }

  /** An operator may say that an item marked missing here is back at this dock. */
  protected canFind(row: ItemRow): boolean {
    return this.canWork() && row.kind === 'missing' && !this.busy();
  }

  /** The item is found again: the API makes it AT_DOCK here and creates its next tasks. */
  protected foundItem(itemId: string): void {
    if (this.busy()) {
      return;
    }
    this.error.set(null);
    this.busy.set(true);
    const stopStatus = this.stopsKey();
    this.api
      .foundItem({ routeId: this.routeId(), locationId: this.locationId(), itemId })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.reloadAfterAction(stopStatus);
        },
        error: (error: unknown) => {
          this.error.set(errorMessage(error));
          this.busy.set(false);
        },
      });
  }

  /** The note is required. One item moves to Done as Missing. */
  protected saveMissing(itemId: string, note: string): void {
    const text = note.trim();
    if (!text || this.busy()) {
      return;
    }
    this.error.set(null);
    this.busy.set(true);
    const stopStatus = this.stopsKey();
    this.api
      .markMissing({
        routeId: this.routeId(),
        locationId: this.locationId(),
        itemId,
        note: text,
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          this.applyMissing(itemId, result);
          this.noteFor.set(null);
          this.busy.set(false);
          this.reloadAfterAction(stopStatus);
        },
        error: (error: unknown) => {
          this.error.set(errorMessage(error));
          this.busy.set(false);
        },
      });
  }

  /**
   * Marks the tasks the answer completed. When that finishes both tasks of the
   * item, a queue creates the next tasks and updates the statuses, so the page
   * reloads the tasks and the stop until the stop changes.
   */
  private applyCompleted(
    itemId: string | undefined,
    result: DockActionResult,
    stopStatus: string,
  ): void {
    const ids = new Set(result.completedTasks.map((task) => task.id));
    this.rows.update((rows) =>
      rows.map((row) => (ids.has(row.id) ? { ...row, status: 'COMPLETED' as const } : row)),
    );
    const item = this.items().find((entry) => entry.itemId === itemId);
    if (item && isFinished(item)) {
      this.reloadAfterAction(stopStatus);
    }
  }

  private applyMissing(itemId: string, result: DockActionResult): void {
    const source = this.items().find((row) => row.itemId === itemId);
    const exception = result.completedTasks.find((task) => task.type === 'EXCEPTION');
    const closesPhoto = this.rows().some(
      (row) => row.id === this.photoTaskId() && row.itemId === itemId,
    );
    this.rows.update((rows) => [
      ...rows.map((row) =>
        row.itemId === itemId ? { ...row, status: 'COMPLETED' as const } : row,
      ),
      {
        id: exception?.id ?? itemId,
        type: 'EXCEPTION',
        status: 'COMPLETED',
        itemId,
        itemCode: source?.itemCode ?? null,
        barcode: null,
        shipmentCode: source?.shipmentCode ?? null,
        description: null,
        itemUnit: null,
        weight: null,
        weightUnit: null,
      },
    ]);
    if (closesPhoto) {
      this.camera.stop();
      this.cameraWanted.set(null);
      this.photoTaskId.set(null);
      this.stage.set('closed');
    }
  }

  private printRows(rows: ItemRow[]): void {
    const current = this.state();
    const routeNumber = current.status === 'loaded' ? current.data.route.routeNumber : '';
    const labels: ItemLabel[] = rows
      .filter((row) => row.barcode)
      .map((row) => ({
        itemCode: this.text(row.itemCode),
        barcode: row.barcode ?? '',
        description: this.text(row.description),
        unit: this.text(row.itemUnit),
        weight: this.weight(row),
        shipmentCode: this.text(row.shipmentCode),
        routeNumber,
      }));
    printLabels(labels);
  }

  /** Starts the barcode camera. The video is already in the page. */
  private beginBarcode(): void {
    this.camera.stop();
    this.photoTaskId.set(null);
    this.miss.set(false);
    this.error.set(null);
    this.clearPreview();
    this.stage.set('camera');
    this.cameraKick.update((tick) => tick + 1);
    this.cameraWanted.set('barcode');
  }

  private openBarcodeCamera(video: HTMLVideoElement): void {
    this.camera
      .scanBarcodes(video, (code) => this.submitCode(code))
      .catch((error: unknown) => this.error.set(cameraError(error)));
  }

  private openPhotoCamera(video: HTMLVideoElement): void {
    this.camera.showPhotoCamera(video).catch((error: unknown) => {
      this.error.set(cameraError(error));
    });
  }

  /**
   * The statuses and the next tasks come from queues, so the stop status and the
   * tasks are reloaded until the stop changes. The page never sets a status itself.
   */
  private reloadAfterAction(before: string): void {
    this.reload?.unsubscribe();
    const locationId = this.locationId();
    const routeId = this.routeId();
    this.reload = timer(RELOAD_MS, RELOAD_MS)
      .pipe(
        take(RELOAD_TIMES),
        concatMap(() =>
          forkJoin({
            view: this.api.getRoute(routeId),
            tasks: this.api.getDockTasks({ locationId, routeId }),
          }),
        ),
        takeWhile(
          ({ view }) =>
            stopsAtDock(view, locationId)
              .map((stop) => stop.status)
              .join(',') === before,
          true,
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: ({ view, tasks }) => {
          this.reloadedView.set(view);
          if (!this.busy()) {
            this.rows.set(tasks);
          }
        },
        error: (error: unknown) => this.error.set(errorMessage(error)),
      });
  }

  private clearPreview(): void {
    const url = this.previewUrl();
    if (url) {
      URL.revokeObjectURL(url);
    }
    this.previewUrl.set(null);
    this.photo = null;
  }

  private hasRole(allowed: readonly UserRole[]): boolean {
    return this.session.hasRole(...allowed);
  }
}

/** Both tasks of the item are COMPLETED. An item with no PHOTO task is finished with its scan. */
function isFinished(row: ItemRow): boolean {
  return (
    row.kind === 'work' &&
    row.scan?.status === 'COMPLETED' &&
    (row.photo === null || row.photo.status === 'COMPLETED')
  );
}

/**
 * An item that still waits for its barcode, and so for its label. Usually that is the scan-in,
 * but an item lost on arrival and found later gets its label at the scan-out.
 */
function needsLabel(row: ItemRow): boolean {
  return row.kind === 'work' && row.scan?.status === 'PENDING' && !row.barcode;
}

function cameraError(error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error);
  return `Cannot use the camera: ${reason}`;
}
