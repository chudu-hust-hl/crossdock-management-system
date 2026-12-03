import { formatDate } from '@angular/common';
import { TimeWindow } from '../api/api.models';

/**
 * A window on one line in the browser's time zone: `03/12 08:00–10:00`, or
 * `03/12 22:00–04/12 02:00` when it crosses midnight. An unknown end is `…`;
 * a window with no time at all is `–`.
 */
export function windowLabel(window: TimeWindow | null | undefined): string {
  const from = window?.from ?? null;
  const to = window?.to ?? null;
  if (!from && !to) {
    return '–';
  }
  const day = (iso: string) => formatDate(iso, 'dd/MM', 'en-US');
  const time = (iso: string) => formatDate(iso, 'HH:mm', 'en-US');
  if (from && to) {
    return day(from) === day(to)
      ? `${day(from)} ${time(from)}–${time(to)}`
      : `${day(from)} ${time(from)}–${day(to)} ${time(to)}`;
  }
  return from ? `${day(from)} ${time(from)}–…` : `…–${day(to!)} ${time(to!)}`;
}
