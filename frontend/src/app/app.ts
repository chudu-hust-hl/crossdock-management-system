import { Component, HostListener, inject, signal } from '@angular/core';
import { ApiService } from './api/api.service';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Session } from './auth/session';
import { ItemModal } from './items/item-modal';

/** The application shell: header with the navigation and the user, and the routed page below. */
@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, ItemModal],
  templateUrl: './app.html',
})
export class App {
  protected readonly session = inject(Session);
  private readonly api = inject(ApiService);

  /** The menu of a narrow screen; on a wide screen the links are always shown. */
  protected readonly menuOpen = signal(false);

  constructor() {
    // The stored user may be out of date (an admin changed the roles or docks): read it again.
    if (this.session.isLoggedIn()) {
      this.api.getMe().subscribe({ next: (user) => this.session.setUser(user), error: () => {} });
    }
  }

  /** A click outside the header, or Escape, closes the menu. */
  @HostListener('document:click', ['$event'])
  protected closeOnOutsideClick(event: Event): void {
    if (!(event.target as Element).closest('.app-header')) {
      this.menuOpen.set(false);
    }
  }

  @HostListener('document:keydown.escape')
  protected closeOnEscape(): void {
    this.menuOpen.set(false);
  }
}
