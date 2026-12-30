import { Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { combineLatest, distinctUntilChanged, map, switchMap } from 'rxjs';
import { ROUTE_STATUSES, StopType } from '../api/api.models';
import { ApiService } from '../api/api.service';
import { Session } from '../auth/session';
import { load, LOADING, LoadState } from '../api/load-state';
import { filtersFromForm, queryFromUrl } from '../shared/list-query';
import { Pager } from '../shared/pager';
import { placeLabel } from '../routes/route-list';
import { windowLabel } from '../shared/time-window';
import { dockRouteQuery, dockRow } from './dock-row';

/** Query parameters shared by the inbound and outbound lists. */
const FILTERS = ['routeNumber', 'status'] as const;

@Component({
  selector: 'app-dock-location',
  imports: [RouterLink, Pager],
  templateUrl: './dock-location.html',
  host: { class: 'soft' },
})
export class DockLocation {
  private readonly api = inject(ApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly session = inject(Session);

  /** The numbers of a dock are for admins and the dock manager, not for an operator. */
  protected readonly canSeeStats = this.session.hasRole('SYS_ADMIN', 'ADMIN', 'DOCK_MANAGER');
  protected readonly statuses = ROUTE_STATUSES;
  protected readonly placeLabel = placeLabel;
  protected readonly windowLabel = windowLabel;
  protected readonly params = toSignal(this.route.queryParamMap, {
    requireSync: true,
  });

  /** The dock named in the heading. A 404 is shown on this page. */
  protected readonly location = toSignal(
    this.route.paramMap.pipe(
      switchMap((params) => load(this.api.getLocation(params.get('locationId') ?? ''))),
    ),
    { initialValue: LOADING },
  );

  /**
   * Both lists use the same URL filters and the same `page`.
   * Each list still has its own pager, because each has its own total.
   */
  protected readonly inbound = toSignal(this.routes('DROPOFF'), { initialValue: LOADING });
  protected readonly outbound = toSignal(this.routes('PICKUP'), { initialValue: LOADING });

  /** `?list=outbound` shows the outbound routes; anything else shows the inbound ones. */
  protected showsOutbound(): boolean {
    return this.params().get('list') === 'outbound';
  }

  /** The number on a tab: the total of the list, or nothing while it loads or failed. */
  protected total(state: LoadState<{ total: number }>): number | string {
    return state.status === 'loaded' ? state.data.total : '…';
  }

  protected search(event: SubmitEvent): void {
    event.preventDefault();
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: filtersFromForm(event.target as HTMLFormElement, FILTERS),
      queryParamsHandling: 'merge',
    });
  }

  /** Drops every filter and the page. Nothing else stays in the URL. */
  protected clear(): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: {} });
  }

  /** Inbound lists the routes with a DROPOFF stop here, outbound those with a PICKUP stop here. */
  private routes(type: StopType) {
    // Only the filters and the page start a request: switching the tab (`list`) does not.
    const filters = this.route.queryParamMap.pipe(
      map((query) => queryFromUrl(query, FILTERS)),
      distinctUntilChanged((a, b) => JSON.stringify(a) === JSON.stringify(b)),
    );
    return combineLatest([this.route.paramMap, filters]).pipe(
      switchMap(([params, query]) =>
        load(
          this.api
            .getRoutes({
              ...query,
              ...dockRouteQuery(params.get('locationId') ?? '', type),
            })
            .pipe(
              map((page) => ({
                ...page,
                items: page.items.map((route) =>
                  dockRow(route, params.get('locationId') ?? '', type),
                ),
              })),
            ),
        ),
      ),
    );
  }
}
