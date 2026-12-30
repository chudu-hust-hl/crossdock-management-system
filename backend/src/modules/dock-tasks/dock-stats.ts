import { DeliveryPointStatus } from '../../common/enums/delivery-point-status.enum';
import { statusLogKey } from '../../common/utils/status-log.util';
import type { StatusChangeEntry } from '../../common/utils/status-log.util';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The UTC calendar day of a time, as `2026-04-30`. */
export function utcDay(time: Date): string {
  return time.toISOString().slice(0, 10);
}

/** The last `days` UTC days up to and including the day of `now`, oldest first. */
export function lastDays(days: number, now: Date): string[] {
  return Array.from({ length: days }, (_unused, index) =>
    utcDay(new Date(now.getTime() - (days - 1 - index) * DAY_MS)),
  );
}

/** The start (00:00 UTC) of the oldest day of `lastDays(days, now)`. */
export function startOfWindow(days: number, now: Date): Date {
  return new Date(`${lastDays(days, now)[0]}T00:00:00.000Z`);
}

function firstWhen(
  log: StatusChangeEntry[],
  status: DeliveryPointStatus,
): Date | null {
  const key = statusLogKey(status);
  const entry = log.find((candidate) => key in candidate);
  return entry ? entry[key].when : null;
}

/**
 * The minutes a stop was worked on: from the time it became `PROCESSING` to the time it
 * became `COMPLETED`. `null` when the log has no `PROCESSING` entry (a stop with one item
 * goes from `PENDING` straight to `COMPLETED`) or no `COMPLETED` entry.
 */
export function stopMinutes(log: StatusChangeEntry[]): number | null {
  const started = firstWhen(log, DeliveryPointStatus.PROCESSING);
  const finished = firstWhen(log, DeliveryPointStatus.COMPLETED);
  if (!started || !finished || finished < started) {
    return null;
  }
  return (finished.getTime() - started.getTime()) / 60000;
}

/** The completion time of a stop; `null` when it has no `COMPLETED` entry. */
export function stopCompletedAt(log: StatusChangeEntry[]): Date | null {
  return firstWhen(log, DeliveryPointStatus.COMPLETED);
}

/** The average and the longest of some durations, in minutes with one decimal. */
export function summarizeMinutes(minutes: number[]): {
  count: number;
  averageMinutes: number | null;
  longestMinutes: number | null;
} {
  if (minutes.length === 0) {
    return { count: 0, averageMinutes: null, longestMinutes: null };
  }
  const round = (value: number) => Math.round(value * 10) / 10;
  const total = minutes.reduce((sum, value) => sum + value, 0);
  return {
    count: minutes.length,
    averageMinutes: round(total / minutes.length),
    longestMinutes: round(Math.max(...minutes)),
  };
}
