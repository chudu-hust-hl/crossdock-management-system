import { ForbiddenException } from '@nestjs/common';
import { UserRole } from './enums/user-role.enum';

export const NOT_ASSIGNED_MESSAGE = 'You are not assigned to this dock.';

/** What the scope check needs of a user: the roles and the docks of an ACTIVE user. */
export interface DockScoped {
  roles: UserRole[];
  locationIds: string[];
}

/** A SYS_ADMIN or ADMIN works at every dock. Every other user only at their own. */
export function isGlobal(user: Pick<DockScoped, 'roles'>): boolean {
  return (
    user.roles.includes(UserRole.SYS_ADMIN) ||
    user.roles.includes(UserRole.ADMIN)
  );
}

/** Whether the user may act at this dock. */
export function canUseDock(user: DockScoped, locationId: string): boolean {
  return isGlobal(user) || user.locationIds.includes(locationId);
}

/** Whether the user may act at one of these docks (e.g. the stops of a route). */
export function canUseAnyDock(
  user: DockScoped,
  locationIds: string[],
): boolean {
  return (
    isGlobal(user) || locationIds.some((id) => user.locationIds.includes(id))
  );
}

/** `403` unless the user may act at this dock. */
export function assertDock(user: DockScoped, locationId: string): void {
  if (!canUseDock(user, locationId)) {
    throw new ForbiddenException(NOT_ASSIGNED_MESSAGE);
  }
}

/** `403` unless the user may act at at least one of these docks. */
export function assertAnyDock(user: DockScoped, locationIds: string[]): void {
  if (!canUseAnyDock(user, locationIds)) {
    throw new ForbiddenException(NOT_ASSIGNED_MESSAGE);
  }
}
