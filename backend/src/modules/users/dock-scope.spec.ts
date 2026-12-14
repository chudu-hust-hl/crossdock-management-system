import { ForbiddenException } from '@nestjs/common';
import {
  assertAnyDock,
  assertDock,
  canUseAnyDock,
  isGlobal,
  NOT_ASSIGNED_MESSAGE,
} from './dock-scope';
import { UserRole } from './enums/user-role.enum';

const scoped = (...locationIds: string[]) => ({
  roles: [UserRole.DOCK_OPERATOR],
  locationIds,
});

describe('dock scope', () => {
  it('treats SYS_ADMIN and ADMIN as global and every other role as scoped', () => {
    expect(isGlobal({ roles: [UserRole.SYS_ADMIN] })).toBe(true);
    expect(isGlobal({ roles: [UserRole.ADMIN] })).toBe(true);
    expect(isGlobal({ roles: [UserRole.DOCK_MANAGER] })).toBe(false);
    expect(isGlobal({ roles: [UserRole.DOCK_OPERATOR, UserRole.ADMIN] })).toBe(
      true,
    );
  });

  it('lets a scoped user act only at their own docks', () => {
    expect(() => assertDock(scoped('A', 'B'), 'B')).not.toThrow();
    expect(() => assertDock(scoped('A'), 'B')).toThrow(
      new ForbiddenException(NOT_ASSIGNED_MESSAGE),
    );
    expect(() => assertDock(scoped(), 'A')).toThrow(ForbiddenException);
  });

  it('lets a global user act at any dock, even with no docks', () => {
    const admin = { roles: [UserRole.SYS_ADMIN], locationIds: [] };
    expect(() => assertDock(admin, 'A')).not.toThrow();
    expect(canUseAnyDock(admin, ['A', 'B'])).toBe(true);
  });

  it('needs one of several docks for a route', () => {
    expect(() => assertAnyDock(scoped('B'), ['A', 'B'])).not.toThrow();
    expect(() => assertAnyDock(scoped('C'), ['A', 'B'])).toThrow(
      ForbiddenException,
    );
  });
});
