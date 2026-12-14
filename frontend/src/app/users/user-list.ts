import { Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { switchMap } from 'rxjs';
import { USER_STATUSES } from '../api/api.models';
import { ApiService } from '../api/api.service';
import { load, LOADING } from '../api/load-state';
import { filtersFromForm, queryFromUrl } from '../shared/list-query';
import { Pager } from '../shared/pager';

/** Query parameters of `GET /users` offered as filters. */
const FILTERS = ['email', 'status'] as const;

/** The users screen of a SYS_ADMIN: who may log in, with which roles and at which docks. */
@Component({
  selector: 'app-user-list',
  imports: [RouterLink, Pager],
  templateUrl: './user-list.html',
  host: { class: 'soft' },
})
export class UserList {
  private readonly api = inject(ApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  protected readonly statuses = USER_STATUSES;
  protected readonly params = toSignal(this.route.queryParamMap, { requireSync: true });
  protected readonly state = toSignal(
    this.route.queryParamMap.pipe(
      switchMap((params) => load(this.api.getUsers(queryFromUrl(params, FILTERS)))),
    ),
    { initialValue: LOADING },
  );

  protected search(event: SubmitEvent): void {
    event.preventDefault();
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: filtersFromForm(event.target as HTMLFormElement, FILTERS),
      queryParamsHandling: 'merge',
    });
  }

  protected clear(): void {
    void this.router.navigate([], { relativeTo: this.route });
  }
}
