import { DatePipe } from '@angular/common';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import {
  BehaviorSubject,
  combineLatest,
  finalize,
  Subject,
  Subscription,
  switchMap,
  take,
  takeWhile,
  tap,
  timer,
} from 'rxjs';
import {
  RouteCandidate,
  RouteLocation,
  RouteShipment,
  RouteStatus,
  RouteStop,
  RouteView,
  UserRole,
} from '../api/api.models';
import { ApiService, errorMessage } from '../api/api.service';
import { load, LOADING } from '../api/load-state';
import { Session } from '../auth/session';
import { scheduleLabel } from './route-list';

/** Who may move shipments onto a route and confirm a store end; the same roles the API accepts. */
const CAN_ADD: readonly UserRole[] = ['SYS_ADMIN', 'DOCK_MANAGER'];
/** After pickup or delivery the detail is reloaded this often, at most `RELOAD_TIMES` more times. */
const RELOAD_MS = 500;
const RELOAD_TIMES = 6;

@Component({
  selector: 'app-route-detail',
  imports: [RouterLink, DatePipe],
  templateUrl: './route-detail.html',
})
export class RouteDetail {
  private readonly api = inject(ApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly session = inject(Session);
  private readonly destroyRef = inject(DestroyRef);
  private readonly reloads = new BehaviorSubject<void>(undefined);
  private readonly candidateLoads = new Subject<string>();
  /** The reload that waits for the route status to change after a store action. */
  private statusReload: Subscription | null = null;

  protected readonly scheduleLabel = scheduleLabel;

  /** `GET /routes/:id` for the ULID in the URL; again after a saved move. */
  protected readonly state = toSignal(
    combineLatest([this.route.paramMap, this.reloads]).pipe(
      switchMap(([params]) => load(this.api.getRoute(params.get('id') ?? ''))),
    ),
    { initialValue: LOADING },
  );

  /** The add panel is open. It is not a separate route. */
  protected readonly adding = signal(false);
  protected readonly saving = signal(false);
  protected readonly selected = signal<ReadonlySet<string>>(new Set());
  /** The failure of the last save, shown in the panel. The selection stays. */
  protected readonly addError = signal<string | null>(null);
  /** A pickup or delivery request is running. */
  protected readonly confirming = signal(false);
  /** The failure of the last store action, shown above the buttons. The view stays. */
  protected readonly actionError = signal<string | null>(null);
  protected readonly candidates = toSignal(
    this.candidateLoads.pipe(switchMap((id) => load(this.api.getRouteCandidates(id)))),
    { initialValue: LOADING },
  );

  /** Add is shown only on a PLANNED route, and only for a dock manager or a system admin. */
  protected canAdd(view: RouteView): boolean {
    return view.route.status === 'PLANNED' && this.mayConfirm();
  }

  /** Pickup is the store at stop 1 of a route that has not left yet. */
  protected canConfirmPickup(view: RouteView): boolean {
    return (
      view.route.status === 'PLANNED' &&
      this.mayConfirm() &&
      this.locationOf(view, view.route.fromLocationId)?.type === 'STORE'
    );
  }

  /** Delivery is the store at stop 2 of a route that is already on the road. */
  protected canConfirmDelivery(view: RouteView): boolean {
    return (
      view.route.status === 'IN_PROGRESS' &&
      this.mayConfirm() &&
      this.locationOf(view, view.route.toLocationId)?.type === 'STORE'
    );
  }

  /** A cross-dock stop 1 opens scan-out. A store, or a missing location, has no link. */
  protected scanOut(view: RouteView): RouteLocation | undefined {
    const location = this.locationOf(view, view.route.fromLocationId);
    return location?.type === 'CROSS_DOCK' ? location : undefined;
  }

  /** A cross-dock stop 2 opens scan-in. A store, or a missing location, has no link. */
  protected scanIn(view: RouteView): RouteLocation | undefined {
    const location = this.locationOf(view, view.route.toLocationId);
    return location?.type === 'CROSS_DOCK' ? location : undefined;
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

  /** Snapshot rows grouped by the child shipment's code. */
  protected snapshotGroups(view: RouteView): { code: string; rows: RouteView['route']['items'] }[] {
    const codeOf = new Map(view.shipments.map((shipment) => [shipment.id, shipment.code]));
    const groups = new Map<string, RouteView['route']['items']>();
    for (const item of view.route.items) {
      const code = codeOf.get(item.shipmentId) ?? item.shipmentId;
      const rows = groups.get(code);
      if (rows) {
        rows.push(item);
      } else {
        groups.set(code, [item]);
      }
    }
    return [...groups.entries()].map(([code, rows]) => ({ code, rows }));
  }

  protected openAdd(): void {
    this.adding.set(true);
    this.selected.set(new Set());
    this.addError.set(null);
    this.candidateLoads.next(this.route.snapshot.paramMap.get('id') ?? '');
  }

  /** Closes the panel. It does not call the API. */
  protected cancelAdd(): void {
    this.adding.set(false);
    this.addError.set(null);
  }

  protected toggle(id: string, checked: boolean): void {
    const next = new Set(this.selected());
    if (checked) {
      next.add(id);
    } else {
      next.delete(id);
    }
    this.selected.set(next);
  }

  protected checkboxChecked(event: Event): boolean {
    return event.target instanceof HTMLInputElement && event.target.checked;
  }

  protected saveSelected(routeId: string): void {
    const listed = this.candidates();
    this.save(routeId, listed.status === 'loaded' ? listed.data : []);
  }

  /** One store action at a time. The status on screen comes only from the next reload. */
  protected confirm(action: 'pickup' | 'delivery'): void {
    const current = this.state();
    if (this.confirming() || current.status !== 'loaded') {
      return;
    }
    const before = current.data.route.status;
    const routeId = current.data.route.id;
    this.actionError.set(null);
    this.confirming.set(true);
    const request =
      action === 'pickup' ? this.api.confirmPickup(routeId) : this.api.confirmDelivery(routeId);
    request
      .pipe(
        finalize(() => this.confirming.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.actionError.set(null);
          this.reloadUntilStatusChanges(before);
        },
        error: (error: unknown) => this.actionError.set(errorMessage(error)),
      });
  }

  protected save(routeId: string, rows: RouteCandidate[]): void {
    const chosen = this.selected();
    const shipmentIds = rows.filter((row) => chosen.has(row.id)).map((row) => row.id);
    if (shipmentIds.length === 0 || this.saving()) {
      return;
    }
    this.saving.set(true);
    this.addError.set(null);
    this.api
      .addRouteShipments(routeId, shipmentIds)
      .pipe(
        finalize(() => this.saving.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.adding.set(false);
          this.reloads.next();
        },
        error: (error: unknown) => this.addError.set(errorMessage(error)),
      });
  }

  private mayConfirm(): boolean {
    const roles = this.session.user()?.roles ?? [];
    return roles.some((role) => CAN_ADD.includes(role));
  }

  /**
   * The queue chain runs after the action returns, so the route is reloaded at once
   * and then until its status changes. The page never sets a status itself.
   */
  private reloadUntilStatusChanges(before: RouteStatus): void {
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

  private statusChanged(before: RouteStatus): boolean {
    const current = this.state();
    return current.status === 'loaded' && current.data.route.status !== before;
  }
}
