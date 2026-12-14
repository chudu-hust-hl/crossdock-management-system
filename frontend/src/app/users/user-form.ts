import { Component, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { catchError, map, Observable, of, switchMap } from 'rxjs';
import {
  Location,
  UpdateUserRequest,
  User,
  USER_ROLES,
  USER_STATUSES,
  UserRole,
  UserStatus,
} from '../api/api.models';
import { ApiService, errorMessage } from '../api/api.service';
import { load, LOADING, LoadState } from '../api/load-state';
import { Session } from '../auth/session';
import { MultiSelect, SelectOption } from '../shared/multi-select';

/** What the form needs: the user being edited (none when creating) and the docks to choose from. */
interface UserFormData {
  user: User | null;
  docks: Location[];
}

/** A dock role needs at least one dock, unless the user is also an admin (the API checks too). */
const DOCK_ROLES: readonly UserRole[] = ['DOCK_MANAGER', 'DOCK_OPERATOR'];

/** Create a user (`/users/new`) or edit one (`/users/:id`): details, roles, status, docks, password. */
@Component({
  selector: 'app-user-form',
  imports: [RouterLink, MultiSelect],
  templateUrl: './user-form.html',
  host: { class: 'soft' },
})
export class UserForm {
  private readonly api = inject(ApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly session = inject(Session);

  protected readonly roleOptions: SelectOption[] = USER_ROLES.map((role) => ({
    value: role,
    label: role,
  }));
  /** What the user picked in the dropdowns; `null` until they touch one (then the saved value shows). */
  protected readonly roles = signal<UserRole[] | null>(null);
  protected readonly docks = signal<string[] | null>(null);
  protected readonly statuses = USER_STATUSES;
  protected readonly saving = signal(false);
  protected readonly saveError = signal<string | null>(null);
  protected readonly saved = signal(false);

  protected readonly state = toSignal(
    this.route.paramMap.pipe(
      switchMap((params) => {
        const id = params.get('id');
        const user$: Observable<User | null> = id ? this.api.getUser(id) : of(null);
        const docks$ = this.api
          .getLocations({ type: 'CROSS_DOCK', limit: 100 })
          .pipe(map((page) => page.items));
        return load(
          user$.pipe(
            switchMap((user) => docks$.pipe(map((docks): UserFormData => ({ user, docks })))),
          ),
        );
      }),
    ),
    { initialValue: LOADING as LoadState<UserFormData> },
  );

  protected setRoles(values: string[]): void {
    this.roles.set(values as UserRole[]);
  }

  protected pickedRoles(user: User | null): UserRole[] {
    return this.roles() ?? user?.roles ?? [];
  }

  protected pickedDocks(user: User | null): string[] {
    return this.docks() ?? user?.locationIds ?? [];
  }

  protected dockOptions(docks: Location[]): SelectOption[] {
    return docks.map((dock) => ({ value: dock.id, label: dock.name }));
  }

  /** Docks matter only to a dock manager or operator who is not also an admin. */
  protected needsDocks(user: User | null): boolean {
    const roles = this.pickedRoles(user);
    return (
      !roles.includes('SYS_ADMIN') &&
      !roles.includes('ADMIN') &&
      roles.some((role) => DOCK_ROLES.includes(role))
    );
  }

  protected isSelf(user: User | null): boolean {
    return user !== null && user.id === this.session.user()?.id;
  }

  protected submit(event: SubmitEvent, user: User | null): void {
    event.preventDefault();
    const data = new FormData(event.target as HTMLFormElement);
    const roles = this.pickedRoles(user);
    const locationIds = this.needsDocks(user) ? this.pickedDocks(user) : [];
    const password = String(data.get('password') ?? '');
    const fullName = String(data.get('fullName') ?? '').trim();
    const email = String(data.get('email') ?? '').trim();

    if (roles.length === 0) {
      this.saveError.set('Choose at least one role.');
      return;
    }
    if (this.needsDocks(user) && locationIds.length === 0) {
      this.saveError.set('A dock manager or operator needs at least one dock.');
      return;
    }

    this.saving.set(true);
    this.saveError.set(null);
    this.saved.set(false);
    const request$: Observable<User> = user
      ? this.api.updateUser(
          user.id,
          this.changes(data, roles, locationIds, password, fullName, email),
        )
      : this.api.createUser({ fullName, email, password, roles, locationIds });
    request$.pipe(catchError((error: unknown) => this.fail(error))).subscribe((saved) => {
      this.saving.set(false);
      if (!saved) {
        return;
      }
      if (user) {
        this.saved.set(true);
        if (this.isSelf(user)) {
          this.session.setUser(saved);
        }
      } else {
        void this.router.navigate(['/users', saved.id]);
      }
    });
  }

  private changes(
    data: FormData,
    roles: UserRole[],
    locationIds: string[],
    password: string,
    fullName: string,
    email: string,
  ): UpdateUserRequest {
    const body: UpdateUserRequest = { fullName, email, roles, locationIds };
    const status = data.get('status');
    if (status) {
      body.status = String(status) as UserStatus;
    }
    if (password !== '') {
      body.password = password;
    }
    return body;
  }

  private fail(error: unknown): Observable<null> {
    this.saving.set(false);
    this.saveError.set(errorMessage(error));
    return of(null);
  }
}
