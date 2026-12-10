import { Component } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { environment } from '../../environments/environment';
import { ItemHistory } from '../api/api.models';
import { SESSION_STORAGE_KEY } from '../auth/session';
import { ItemLink, ItemModal, ItemModalState } from './item-modal';

const ITEM = '01ITEM10000000000000000000';
const API = environment.apiBaseUrl;

function history(): ItemHistory {
  return {
    item: {
      id: ITEM,
      itemCode: 'T-0001-1126',
      barcode: 'B-0001-1126',
      description: 'Tea',
      itemUnit: 'BOX',
      weight: 2,
      weightUnit: 'KG',
      status: 'AT_DOCK',
      currentLocation: { id: 'DOCK', name: 'Hanoi Cross-dock 2' },
      currentLegId: null,
      shipmentId: 'ROOT',
      shipmentCode: 'S-0001-1126',
    },
    legs: [
      {
        id: 'LEG1',
        code: 'S-0002-1126',
        status: 'DELIVERED',
        routeId: 'ROUTE1',
        routeNumber: 'R-0001-1126',
        from: { id: 'STORE', name: 'Store A' },
        to: { id: 'DOCK', name: 'Hanoi Cross-dock 2' },
      },
    ],
    events: [
      {
        at: '2026-11-18T01:00:00.000Z',
        type: 'PICKED_UP',
        location: { id: 'STORE', name: 'Store A' },
        routeId: 'ROUTE1',
        routeNumber: 'R-0001-1126',
        legCode: 'S-0002-1126',
        performedBy: null,
        note: null,
      },
      {
        at: '2026-11-18T03:00:00.000Z',
        type: 'MISSING',
        location: { id: 'DOCK', name: 'Hanoi Cross-dock 2' },
        routeId: 'ROUTE1',
        routeNumber: 'R-0001-1126',
        legCode: 'S-0002-1126',
        performedBy: { id: 'U1', name: 'Ada' },
        note: 'Not in the truck',
      },
    ],
  };
}

/** A page with one item code, as the route, shipment and dock pages have. */
@Component({
  imports: [ItemLink],
  template: `<button [appItemLink]="id">T-0001-1126</button>`,
})
class Host {
  protected readonly id = ITEM;
}

describe('ItemModal', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    // jsdom has no <dialog> methods.
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    };
    localStorage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify({
        accessToken: 'token',
        expiresAt: Date.now() + 60_000,
        user: { id: 'U1', fullName: 'Ada', email: 'a@example.com', roles: ['SYS_ADMIN'] },
      }),
    );
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    localStorage.removeItem(SESSION_STORAGE_KEY);
    http.verify();
  });

  it('opens from an item code, shows one line per fact, and closes on ×, outside click', async () => {
    const page = TestBed.createComponent(Host);
    const modal = TestBed.createComponent(ItemModal);
    page.detectChanges();
    modal.detectChanges();
    const dialog = modal.nativeElement.querySelector('dialog') as HTMLDialogElement;
    expect(dialog.hasAttribute('open')).toBe(false);

    (page.nativeElement.querySelector('button') as HTMLButtonElement).click();
    modal.detectChanges();
    await modal.whenStable();
    const request = http.expectOne((req) => req.url === `${API}/dock-tasks/history`);
    expect(request.request.params.get('itemId')).toBe(ITEM);
    request.flush(history());
    modal.detectChanges();

    expect(dialog.hasAttribute('open')).toBe(true);
    const text = dialog.textContent ?? '';
    expect(text).toContain('T-0001-1126');
    expect(text).toContain('AT_DOCK');
    expect(text).toContain('S-0001-1126');
    expect(text).toContain('Store A → Hanoi Cross-dock 2');
    const lines = [...dialog.querySelectorAll('p.line')].map((line) => line.textContent ?? '');
    const timeline = lines.filter((line) => /Picked up|Missing/.test(line));
    expect(timeline).toHaveLength(2);
    expect(timeline[1]).toContain('Ada');
    expect(timeline[1]).toContain('Not in the truck');

    dialog.dispatchEvent(new MouseEvent('click'));
    modal.detectChanges();
    expect(TestBed.inject(ItemModalState).itemId()).toBeNull();
    expect(dialog.hasAttribute('open')).toBe(false);

    TestBed.inject(ItemModalState).open(ITEM);
    modal.detectChanges();
    http.expectOne((req) => req.url === `${API}/dock-tasks/history`).flush(history());
    modal.detectChanges();
    (dialog.querySelector('.item-modal-close') as HTMLButtonElement).click();
    modal.detectChanges();
    expect(dialog.hasAttribute('open')).toBe(false);
  });

  it('shows the error of the API', async () => {
    const modal = TestBed.createComponent(ItemModal);
    modal.detectChanges();
    TestBed.inject(ItemModalState).open(ITEM);
    modal.detectChanges();
    http
      .expectOne((req) => req.url === `${API}/dock-tasks/history`)
      .flush({ message: 'Item not found' }, { status: 404, statusText: 'Not Found' });
    modal.detectChanges();

    expect(modal.nativeElement.querySelector('.error')?.textContent).toContain('Item not found');
  });
});
