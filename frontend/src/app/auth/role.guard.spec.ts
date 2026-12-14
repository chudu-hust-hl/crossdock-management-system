import { TestBed } from '@angular/core/testing';
import {
  ActivatedRouteSnapshot,
  provideRouter,
  Router,
  RouterStateSnapshot,
  UrlTree,
} from '@angular/router';
import { dockGuard, roleGuard } from './role.guard';
import { signInAs, signOut } from './test-session';

describe('guards', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideRouter([])] }));
  afterEach(signOut);

  const state = {} as RouterStateSnapshot;
  const run = (guard: ReturnType<typeof roleGuard>, route = {} as ActivatedRouteSnapshot) =>
    TestBed.runInInjectionContext(() => guard(route, state));
  const url = (result: unknown) => TestBed.inject(Router).serializeUrl(result as UrlTree);

  it('lets a user with one of the roles in', () => {
    signInAs(['SYS_ADMIN']);
    expect(run(roleGuard('SYS_ADMIN'))).toBe(true);
  });

  it('sends any other user to the shipments', () => {
    signInAs(['DOCK_MANAGER'], ['D1']);
    expect(url(run(roleGuard('SYS_ADMIN')))).toBe('/shipments');
  });

  describe('dockGuard', () => {
    const at = (id: string) =>
      ({ paramMap: { get: () => id } }) as unknown as ActivatedRouteSnapshot;

    it('lets an assigned dock user in', () => {
      signInAs(['DOCK_OPERATOR'], ['D1']);
      expect(run(dockGuard, at('D1'))).toBe(true);
    });

    it('lets an admin into every dock', () => {
      signInAs(['ADMIN']);
      expect(run(dockGuard, at('D9'))).toBe(true);
    });

    it('sends a dock user to the dock list for another dock', () => {
      signInAs(['DOCK_OPERATOR'], ['D1']);
      expect(url(run(dockGuard, at('D2')))).toBe('/docks');
    });
  });
});
