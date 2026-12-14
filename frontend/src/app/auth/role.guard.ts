import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { UserRole } from '../api/api.models';
import { Session } from './session';

/** A page for some roles only; any other logged-in user goes to the shipments. */
export function roleGuard(...allowed: UserRole[]): CanActivateFn {
  return () => inject(Session).hasRole(...allowed) || inject(Router).createUrlTree(['/shipments']);
}

/** A dock page (`:locationId`) only for a user who works at that dock; others go to the dock list. */
export const dockGuard: CanActivateFn = (route) => {
  const locationId = route.paramMap.get('locationId') ?? '';
  return inject(Session).canAccessDock(locationId) || inject(Router).createUrlTree(['/docks']);
};
