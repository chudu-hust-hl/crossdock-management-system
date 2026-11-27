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
  DockTaskType,
  UserRole,
} from '../api/api.models';
import { ApiService, errorMessage } from '../api/api.service';
import { load, LOADING } from '../api/load-state';
import { Session } from '../auth/session';
import { placeLabel } from '../routes/route-list';
import { DockCamera } from './dock-camera';

/** Who may see the task list. Anyone else is not offered the request. */
const CAN_WORK: readonly UserRole[] = ['SYS_ADMIN', 'DOCK_MANAGER', 'DOCK_OPERATOR'];
/** Who may scan and take photos. A DOCK_MANAGER sees the list, not the camera. */
const CAN_SCAN: readonly UserRole[] = ['SYS_ADMIN', 'DOCK_OPERATOR'];

/** The same decoded code within this many milliseconds is ignored. */
const REPEAT_MS = 1000;
/** After a scan the dock list is reloaded this often, at most `RELOAD_TIMES` times. */
const RELOAD_MS = 500;
const RELOAD_TIMES = 6;

/**
 * What the scan area shows: the barcode camera, the typed-code field, the item
 * just scanned with Take photo / Skip, the photo camera, or the photo preview.
 */
type ScanStep = 'camera' | 'typing' | 'scanned' | 'photo' | 'preview';

/** The route, plus the dock row for this direction when the list includes it. */
interface DockWorkView {
  routeNumber: string;
  row: DockRoute | null;
}

