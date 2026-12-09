import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import {
  isStatusLog,
  logInitialStatus,
  setStatus,
  StatusLogged,
  statusLogKey,
} from './status-log.util';

describe('status log', () => {
  const when = new Date('2026-12-09T08:00:00.000Z');

  function doc(status = 'CREATED'): StatusLogged {
    return { status, statusChangeLog: [] };
  }

  it('writes the status in camelCase', () => {
    expect(statusLogKey('IN_TRANSIT')).toBe('inTransit');
    expect(statusLogKey('AT_DOCK')).toBe('atDock');
    expect(statusLogKey('PLANNED')).toBe('planned');
  });

  it('changes the status and logs it in one step', () => {
    const target = doc();
    expect(setStatus(target, 'AT_DOCK', when)).toBe(true);
    expect(target.status).toBe('AT_DOCK');
    expect(target.statusChangeLog).toEqual([{ atDock: { when } }]);
  });

  it('logs nothing when the status does not change', () => {
    const target = doc('AT_DOCK');
    expect(setStatus(target, 'AT_DOCK', when)).toBe(false);
    expect(target.statusChangeLog).toEqual([]);
  });

  it('keeps a status that comes back', () => {
    const target = doc();
    setStatus(target, 'IN_TRANSIT', when);
    setStatus(target, 'AT_DOCK', when);
    setStatus(target, 'IN_TRANSIT', when);
    expect(
      target.statusChangeLog.map((entry) => Object.keys(entry)[0]),
    ).toEqual(['inTransit', 'atDock', 'inTransit']);
  });

  it('logs the starting status once', () => {
    const target = doc('PLANNED');
    logInitialStatus(target, when);
    logInitialStatus(target, when);
    expect(target.statusChangeLog).toEqual([{ planned: { when } }]);
  });

  it('accepts only entries of one key holding a date', () => {
    expect(isStatusLog([{ atDock: { when } }])).toBe(true);
    expect(isStatusLog([{ atDock: { when: 'now' } }])).toBe(false);
    expect(isStatusLog([{ a: { when }, b: { when } }])).toBe(false);
    expect(isStatusLog('atDock')).toBe(false);
  });
});

/** The status of a Shipment, Route or stop moves only through `setStatus`. */
describe('no direct status assignment', () => {
  const root = join(__dirname, '..', '..');
  const assignment =
    /\b(leg|root|route|stop|shipment|child|source|existing)\.status\s*=(?!=)/;

  function sources(directory: string): string[] {
    return readdirSync(directory).flatMap((name) => {
      const path = join(directory, name);
      if (statSync(path).isDirectory()) {
        return sources(path);
      }
      return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
    });
  }

  it('finds none outside status-log.util.ts', () => {
    const offenders = sources(root).filter((path) =>
      assignment.test(readFileSync(path, 'utf8')),
    );
    expect(offenders).toEqual([]);
  });
});
