import { Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { catchError, exhaustMap, map, of, startWith, switchMap, takeWhile, timer } from 'rxjs';
import { BookingBatch, BookingBatchRow } from '../api/api.models';
import { ApiService, errorMessage } from '../api/api.service';
import { LoadState, LOADING } from '../api/load-state';

/** How often the page reads the batch again while any row is still PENDING. */
const POLL_MS = 500;

@Component({
  selector: 'app-booking-import',
  imports: [RouterLink],
  templateUrl: './booking-import.html',
  host: { class: 'soft' },
})
export class BookingImport {
  private readonly api = inject(ApiService);
  private readonly route = inject(ActivatedRoute);
  protected readonly resultLabel = resultLabel;
  protected readonly resultStatus = resultStatus;

  /**
   * Loads the batch, then reloads it until the status is FINISHED. A later
   * request does not replace the page with "Loading…".
   */
  protected readonly state = toSignal(
    this.route.paramMap.pipe(
      switchMap((params) => {
        const id = params.get('id') ?? '';
        return timer(POLL_MS, POLL_MS).pipe(
          startWith(0),
          exhaustMap(() =>
            this.api.getBookingBatch(id).pipe(
              map((data): LoadState<BookingBatch> => ({ status: 'loaded', data })),
              catchError((error: unknown) =>
                of<LoadState<BookingBatch>>({ status: 'error', message: errorMessage(error) }),
              ),
            ),
          ),
          takeWhile((state) => state.status === 'loaded' && state.data.status === 'PENDING', true),
        );
      }),
      startWith<LoadState<BookingBatch>>(LOADING),
    ),
    { initialValue: LOADING as LoadState<BookingBatch> },
  );
}

/** What a row shows: `PENDING`, `FAILED`, or, once booked, the plan: `PENDING`, `PLANNED`, `FAILED`. */
export function resultLabel(row: BookingBatchRow): string {
  if (row.status === 'BOOKED') {
    return row.planStatus ?? 'PENDING';
  }
  return row.status;
}

/** The colour of the chip: a planned row is done, a failed one is red, the rest still waits. */
export function resultStatus(row: BookingBatchRow): string {
  const label = resultLabel(row);
  return label === 'PLANNED' ? 'COMPLETED' : label === 'FAILED' ? 'EXCEPTION' : 'PENDING';
}
