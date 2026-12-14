import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { environment } from '../../environments/environment';
import { UserForm } from './user-form';
import { UserList } from './user-list';

const API = environment.apiBaseUrl;
const DOCKS = {
  items: [
    { id: 'D1', name: 'Hanoi Dock', type: 'CROSS_DOCK' },
    { id: 'D2', name: 'Hai Phong Dock', type: 'CROSS_DOCK' },
  ],
  page: 1,
  limit: 100,
  total: 2,
};

/** Opens the dropdown with this label, picks the option with this text. */
function choose(
  harness: RouterTestingHarness,
  element: HTMLElement,
  field: string,
  option: string,
) {
  const select = [...element.querySelectorAll('.field')].find((f) =>
    f.textContent?.trim().startsWith(field),
  ) as HTMLElement;
  (select.querySelector('.ms-box') as HTMLElement).click();
  harness.detectChanges();
  const button = [...select.querySelectorAll('.ms-option')].find((b) =>
    b.textContent?.includes(option),
  ) as HTMLElement;
  button.click();
  harness.detectChanges();
}

function user(extra: object = {}) {
  return {
    id: 'U2',
    fullName: 'Binh Tran',
    email: 'binh@example.com',
    roles: ['DOCK_OPERATOR'],
    status: 'ACTIVE',
    locationIds: ['D1'],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...extra,
  };
}

describe('users screens', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'users', component: UserList },
          { path: 'users/new', component: UserForm },
          { path: 'users/:id', component: UserForm },
        ]),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('lists users with their roles and the number of docks, filtered by the URL', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/users?status=LOCKED&email=binh');

    const request = http.expectOne((req) => req.url === `${API}/users`);
    expect(request.request.params.get('status')).toBe('LOCKED');
    expect(request.request.params.get('email')).toBe('binh');
    request.flush({ items: [user()], page: 1, limit: 20, total: 1 });
    await harness.fixture.whenStable();
    harness.detectChanges();

    const row = harness.routeNativeElement?.querySelector('tbody tr');
    expect(row?.textContent).toContain('Binh Tran');
    expect(row?.textContent).toContain('DOCK_OPERATOR');
    expect(row?.querySelector('a.key')?.getAttribute('href')).toBe('/users/U2');
  });

  it('creates a user with roles and docks, then opens it', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/users/new');
    http.expectOne((req) => req.url === `${API}/locations`).flush(DOCKS);
    await harness.fixture.whenStable();
    harness.detectChanges();

    const element = harness.routeNativeElement as HTMLElement;
    const set = (name: string, value: string) =>
      ((element.querySelector(`input[name="${name}"]`) as HTMLInputElement).value = value);
    set('fullName', 'Binh Tran');
    set('email', 'binh@example.com');
    set('password', 'password-1');
    choose(harness, element, 'Roles', 'DOCK_OPERATOR');
    choose(harness, element, 'Docks', 'Hai Phong');
    element.querySelector('form')?.dispatchEvent(new SubmitEvent('submit', { cancelable: true }));

    const post = http.expectOne(`${API}/users`);
    expect(post.request.method).toBe('POST');
    expect(post.request.body).toEqual({
      fullName: 'Binh Tran',
      email: 'binh@example.com',
      password: 'password-1',
      roles: ['DOCK_OPERATOR'],
      locationIds: ['D2'],
    });
    post.flush(user({ locationIds: ['D2'] }), { status: 201, statusText: 'Created' });
    await harness.fixture.whenStable();
    http.expectOne(`${API}/users/U2`).flush(user({ locationIds: ['D2'] }));
    http.expectOne((req) => req.url === `${API}/locations`).flush(DOCKS);
  });

  it('searches the docks by text', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/users/new');
    http.expectOne((req) => req.url === `${API}/locations`).flush(DOCKS);
    await harness.fixture.whenStable();
    harness.detectChanges();

    const element = harness.routeNativeElement as HTMLElement;
    choose(harness, element, 'Roles', 'DOCK_OPERATOR');
    const docks = [...element.querySelectorAll('.field')].find((f) =>
      f.textContent?.trim().startsWith('Docks'),
    ) as HTMLElement;
    (docks.querySelector('.ms-box') as HTMLElement).click();
    harness.detectChanges();
    const search = docks.querySelector('.ms-search') as HTMLInputElement;
    search.value = 'phong';
    search.dispatchEvent(new Event('input'));
    harness.detectChanges();

    const names = [...docks.querySelectorAll('.ms-option')].map((o) => o.textContent?.trim());
    expect(names).toEqual(['Hai Phong Dock']);
  });

  it('asks for a dock before it sends a dock operator without one', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/users/new');
    http.expectOne((req) => req.url === `${API}/locations`).flush(DOCKS);
    await harness.fixture.whenStable();
    harness.detectChanges();

    const element = harness.routeNativeElement as HTMLElement;
    choose(harness, element, 'Roles', 'DOCK_OPERATOR');
    element.querySelector('form')?.dispatchEvent(new SubmitEvent('submit', { cancelable: true }));
    harness.detectChanges();

    http.expectNone(`${API}/users`);
    expect(element.querySelector('.error')?.textContent).toContain('at least one dock');
  });

  it('edits a user: only the password is sent when it is typed, and the API error is shown', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/users/U2');
    http.expectOne(`${API}/users/U2`).flush(user());
    http.expectOne((req) => req.url === `${API}/locations`).flush(DOCKS);
    await harness.fixture.whenStable();
    harness.detectChanges();

    const element = harness.routeNativeElement as HTMLElement;
    expect((element.querySelector('input[name="fullName"]') as HTMLInputElement).value).toBe(
      'Binh Tran',
    );
    expect(element.querySelector('.field:nth-of-type(2) .ms-chip')?.textContent).toContain(
      'Hanoi Dock',
    );
    (element.querySelector('select[name="status"]') as HTMLSelectElement).value = 'LOCKED';
    element.querySelector('form')?.dispatchEvent(new SubmitEvent('submit', { cancelable: true }));

    const put = http.expectOne(`${API}/users/U2`);
    expect(put.request.method).toBe('PUT');
    expect(put.request.body).toEqual({
      fullName: 'Binh Tran',
      email: 'binh@example.com',
      roles: ['DOCK_OPERATOR'],
      locationIds: ['D1'],
      status: 'LOCKED',
    });
    put.flush({ message: 'You cannot lock yourself' }, { status: 409, statusText: 'Conflict' });
    await harness.fixture.whenStable();
    harness.detectChanges();

    expect(element.querySelector('.error')?.textContent).toContain('You cannot lock yourself');
  });
});