@Component({
  selector: 'app-dock-work',
  imports: [RouterLink],
  templateUrl: './dock-work.html',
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
   * The route number comes from `GET /routes/:id`. The other end, stop status,
   * and pending count come from the dock list for this direction.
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
              }),
            ),
          ),
        );
      }),
    ),
    { initialValue: LOADING },
  );

  /**
   * Pending tasks at this dock. Not requested unless the logged-in user
   * may work a dock.
   */
  protected readonly tasks = toSignal(
    combineLatest([this.route.paramMap, this.route.queryParamMap]).pipe(
      switchMap(([params, query]) => {
        if (!this.canWork() || !query.get('direction')) {
          return of(null);
        }
        return load(
          this.api.getDockTasks({
            locationId: params.get('locationId') ?? '',
            routeId: params.get('routeId') ?? '',
          }),
        );
      }),
    ),
    { initialValue: null },
  );

  /**
   * The pending rows: loaded by `tasks`, replaced by each scan's answer. Their
   * barcodes are only compared with a scanned code; the template never shows them.
   */
  private readonly pending = linkedSignal<DockTaskRow[]>(() => {
    const state = this.tasks();
    return state?.status === 'loaded' ? state.data : [];
  });

  protected readonly pendingCount = computed(() => this.pending().length);

  /** How many pending tasks of each type; the only part of the rows the page shows. */
  protected readonly pendingByType = computed(() => {
    const counts = new Map<DockTaskType, number>();
    for (const row of this.pending()) {
      counts.set(row.type, (counts.get(row.type) ?? 0) + 1);
    }
    return [...counts].map(([type, count]) => ({ type, count }));
  });

  /** The dock row as the last reload after a scan returned it. */
  private readonly reloadedRow = signal<DockRoute | null>(null);

  /** The dock row of the heading: from the reloads after a scan, else from `state`. */
  protected readonly row = computed(() => {
    const current = this.state();
    return this.reloadedRow() ?? (current.status === 'loaded' ? current.data.row : null);
  });

  protected readonly step = signal<ScanStep>('camera');
  /** A scan or a photo request is running. */
  protected readonly busy = signal(false);
  /** The last code has no pending task at this dock on this route. */
  protected readonly miss = signal(false);
  protected readonly error = signal<string | null>(null);
  /** The item just scanned. The operator produced its code, so it may be shown. */
  protected readonly scannedItemCode = signal<string | null>(null);
  protected readonly previewUrl = signal<string | null>(null);

  private readonly video = viewChild<ElementRef<HTMLVideoElement>>('camera');
  private scanTaskId: string | null = null;
  private photo: Blob | null = null;
  private lastCode = { code: '', at: 0 };
  private reload: Subscription | null = null;

  constructor() {
    // The barcode camera runs whenever the scan area waits for a code. After an
    // error it stays closed until Scan again, so a failing code is not resent.
    effect(() => {
      const video = this.video()?.nativeElement;
      const waiting =
        this.step() === 'camera' &&
        !this.busy() &&
        this.error() === null &&
        this.tasks()?.status === 'loaded' &&
        this.pendingCount() > 0;
      if (video && waiting && this.canScan()) {
        untracked(() => this.openBarcodeCamera(video));
      }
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

  protected locationId(): string {
    return this.route.snapshot.paramMap.get('locationId') ?? '';
  }

  protected routeId(): string {
    return this.route.snapshot.paramMap.get('routeId') ?? '';
  }

  /**
   * Checks a decoded or typed code against the pending barcodes. A match stops
   * the camera and sends the scan; anything else only says so.
   */
  protected submitCode(raw: string): void {
    const code = raw.trim();
    const now = Date.now();
    const repeated = code === this.lastCode.code && now - this.lastCode.at < REPEAT_MS;
    if (!code || this.busy() || repeated) {
      return;
    }
    this.lastCode = { code, at: now };
    const task = this.pending().find((row) => row.barcode === code);
    if (!task) {
      this.miss.set(true);
      return;
    }

    this.camera.stop();
    this.miss.set(false);
    this.error.set(null);
    this.busy.set(true);
    const stopStatus = this.row()?.stopStatus;
    this.api
      .scan({ routeId: this.routeId(), locationId: this.locationId(), barcode: code })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          this.replacePending(result);
          this.scanTaskId = result.completedTasks[0]?.id ?? null;
          this.scannedItemCode.set(task.itemCode);
          this.step.set('scanned');
          this.busy.set(false);
          this.reloadStopStatus(stopStatus);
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
  }

  protected cantScan(): void {
    this.camera.stop();
    this.miss.set(false);
    this.error.set(null);
    this.step.set('typing');
  }

  protected useCamera(): void {
    this.miss.set(false);
    this.error.set(null);
    this.step.set('camera');
  }

  /** Skip: no photo for this scan; back to the barcode camera. */
  protected skip(): void {
    this.camera.stop();
    this.clearPreview();
    this.error.set(null);
    this.scannedItemCode.set(null);
    this.step.set('camera');
  }

  protected takePhoto(): void {
    const video = this.video()?.nativeElement;
    if (!video) {
      return;
    }
    this.clearPreview();
    this.error.set(null);
    this.step.set('photo');
    this.camera.showPhotoCamera(video).catch((error: unknown) => {
      this.error.set(cameraError(error));
    });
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
      this.photo = photo;
      this.previewUrl.set(URL.createObjectURL(photo));
      this.step.set('preview');
    } catch (error) {
      this.error.set(cameraError(error));
    }
  }

  protected retake(): void {
    this.takePhoto();
  }

  protected savePhoto(): void {
    const photo = this.photo;
    const scanTaskId = this.scanTaskId;
    if (!photo || !scanTaskId || this.busy()) {
      return;
    }
    this.error.set(null);
    this.busy.set(true);
    this.api
      .addPhoto({ routeId: this.routeId(), locationId: this.locationId(), scanTaskId }, photo)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.clearPreview();
          this.scannedItemCode.set(null);
          this.step.set('camera');
          this.busy.set(false);
        },
        error: (error: unknown) => {
          this.error.set(errorMessage(error));
          this.busy.set(false);
        },
      });
  }

  private openBarcodeCamera(video: HTMLVideoElement): void {
    this.camera
      .scanBarcodes(video, (code) => this.submitCode(code))
      .catch((error: unknown) => this.error.set(cameraError(error)));
  }

  /** Drops the tasks the scan completed and adds the new ones at this dock and route. */
  private replacePending(result: DockActionResult): void {
    const completed = new Set(result.completedTasks.map((task) => task.id));
    this.pending.update((rows) => {
      const added = result.pendingTasks
        .filter(
          (task) =>
            task.routeId === this.routeId() &&
            task.locationId === this.locationId() &&
            !rows.some((row) => row.id === task.id),
        )
        .map((task): DockTaskRow => ({ id: task.id, type: task.type, itemCode: null, barcode: null }));
      return [...rows.filter((row) => !completed.has(row.id)), ...added];
    });
  }

  /**
   * The rollup runs after the scan returns, so the stop status is reloaded until
   * it changes. The page never sets a status itself.
   */
  private reloadStopStatus(before: string | undefined): void {
    this.reload?.unsubscribe();
    this.reload = timer(RELOAD_MS, RELOAD_MS)
      .pipe(
        take(RELOAD_TIMES),
        concatMap(() =>
          this.api.getDockRoutes(this.locationId(), {
            direction: this.direction(),
            page: 1,
            limit: 100,
          }),
        ),
        map((page) => page.items.find((item) => item.id === this.routeId()) ?? null),
        takeWhile((row) => row !== null && row.stopStatus === before, true),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (row) => {
          if (row) {
            this.reloadedRow.set(row);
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

function cameraError(error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error);
  return `Cannot use the camera: ${reason}`;
}
