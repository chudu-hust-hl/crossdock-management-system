import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { environment } from '../environments/environment';
import { App } from './app';
import { SESSION_STORAGE_KEY } from './auth/session';

describe('App', () => {
  beforeEach(async () => {
    localStorage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify({
        accessToken: 'token',
        expiresAt: Date.now() + 60_000,
        user: {
          id: 'U1',
          fullName: 'Admin',
          email: 'admin@example.com',
          roles: ['ADMIN'],
          locationIds: [],
        },
      }),
    );
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideRouter([{ path: '**', children: [] }]),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    }).compileComponents();
  });

  afterEach(() => localStorage.removeItem(SESSION_STORAGE_KEY));

  it('shows the navigation to the four features', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    TestBed.inject(HttpTestingController).expectOne(`${environment.apiBaseUrl}/auth/me`);
    const links = [...(fixture.nativeElement as HTMLElement).querySelectorAll('nav a')].map(
      (link) => [link.textContent?.trim(), link.getAttribute('href')],
    );

    expect(links).toEqual([
      ['Shipments', '/shipments'],
      ['Routes', '/routes'],
      ['Docks', '/docks'],
      ['Locations', '/locations'],
    ]);
  });

  it('folds the links into a menu that a button opens and a click outside or on a link closes', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    TestBed.inject(HttpTestingController).expectOne(`${environment.apiBaseUrl}/auth/me`);
    const root = fixture.nativeElement as HTMLElement;
    const menu = root.querySelector('.menu') as HTMLElement;
    const toggle = root.querySelector('button.menu-toggle') as HTMLButtonElement;
    const open = () => menu.classList.contains('open');

    expect(open()).toBe(false);
    toggle.click();
    fixture.detectChanges();
    expect(open()).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    (root.querySelector('nav a') as HTMLElement).click();
    fixture.detectChanges();
    expect(open()).toBe(false);

    toggle.click();
    fixture.detectChanges();
    document.body.click();
    fixture.detectChanges();
    expect(open()).toBe(false);

    toggle.click();
    fixture.detectChanges();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    fixture.detectChanges();
    expect(open()).toBe(false);
  });

  function linksOf(roles: string[]) {
    localStorage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify({
        accessToken: 'token',
        expiresAt: Date.now() + 60_000,
        user: { id: 'U1', fullName: 'X', email: 'x@example.com', roles, locationIds: [] },
      }),
    );
    const fixture = TestBed.createComponent(App);
    return fixture
      .whenStable()
      .then(() =>
        [...(fixture.nativeElement as HTMLElement).querySelectorAll('nav a')].map((link) =>
          link.textContent?.trim(),
        ),
      );
  }

  it('shows the Users link to a SYS_ADMIN', async () => {
    expect(await linksOf(['SYS_ADMIN'])).toContain('Users');
  });

  it('hides the Users link from a dock manager', async () => {
    expect(await linksOf(['DOCK_MANAGER'])).not.toContain('Users');
  });
});
