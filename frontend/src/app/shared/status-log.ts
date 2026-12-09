import { formatDate } from '@angular/common';
import { StatusChangeLog } from '../api/api.models';

/** One entry of a `statusChangeLog`: the status as words (`at dock`) and when it was reached. */
export interface LogLine {
  status: string;
  when: string;
}

/** The entries of a `statusChangeLog`, oldest first, as lines to show. */
export function logLines(log: StatusChangeLog | null | undefined): LogLine[] {
  return (log ?? []).flatMap((entry) =>
    Object.entries(entry).map(([key, change]) => ({
      status: key.replace(/([A-Z])/g, ' $1').toLowerCase(),
      when: change.when,
    })),
  );
}

/** `09/12 14:30` in the browser's time zone. */
export function whenLabel(iso: string): string {
  return formatDate(iso, 'dd/MM HH:mm', 'en-US');
}
