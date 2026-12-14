import { Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, ParamMap, RouterLink } from '@angular/router';
import { catchError, forkJoin, map, Observable, of, switchMap } from 'rxjs';
import { Location, Page, StopType } from '../api/api.models';
import { ApiService } from '../api/api.service';
import { load, LOADING } from '../api/load-state';
import { Session } from '../auth/session';
import { PAGE_LIMIT } from '../shared/list-query';
import { Pager } from '../shared/pager';
import { dockRouteQuery, dockRow } from './dock-row';

/** What a dock manager sees per dock: the routes coming in and going out, and the work waiting. */
export interface DockSummary {
  inbound: number;
  outbound: number;
  pendingTasks: number;
}

/** Docks in the page, and the summary of each (only for a dock manager). */
export interface DockListData {
  docks: Page<Location>;
  summaries: Record<string, DockSummary> | null;
}

/** Routes read for one dock's summary; a dock rarely has more open routes than this. */
const SUMMARY_LIMIT = 100;

@Component({
  selector: 'app-dock-list',
  imports: [RouterLink, Pager],
  templateUrl: './dock-list.html',
  host: { class: 'soft' },
})
export class DockList {
  private readonly api = inject(ApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly session = inject(Session);

  /**
   * An admin sees every cross-dock; any other user only the docks assigned to them.
   * A dock manager also gets the summary of each dock.
   */
  protected readonly state = toSignal(
    this.route.queryParamMap.pipe(
      switchMap((params) =>
        load(this.docks(params).pipe(switchMap((docks) => this.withSummaries(docks)))),
      ),
    ),
    { initialValue: LOADING },
  );

  private docks(params: ParamMap): Observable<Page<Location>> {
    if (this.session.isGlobal()) {
      return this.api.getLocations({
        type: 'CROSS_DOCK',
        page: params.get('page') ?? undefined,
        limit: PAGE_LIMIT,
      });
    }
    const ids = this.session.locationIds();
    if (ids.length === 0) {
      return of({ items: [], page: 1, limit: PAGE_LIMIT, total: 0 });
    }
    return forkJoin(
      ids.map((id) => this.api.getLocation(id).pipe(catchError(() => of(null)))),
    ).pipe(
      map((found) => {
        const items = found.filter(
          (location): location is Location => location?.type === 'CROSS_DOCK',
        );
        return { items, page: 1, limit: PAGE_LIMIT, total: items.length };
      }),
    );
  }

  private withSummaries(docks: Page<Location>): Observable<DockListData> {
    if (!this.session.hasRole('DOCK_MANAGER') || docks.items.length === 0) {
      return of({ docks, summaries: null });
    }
    return forkJoin(docks.items.map((dock) => this.summary(dock.id))).pipe(
      map((list) => ({
        docks,
        summaries: Object.fromEntries(docks.items.map((dock, index) => [dock.id, list[index]])),
      })),
    );
  }

  private summary(locationId: string): Observable<DockSummary> {
    const routes = (type: StopType) =>
      this.api.getRoutes({ ...dockRouteQuery(locationId, type), limit: SUMMARY_LIMIT });
    return forkJoin([routes('DROPOFF'), routes('PICKUP')]).pipe(
      map(([inbound, outbound]) => ({
        inbound: inbound.total,
        outbound: outbound.total,
        pendingTasks:
          sum(inbound.items.map((item) => dockRow(item, locationId, 'DROPOFF').pendingTaskCount)) +
          sum(outbound.items.map((item) => dockRow(item, locationId, 'PICKUP').pendingTaskCount)),
      })),
    );
  }
}

function sum(numbers: number[]): number {
  return numbers.reduce((total, value) => total + value, 0);
}
