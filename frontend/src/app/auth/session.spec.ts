import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Session } from './session';
import { signInAs, signOut } from './test-session';

describe('Session', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideRouter([])] }));
  afterEach(signOut);

  it('knows the roles and docks of the stored user', () => {
    signInAs(['DOCK_OPERATOR'], ['D1']);
    const session = TestBed.inject(Session);

    expect(session.hasRole('DOCK_OPERATOR')).toBe(true);
    expect(session.hasRole('SYS_ADMIN', 'ADMIN')).toBe(false);
    expect(session.isGlobal()).toBe(false);
    expect(session.canAccessDock('D1')).toBe(true);
    expect(session.canAccessDock('D2')).toBe(false);
  });

  it('lets SYS_ADMIN and ADMIN into every dock', () => {
    signInAs(['ADMIN']);
    const session = TestBed.inject(Session);

    expect(session.isGlobal()).toBe(true);
    expect(session.canAccessDock('ANY')).toBe(true);
  });

  it('allows nothing without a session', () => {
    const session = TestBed.inject(Session);

    expect(session.roles()).toEqual([]);
    expect(session.hasRole('SYS_ADMIN')).toBe(false);
    expect(session.canAccessDock('D1')).toBe(false);
  });

  it('replaces the user but keeps the token', () => {
    signInAs(['DOCK_MANAGER'], ['D1']);
    const session = TestBed.inject(Session);

    session.setUser({ ...session.user()!, locationIds: ['D2'] });

    expect(session.canAccessDock('D2')).toBe(true);
    expect(session.canAccessDock('D1')).toBe(false);
    expect(session.token()).toBe('token');
  });
});
