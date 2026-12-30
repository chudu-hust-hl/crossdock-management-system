import { statusEntry } from '../../common/utils/status-log.util';
import {
  lastDays,
  startOfWindow,
  stopCompletedAt,
  stopMinutes,
  summarizeMinutes,
  utcDay,
} from './dock-stats';

const at = (iso: string) => new Date(iso);

describe('dock stats helpers', () => {
  const now = at('2026-03-02T23:30:00.000Z');

  it('lists the last days up to today, oldest first, across a month end', () => {
    expect(lastDays(4, now)).toEqual([
      '2026-02-27',
      '2026-02-28',
      '2026-03-01',
      '2026-03-02',
    ]);
    expect(lastDays(1, now)).toEqual(['2026-03-02']);
  });

  it('starts the window at 00:00 UTC of its first day', () => {
    expect(startOfWindow(3, now).toISOString()).toBe(
      '2026-02-28T00:00:00.000Z',
    );
  });

  it('names a day in UTC, not in the local zone', () => {
    expect(utcDay(at('2026-03-02T23:59:59.999Z'))).toBe('2026-03-02');
    expect(utcDay(at('2026-03-03T00:00:00.000Z'))).toBe('2026-03-03');
  });

  describe('stopMinutes', () => {
    it('is the time from PROCESSING to COMPLETED', () => {
      expect(
        stopMinutes([
          statusEntry('PENDING', at('2026-03-02T08:00:00Z')),
          statusEntry('PROCESSING', at('2026-03-02T09:00:00Z')),
          statusEntry('COMPLETED', at('2026-03-02T09:45:30Z')),
        ]),
      ).toBe(45.5);
    });

    it('is null for a stop that went from PENDING to COMPLETED, or is not completed', () => {
      expect(
        stopMinutes([
          statusEntry('PENDING', at('2026-03-02T08:00:00Z')),
          statusEntry('COMPLETED', at('2026-03-02T09:00:00Z')),
        ]),
      ).toBeNull();
      expect(
        stopMinutes([
          statusEntry('PENDING', at('2026-03-02T08:00:00Z')),
          statusEntry('PROCESSING', at('2026-03-02T09:00:00Z')),
        ]),
      ).toBeNull();
    });

    it('reads the first PROCESSING when the stop was PROCESSING more than once', () => {
      expect(
        stopMinutes([
          statusEntry('PROCESSING', at('2026-03-02T09:00:00Z')),
          statusEntry('PROCESSING', at('2026-03-02T09:20:00Z')),
          statusEntry('COMPLETED', at('2026-03-02T10:00:00Z')),
        ]),
      ).toBe(60);
    });
  });

  it('reads the completion time of a stop', () => {
    expect(
      stopCompletedAt([statusEntry('COMPLETED', at('2026-03-02T09:00:00Z'))]),
    ).toEqual(at('2026-03-02T09:00:00Z'));
    expect(stopCompletedAt([])).toBeNull();
  });

  it('summarizes durations with one decimal, and an empty list as nulls', () => {
    expect(summarizeMinutes([10, 20, 25])).toEqual({
      count: 3,
      averageMinutes: 18.3,
      longestMinutes: 25,
    });
    expect(summarizeMinutes([])).toEqual({
      count: 0,
      averageMinutes: null,
      longestMinutes: null,
    });
  });
});
