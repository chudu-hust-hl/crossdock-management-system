import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import {
  BehaviorSubject,
  combineLatest,
  finalize,
  Subscription,
  switchMap,
  take,
  takeWhile,
  tap,
  timer,
} from 'rxjs';
import {
  RouteLocation,
  RouteShipment,
  RouteStop,
  RouteUpdate,
  RouteView,
  StopRef,
  UserRole,
} from '../api/api.models';
import { ApiService, errorMessage } from '../api/api.service';
import { load, LOADING } from '../api/load-state';
import { Session } from '../auth/session';
import { logLines, whenLabel } from '../shared/status-log';
import { windowLabel } from '../shared/time-window';
import { ItemLink } from '../items/item-modal';

/** Who may change a route; the same roles the API accepts. A manager only at their own docks. */
const CAN_MANAGE: readonly UserRole[] = ['SYS_ADMIN', 'ADMIN', 'DOCK_MANAGER'];
/** After a store action the detail is reloaded this often, at most `RELOAD_TIMES` more times. */
const RELOAD_MS = 500;
const RELOAD_TIMES = 6;

/** Rows of one leg; `bookingId` is the page that code opens. */
interface SnapshotGroup {
  code: string;
  bookingId: string | null;
  rows: RouteView['route']['items'];
}

