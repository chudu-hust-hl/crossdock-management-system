import { NgTemplateOutlet } from '@angular/common';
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
  map,
  of,
  Subscription,
  switchMap,
  take,
  takeWhile,
  timer,
} from 'rxjs';
import {
  DockActionResult,
  DockDirection,
  DockRoute,
  DockTaskRow,
  RouteView,
  UserRole,
} from '../api/api.models';
import { ApiService, errorMessage } from '../api/api.service';
import { load, LOADING } from '../api/load-state';
import { Session } from '../auth/session';
import { placeLabel } from '../routes/route-list';
import { DockCamera } from './dock-camera';
import { ItemLabel, printLabels } from './dock-label';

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

/** The route, plus the dock row for this direction when the list includes it. */
interface DockWorkView {
  routeNumber: string;
  row: DockRoute | null;
  view: RouteView;
}

/** The scan task and the PHOTO task of one item at this dock: the two tasks of one scan-in or scan-out. */
interface TaskPair {
  scan: DockTaskRow;
  photo: DockTaskRow | null;
  missing: boolean;
}

/** One identity row in Waiting or Not arrived. `key` is the scan task id. */
interface WaitingRow {
  key: string;
  itemId: string;
  scanTaskId: string;
  /** The PHOTO task of the same item; null when the row is not arrived. */
  photoTaskId: string | null;
  itemCode: string | null;
  shipmentCode: string | null;
  description: string | null;
  itemUnit: string | null;
  weight: number | null;
  weightUnit: string | null;
  barcode: string | null;
  next: 'Label' | 'Scan' | 'Photo' | 'Not arrived';
}

/** One shipment on this dock: its waiting rows, not-arrived rows, and finished lines. */
interface ShipmentCard {
  code: string;
  customerName: string | null;
  items: CardItem[];
}

type CardItem =
  | (WaitingRow & { kind: 'work' | 'absent' })
  | {
      kind: 'done';
      key: string;
      itemCode: string | null;
      result: 'Scanned' | 'Missing';
    };

