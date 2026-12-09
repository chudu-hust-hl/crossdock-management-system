import { StatusChangeEntry } from '../utils/status-log.util';

/**
 * `statusChangeLog` in a response: one object per status the document reached, oldest
 * first, e.g. `{ "atDock": { "when": "2022-05-09T21:44:57.514Z" } }`.
 */
export type StatusChangeLogResponse = StatusChangeEntry[];

/** Swagger description of `statusChangeLog` (an array of one-key objects). */
export const STATUS_CHANGE_LOG_API = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: {
      type: 'object',
      properties: { when: { type: 'string', format: 'date-time' } },
    },
  },
  example: [
    { planned: { when: '2026-12-09T08:00:00.000Z' } },
    { inProgress: { when: '2026-12-09T09:30:00.000Z' } },
  ],
  description:
    'One entry per status reached, oldest first. The key is the status in camelCase.',
} as const;

/** Copy for a response, so the stored array is not exposed. */
export function toStatusChangeLogResponse(
  entries: readonly StatusChangeEntry[] | undefined,
): StatusChangeLogResponse {
  return (entries ?? []).map((entry) =>
    Object.fromEntries(
      Object.entries(entry).map(([status, change]) => [
        status,
        { when: change.when },
      ]),
    ),
  );
}
