import { UserRole } from '../api/api.models';
import { SESSION_STORAGE_KEY } from './session';

/** For specs: a logged-in user with these roles and docks, as the app would have stored it. */
export function signInAs(roles: UserRole[], locationIds: string[] = []): void {
  localStorage.setItem(
    SESSION_STORAGE_KEY,
    JSON.stringify({
      accessToken: 'token',
      expiresAt: Date.now() + 60_000,
      user: {
        id: 'U1',
        fullName: 'Ada',
        email: 'ada@example.com',
        roles,
        status: 'ACTIVE',
        locationIds,
      },
    }),
  );
}

export function signOut(): void {
  localStorage.removeItem(SESSION_STORAGE_KEY);
}
