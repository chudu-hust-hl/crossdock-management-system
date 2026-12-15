/**
 * `statusChangeLog` of a Shipment, a Route and a Route stop: an array that gets one
 * object for every status the document reached, e.g. `{ atDock: { when } }`. The key
 * is the status in camelCase. A status may appear more than once (a root shipment
 * alternates IN_TRANSIT and AT_DOCK). This file is the only place that assigns the
 * `status` of those documents, so a status never changes without a log entry
 * (`status-log.util.spec.ts` checks the source for any other assignment).
 */
export type StatusChangeEntry = Record<string, { when: Date }>;

export interface StatusLogged<S extends string = string> {
  status: S;
  statusChangeLog: StatusChangeEntry[];
}

/** `IN_TRANSIT` becomes `inTransit`, `AT_DOCK` becomes `atDock`. */
export function statusLogKey(status: string): string {
  return status
    .toLowerCase()
    .replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());
}

export function statusEntry(status: string, when: Date): StatusChangeEntry {
  return { [statusLogKey(status)]: { when } };
}

function whenOf(entry: StatusChangeEntry): number {
  return Object.values(entry)[0].when.getTime();
}

/** Puts an entry in its place by time: a late event may carry a time before the last entry. */
function insertByTime(
  log: StatusChangeEntry[],
  entry: StatusChangeEntry,
): void {
  const late = log.length > 0 && whenOf(entry) < whenOf(log[log.length - 1]);
  log.push(entry);
  if (late) {
    // The sort is stable, so entries with the same time keep the order they were added in.
    log.sort((left, right) => whenOf(left) - whenOf(right));
  }
}

/**
 * Moves the document to `next` and logs it. `when` is the time the change happened
 * (the completion time of the dock action), not the time it is processed; the log stays
 * in time order even when a late event arrives. Nothing happens when the document already
 * has that status, so a retried message never adds the same entry twice. Returns
 * whether the status changed.
 */
export function setStatus<S extends string>(
  target: StatusLogged<S>,
  next: S,
  when: Date,
): boolean {
  if (target.status === next) {
    return false;
  }
  target.status = next;
  insertByTime(target.statusChangeLog, statusEntry(next, when));
  return true;
}

/** Logs the status a new document starts with, once. */
export function logInitialStatus(target: StatusLogged, when: Date): void {
  if (target.statusChangeLog.length === 0) {
    insertByTime(target.statusChangeLog, statusEntry(target.status, when));
  }
}

/** Mongoose validator: every entry has exactly one key, holding `{ when: Date }`. */
export function isStatusLog(entries: unknown): boolean {
  return (
    Array.isArray(entries) &&
    entries.every((entry: unknown) => {
      if (typeof entry !== 'object' || entry === null) {
        return false;
      }
      const values = Object.values(entry);
      return (
        values.length === 1 &&
        typeof values[0] === 'object' &&
        values[0] !== null &&
        (values[0] as { when?: unknown }).when instanceof Date
      );
    })
  );
}
