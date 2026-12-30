import { Component, computed, inject, signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { combineLatest, switchMap } from 'rxjs';
import { ApiService } from '../api/api.service';
import { load, LOADING } from '../api/load-state';

/** The periods a manager can pick, in days. */
export const PERIODS = [7, 14, 30, 90] as const;

/** One bar of the chart: its height is the share of the busiest day, so a quiet period stays readable. */
export interface Bar {
  date: string;
  /** The label under the bar: the day of the month. */
  label: string;
  scannedIn: number;
  scannedOut: number;
  inHeight: string;
  outHeight: string;
}

/** The numbers of one dock: scans per day, how long its stops are worked on, and the items lost there. */
@Component({
  selector: 'app-dock-stats',
  imports: [RouterLink],
  templateUrl: './dock-stats.html',
  host: { class: 'soft' },
})
export class DockStats {
  private readonly api = inject(ApiService);
  private readonly route = inject(ActivatedRoute);

  protected readonly periods = PERIODS;
  protected readonly days = signal<number>(14);

  protected readonly location = toSignal(
    this.route.paramMap.pipe(
      switchMap((params) => load(this.api.getLocation(params.get('locationId') ?? ''))),
    ),
    { initialValue: LOADING },
  );

  protected readonly stats = toSignal(
    combineLatest([this.route.paramMap, toObservable(this.days)]).pipe(
      switchMap(([params, days]) =>
        load(this.api.getDockStats({ locationId: params.get('locationId') ?? '', days })),
      ),
    ),
    { initialValue: LOADING },
  );

  /** The bars of the loaded period; empty while it loads. */
  protected readonly bars = computed<Bar[]>(() => {
    const state = this.stats();
    if (state.status !== 'loaded') {
      return [];
    }
    const busiest = Math.max(
      1,
      ...state.data.daily.flatMap((day) => [day.scannedIn, day.scannedOut]),
    );
    const height = (count: number) => `${(count / busiest) * 100}%`;
    return state.data.daily.map((day) => ({
      ...day,
      label: day.date.slice(8),
      inHeight: height(day.scannedIn),
      outHeight: height(day.scannedOut),
    }));
  });

  /** The scans of the whole period. */
  protected readonly totals = computed(() => ({
    scannedIn: this.bars().reduce((sum, bar) => sum + bar.scannedIn, 0),
    scannedOut: this.bars().reduce((sum, bar) => sum + bar.scannedOut, 0),
  }));

  protected pick(event: Event): void {
    this.days.set(Number((event.target as HTMLSelectElement).value));
  }

  /** Minutes with one decimal, or a dash when there is nothing to measure. */
  protected minutes(value: number | null): string {
    return value === null ? '–' : `${value} min`;
  }
}
