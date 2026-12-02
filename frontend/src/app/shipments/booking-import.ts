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
})
export class BookingImport {
  private readonly api = inject(ApiService);
  private readonly route = inject(ActivatedRoute);
  protected readonly bookingRowLine = bookingRowLine;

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
          takeWhile(
            (state) => state.status === 'loaded' && state.data.status === 'PENDING',
            true,
          ),
        );
      }),
      startWith<LoadState<BookingBatch>>(LOADING),
    ),
    { initialValue: LOADING as LoadState<BookingBatch> },
  );
}

/** `4 PENDING`, `4 S-0001-1126 PENDING`, `4 S-0001-1126 PLANNED`, or `4` plus the error. */
export function bookingRowLine(row: BookingBatchRow): string {
  if (row.status === 'BOOKED') {
    const plan = row.planStatus ?? 'PENDING';
    return `${row.rowNumber} ${row.shipmentCode ?? ''} ${plan}`;
  }
  if (row.status === 'FAILED') {
    return `${row.rowNumber} ${row.error ?? ''}`;
  }
  return `${row.rowNumber} PENDING`;
}