@Component({
  selector: 'app-route-detail',
  imports: [ItemLink, RouterLink],
  templateUrl: './route-detail.html',
  host: { class: 'soft' },
})
export class RouteDetail {
  private readonly api = inject(ApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly session = inject(Session);
  private readonly destroyRef = inject(DestroyRef);
  private readonly reloads = new BehaviorSubject<void>(undefined);
  /** The reload that waits for the stops to change after a store action. */
  private statusReload: Subscription | null = null;

  protected readonly windowLabel = windowLabel;
  protected readonly logLines = logLines;
  protected readonly whenLabel = whenLabel;

  /** `GET /routes/:id` for the ULID in the URL; again after every saved change. */
  protected readonly state = toSignal(
    combineLatest([this.route.paramMap, this.reloads]).pipe(
      switchMap(([params]) => load(this.api.getRoute(params.get('id') ?? ''))),
    ),
    { initialValue: LOADING },
  );

  /** The add panel is open. It is not a separate route. */
  protected readonly adding = signal(false);
  /** What the operator typed in the add panel: shipment codes. */
  protected readonly codesText = signal('');
  /** A request that changes the route is running. */
  protected readonly saving = signal(false);
  /** The failure of the last change, shown above the stops. The view stays. */
  protected readonly actionError = signal<string | null>(null);
  /** The stop whose "mark failed" waits for a second click. */
  protected readonly failing = signal<StopRef | null>(null);
  /** Adding, removing and reordering are for a PLANNED route and a dock manager or admin. */
  protected canEdit(view: RouteView): boolean {
    return view.route.status === 'PLANNED' && this.mayManage(view);
  }

  /** A stop that has not finished can be marked failed by a dock manager or admin. */
  protected canFail(view: RouteView, stop: RouteStop): boolean {
    return this.mayManage(view) && stop.status !== 'COMPLETED' && stop.status !== 'FAILED';
  }

  /** Pickup or delivery is confirmed at a store stop that has not finished; only a SYS_ADMIN or ADMIN may. */
  protected canConfirm(view: RouteView, stop: RouteStop): boolean {
    return (
      this.session.hasRole('SYS_ADMIN', 'ADMIN') &&
      this.canFail(view, stop) &&
      view.route.status !== 'COMPLETED' &&
      this.locationOf(view, stop.locationId)?.type === 'STORE'
    );
  }

  protected stops(view: RouteView): RouteStop[] {
    return [...view.route.stops].sort((left, right) => left.sequence - right.sequence);
  }

  protected locationOf(view: RouteView, locationId: string): RouteLocation | undefined {
    return view.locations.find((location) => location.id === locationId);
  }

  /** A child opens its booking. A root, if one were listed, opens itself. */
  protected bookingId(shipment: RouteShipment): string {
    return shipment.parentId ?? shipment.id;
  }

  /** Shipments listed on this stop, in the stop's `shipmentIds` order. */
  protected shipmentsAt(view: RouteView, stop: RouteStop): RouteShipment[] {
    const byId = new Map(view.shipments.map((shipment) => [shipment.id, shipment]));
    return stop.shipmentIds.flatMap((id) => {
      const shipment = byId.get(id);
      return shipment ? [shipment] : [];
    });
  }

  /** Item rows grouped by the code of the leg that carries them. */
  protected snapshotGroups(view: RouteView): SnapshotGroup[] {
    const byId = new Map(view.shipments.map((shipment) => [shipment.id, shipment]));
    const groups = new Map<string, SnapshotGroup>();
    for (const item of view.route.items) {
      const shipment = byId.get(item.shipmentId);
      const code = shipment?.code ?? item.shipmentId;
      const group = groups.get(code);
      if (group) {
        group.rows.push(item);
      } else {
        groups.set(code, {
          code,
          bookingId: shipment ? this.bookingId(shipment) : null,
          rows: [item],
        });
      }
    }
    return [...groups.values()];
  }

  /** Swaps the stop with its neighbour and sends the whole new order. */
  protected move(view: RouteView, index: number, step: -1 | 1): void {
    const refs = this.stops(view).map(toRef);
    const target = index + step;
    if (target < 0 || target >= refs.length) {
      return;
    }
    [refs[index], refs[target]] = [refs[target], refs[index]];
    this.update(view.route.id, { stopOrder: refs });
  }

  protected removeLeg(view: RouteView, shipmentId: string): void {
    this.update(view.route.id, { removeShipmentIds: [shipmentId] });
  }

  /** The first click asks, the second one marks the stop failed. */
  protected askFail(stop: RouteStop): void {
    this.failing.set(toRef(stop));
  }

  protected cancelFail(): void {
    this.failing.set(null);
  }

  protected isFailing(stop: RouteStop): boolean {
    const target = this.failing();
    return target?.locationId === stop.locationId && target.type === stop.type;
  }

  protected fail(view: RouteView, stop: RouteStop): void {
    this.failing.set(null);
    this.update(view.route.id, { failStops: [toRef(stop)] });
  }

  protected openAdd(): void {
    this.adding.set(true);
    this.codesText.set('');
    this.actionError.set(null);
  }

  /** Closes the panel. It does not call the API. */
  protected cancelAdd(): void {
    this.adding.set(false);
  }

  protected typeCodes(event: Event): void {
    this.codesText.set((event.target as HTMLTextAreaElement).value);
  }

  /** The typed codes, as the API takes them. */
  protected typedCodes(): string[] {
    return codesOf(this.codesText());
  }

  protected saveCodes(routeId: string): void {
    const addShipmentCodes = this.typedCodes();
    if (addShipmentCodes.length === 0) {
      return;
    }
    this.update(routeId, { addShipmentCodes }, () => this.adding.set(false));
  }

  /** The pickup or the delivery of one store stop. The status on screen comes from the next reload. */
  protected confirm(view: RouteView, stop: RouteStop): void {
    if (this.saving()) {
      return;
    }
    const before = statusKey(view);
    this.actionError.set(null);
    this.saving.set(true);
    this.api
      .confirmStop({ routeId: view.route.id, locationId: stop.locationId, type: stop.type })
      .pipe(
        finalize(() => this.saving.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => this.reloadUntilStatusChanges(before),
        error: (error: unknown) => this.actionError.set(errorMessage(error)),
      });
  }

  /**
   * One change at a time: `PUT /routes/:id`. The error (400, 409) is shown as it is. A
   * route that lost its last leg is gone, so the page returns to the list.
   */
  private update(routeId: string, body: RouteUpdate, done?: () => void): void {
    if (this.saving()) {
      return;
    }
    this.saving.set(true);
    this.actionError.set(null);
    this.api
      .updateRoute(routeId, body)
      .pipe(
        finalize(() => this.saving.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (view) => {
          done?.();
          if (view.route.shipmentIds.length === 0) {
            void this.router.navigate(['/routes']);
          } else {
            this.reloads.next();
          }
        },
        error: (error: unknown) => this.actionError.set(errorMessage(error)),
      });
  }

  /** A manager changes only a route with a stop at one of their docks; a SYS_ADMIN or ADMIN any route. */
  private mayManage(view: RouteView): boolean {
    if (!this.session.hasRole(...CAN_MANAGE)) {
      return false;
    }
    return (
      this.session.isGlobal() ||
      view.route.stops.some((stop) => this.session.canAccessDock(stop.locationId))
    );
  }

  /**
   * The queue chain runs after the action returns, so the route is reloaded at once
   * and then until a status changes. The page never sets a status itself.
   */
  private reloadUntilStatusChanges(before: string): void {
    this.statusReload?.unsubscribe();
    this.reloads.next();
    this.statusReload = timer(RELOAD_MS, RELOAD_MS)
      .pipe(
        take(RELOAD_TIMES),
        takeWhile(() => !this.statusChanged(before)),
        tap(() => this.reloads.next()),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe();
  }

  private statusChanged(before: string): boolean {
    const current = this.state();
    return current.status === 'loaded' && statusKey(current.data) !== before;
  }
}

function toRef(stop: RouteStop): StopRef {
  return { type: stop.type, locationId: stop.locationId };
}

/** The route status and the stop statuses as one string; it changes when any of them moves on. */
function statusKey(view: RouteView): string {
  return [view.route.status, ...view.route.stops.map((stop) => stop.status)].join(',');
}

/** Shipment codes typed separated by commas, spaces or new lines: upper case, each once. */
function codesOf(text: string): string[] {
  const codes = text
    .split(/[\s,]+/)
    .map((code) => code.trim().toUpperCase())
    .filter((code) => code !== '');
  return [...new Set(codes)];
}