@Component({
  selector: 'app-dock-work',
  imports: [NgTemplateOutlet, RouterLink],
  templateUrl: './dock-work.html',
  host: {
    '[class.has-bulk]': 'showBulk()',
  },
})
export class DockWork {
  private readonly api = inject(ApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly session = inject(Session);
  private readonly camera = inject(DockCamera);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly placeLabel = placeLabel;

  protected readonly direction = toSignal(
    this.route.queryParamMap.pipe(
      map((params) => params.get('direction') as DockDirection),
    ),
    { requireSync: true },
  );

  /**
   * The route number and the snapshot come from `GET /routes/:id`. The other
   * end and stop status come from the dock list for this direction.
   */
  protected readonly state = toSignal(
    combineLatest([this.route.paramMap, this.route.queryParamMap]).pipe(
      switchMap(([params, query]) => {
        const locationId = params.get('locationId') ?? '';
        const routeId = params.get('routeId') ?? '';
        const direction = query.get('direction') ?? '';
        return load(
          forkJoin({
            view: this.api.getRoute(routeId),
            page: this.api.getDockRoutes(locationId, { direction, page: 1, limit: 100 }),
          }).pipe(
            map(
              ({ view, page }): DockWorkView => ({
                routeNumber: view.route.routeNumber,
                row: page.items.find((item) => item.id === routeId) ?? null,
                view,
              }),
            ),
          ),
        );
      }),
    ),
    { initialValue: LOADING },
  );

  /**
   * Pending and completed tasks at this dock. Not requested unless the
   * logged-in user may work a dock.
   */
  protected readonly tasks = toSignal(
    combineLatest([this.route.paramMap, this.route.queryParamMap]).pipe(
      switchMap(([params, query]) => {
        if (!this.canWork() || !query.get('direction')) {
          return of(null);
        }
        const locationId = params.get('locationId') ?? '';
        const routeId = params.get('routeId') ?? '';
        return load(
          forkJoin({
            pending: this.api.getDockTasks({ locationId, routeId, status: 'PENDING' }),
            completed: this.api.getDockTasks({ locationId, routeId, status: 'COMPLETED' }),
          }),
        );
      }),
    ),
    { initialValue: null },
  );

  /** Every task of this route at this dock: scan, PHOTO and EXCEPTION, pending and completed. */
  private readonly rows = linkedSignal<DockTaskRow[]>(() => {
    const state = this.tasks();
    return state?.status === 'loaded' ? [...state.data.pending, ...state.data.completed] : [];
  });

  /** One pair per scan task, with the PHOTO task of the same item. */
  private readonly pairs = computed<TaskPair[]>(() => {
    const all = this.rows();
    const missing = new Set(
      all.filter((row) => row.type === 'EXCEPTION').map((row) => row.itemId),
    );
    return all
      .filter((row) => row.type === 'SCAN_INBOUND' || row.type === 'SCAN_OUTBOUND')
      .map((scan) => ({
        scan,
        photo: all.find((row) => row.type === 'PHOTO' && row.itemId === scan.itemId) ?? null,
        missing: missing.has(scan.itemId),
      }));
  });

  /** Pairs with a task still to do. Next is Label, then Scan, then Photo. */
  protected readonly waiting = computed<WaitingRow[]>(() =>
    this.pairs()
      .filter((pair) => !pair.missing && !isFinished(pair))
      .map((pair) => this.waitingFromPair(pair)),
  );

  /**
   * Outbound only: snapshot items with no scan-out at this dock and no
   * missing mark on this route. They still block the truck.
   */
  protected readonly notArrived = computed<WaitingRow[]>(() => {
    if (this.direction() !== 'outbound') {
      return [];
    }
    const current = this.state();
    if (!current || current.status !== 'loaded') {
      return [];
    }
    const known = this.rows();
    const departed = new Set(
      known.filter((row) => row.type === 'SCAN_OUTBOUND').map((row) => row.itemId),
    );
    const missing = new Set(
      known.filter((row) => row.type === 'EXCEPTION').map((row) => row.itemId),
    );
    const codeOf = new Map(
      current.data.view.shipments.map((shipment) => [shipment.id, shipment.code]),
    );
    return current.data.view.route.items
      .filter((item) => !departed.has(item.itemId) && !missing.has(item.itemId))
      .map((item) => ({
        key: item.itemId,
        itemId: item.itemId,
        scanTaskId: '',
        photoTaskId: null as string | null,
        itemCode: item.itemCode,
        shipmentCode: codeOf.get(item.shipmentId) ?? null,
        description: item.description ?? null,
        itemUnit: item.itemUnit ?? null,
        weight: item.weight ?? null,
        weightUnit: item.weightUnit ?? null,
        barcode: item.barcode,
        next: 'Not arrived' as const,
      }));
  });

  /** Finished pairs, and missing marks. A missing item is not also "Scanned". */
  protected readonly done = computed((): {
    key: string;
    itemCode: string | null;
    shipmentCode: string | null;
    result: 'Scanned' | 'Missing';
  }[] => {
    const scanned = this.pairs()
      .filter((pair) => !pair.missing && isFinished(pair))
      .map((pair) => ({
        key: pair.scan.id,
        itemCode: pair.scan.itemCode,
        shipmentCode: pair.scan.shipmentCode,
        result: 'Scanned' as const,
      }));
    const missing = this.rows()
      .filter((row) => row.type === 'EXCEPTION')
      .map((row) => ({
        key: row.id,
        itemCode: row.itemCode,
        shipmentCode: row.shipmentCode,
        result: 'Missing' as const,
      }));
    return [...scanned, ...missing];
  });

  /** One card per shipment that has work, a not-arrived item, or a finished item here. */
  protected readonly cards = computed<ShipmentCard[]>(() => {
    const current = this.state();
    const names = new Map<string, string | null>();
    if (current.status === 'loaded') {
      for (const shipment of current.data.view.shipments) {
        names.set(shipment.code, shipment.customerName);
      }
    }
    const groups = new Map<string, CardItem[]>();
    const add = (code: string | null, item: CardItem): void => {
      const key = code && code.length > 0 ? code : '–';
      const list = groups.get(key) ?? [];
      list.push(item);
      groups.set(key, list);
    };
    for (const row of this.waiting()) {
      add(row.shipmentCode, { ...row, kind: 'work' });
    }
    for (const row of this.notArrived()) {
      add(row.shipmentCode, { ...row, kind: 'absent' });
    }
    for (const row of this.done()) {
      add(row.shipmentCode, {
        kind: 'done',
        key: row.key,
        itemCode: row.itemCode,
        result: row.result,
      });
    }
    return [...groups.entries()].map(([code, items]) => ({
      code,
      customerName: names.get(code) || null,
      items,
    }));
  });

  /** Items of this route at this dock. Not arrived is not one of these counts. */
  protected readonly progress = computed(() => {
    const waiting = this.waiting();
    return {
      label: waiting.filter((row) => row.next === 'Label').length,
      scan: waiting.filter((row) => row.next === 'Scan').length,
      photo: waiting.filter((row) => row.next === 'Photo').length,
      done: this.done().length,
    };
  });

  /** The dock row as the last reload after a photo or a missing mark returned it. */
  private readonly reloadedRow = signal<DockRoute | null>(null);

  /** The dock row of the heading: from those reloads, else from `state`. */
  protected readonly row = computed(() => {
    const current = this.state();
    return this.reloadedRow() ?? (current.status === 'loaded' ? current.data.row : null);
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
    });
  }

  protected canWork(): boolean {
    return this.hasRole(CAN_WORK);
  }

  protected canScan(): boolean {
    return this.hasRole(CAN_SCAN);
  }

  /** The bottom bar: some row is ready to scan, and this user may scan. */
  protected showBulk(): boolean {
    return this.canScan() && this.waiting().some((row) => row.next === 'Scan');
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

  protected weight(row: WaitingRow): string {
    if (row.weight === null || row.weight === undefined || !row.weightUnit) {
      return '–';
    }
    return `${row.weight} ${row.weightUnit}`;
  }

  /** Assigns the barcode, then prints the label. A second call is not made for a row that has one. */
  protected assignAndPrint(row: WaitingRow): void {
    if (this.busy() || row.next !== 'Label' || !this.canScan()) {
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    this.api
      .assignBarcode({ taskId: row.scanTaskId })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          this.rows.update((rows) =>
            rows.map((entry) =>
              entry.itemId === row.itemId ? { ...entry, barcode: result.barcode } : entry,
            ),
          );
          this.busy.set(false);
          const labeled = this.waiting().find((entry) => entry.itemId === row.itemId);
          if (labeled) {
            this.printRows([labeled]);
          }
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(errorMessage(error));
        },
      });
  }

  /** Prints the label the item already has. It does not call the API. */
  protected reprint(row: WaitingRow): void {
    if (row.barcode) {
      this.printRows([row]);
    }
  }

  /** Opens the scanner for one item. Only that item's barcode matches. */
  protected openScan(row: WaitingRow): void {
    if (!this.canScan() || row.next !== 'Scan' || this.busy()) {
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
  protected openPhoto(row: WaitingRow): void {
    if (!this.canScan() || row.next !== 'Photo' || !row.photoTaskId || this.busy()) {
      return;
    }
    this.camera.stop();
    this.bulk.set(false);
    this.scanItemId.set(null);
    this.photoTaskId.set(row.photoTaskId);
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
      ? this.waiting().find((row) => row.next === 'Scan' && row.barcode === code)
      : this.waiting().find(
          (row) => row.itemId === this.scanItemId() && row.next === 'Scan' && row.barcode === code,
        );
    if (!task) {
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
    const stopStatus = this.row()?.stopStatus;
    this.api
      .scan({ taskId: task.scanTaskId, barcode: code })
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
    const stopStatus = this.row()?.stopStatus;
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

  /** The note is required. One item moves to Done as Missing. */
  protected saveMissing(itemId: string, note: string): void {
    const text = note.trim();
    if (!text || this.busy()) {
      return;
    }
    this.error.set(null);
    this.busy.set(true);
    const stopStatus = this.row()?.stopStatus;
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
    stopStatus: string | undefined,
  ): void {
    const ids = new Set(result.completedTasks.map((task) => task.id));
    this.rows.update((rows) =>
      rows.map((row) => (ids.has(row.id) ? { ...row, status: 'COMPLETED' as const } : row)),
    );
    const pair = this.pairs().find((entry) => entry.scan.itemId === itemId);
    if (pair && isFinished(pair)) {
      this.reloadAfterAction(stopStatus);
    }
  }

  private applyMissing(itemId: string, result: DockActionResult): void {
    const source =
      this.rows().find((row) => row.itemId === itemId) ?? this.notArrivedRow(itemId);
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

  private notArrivedRow(itemId: string): WaitingRow | undefined {
    return this.notArrived().find((row) => row.itemId === itemId);
  }

  /** Label only on an inbound row that has no barcode yet. Outbound is never Label. */
  private nextOf(pair: TaskPair): WaitingRow['next'] {
    if (pair.scan.status === 'COMPLETED') {
      return 'Photo';
    }
    if (pair.scan.type === 'SCAN_OUTBOUND' || pair.scan.barcode) {
      return 'Scan';
    }
    return 'Label';
  }

  private printRows(rows: WaitingRow[]): void {
    const current = this.state();
    const routeNumber = current.status === 'loaded' ? current.data.routeNumber : '';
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

  private waitingFromPair(pair: TaskPair): WaitingRow {
    const row = pair.scan;
    return {
      key: row.id,
      itemId: row.itemId,
      scanTaskId: row.id,
      photoTaskId: pair.photo?.id ?? null,
      itemCode: row.itemCode,
      shipmentCode: row.shipmentCode,
      description: row.description,
      itemUnit: row.itemUnit,
      weight: row.weight,
      weightUnit: row.weightUnit,
      barcode: row.barcode,
      next: this.nextOf(pair),
    };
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
  private reloadAfterAction(before: string | undefined): void {
    this.reload?.unsubscribe();
    const locationId = this.locationId();
    const routeId = this.routeId();
    this.reload = timer(RELOAD_MS, RELOAD_MS)
      .pipe(
        take(RELOAD_TIMES),
        concatMap(() =>
          forkJoin({
            page: this.api.getDockRoutes(locationId, {
              direction: this.direction(),
              page: 1,
              limit: 100,
            }),
            pending: this.api.getDockTasks({ locationId, routeId, status: 'PENDING' }),
            completed: this.api.getDockTasks({ locationId, routeId, status: 'COMPLETED' }),
          }),
        ),
        takeWhile(
          ({ page }) => {
            const row = page.items.find((item) => item.id === routeId) ?? null;
            return row !== null && row.stopStatus === before;
          },
          true,
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: ({ page, pending, completed }) => {
          const row = page.items.find((item) => item.id === routeId) ?? null;
          if (row) {
            this.reloadedRow.set(row);
          }
          if (!this.busy()) {
            this.rows.set([...pending, ...completed]);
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
    const roles = this.session.user()?.roles ?? [];
    return roles.some((role) => allowed.includes(role));
  }
}

/** Both tasks of the item are COMPLETED. A pair with no PHOTO task is finished with its scan. */
function isFinished(pair: TaskPair): boolean {
  return (
    pair.scan.status === 'COMPLETED' && (pair.photo === null || pair.photo.status === 'COMPLETED')
  );
}

function cameraError(error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error);
  return `Cannot use the camera: ${reason}`;
}
