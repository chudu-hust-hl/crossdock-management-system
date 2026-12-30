import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { environment } from '../../environments/environment';
import { Shipment } from '../api/api.models';
import { PathEditor } from './path-editor';

const point = (sequence: number, locationId: string, type: 'PICKUP' | 'TRANSIT' | 'DROPOFF') => ({
  sequence,
  locationId,
  type,
  appointment: { from: '', to: '' },
  actualWindow: { from: '', to: '' },
  status: 'PENDING' as const,
});

/** A booking STORE_A, DOCK_A, DOCK_B, STORE_B, where `lockedPoints` of the points have started. */
function setup(lockedPoints: number) {
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting()],
  });
  const fixture = TestBed.createComponent(PathEditor);
  fixture.componentRef.setInput('shipment', {
    id: 'ROOT',
    deliveryInfos: [
      point(1, 'STORE_A', 'PICKUP'),
      point(2, 'DOCK_A', 'TRANSIT'),
      point(3, 'DOCK_B', 'TRANSIT'),
      point(4, 'STORE_B', 'DROPOFF'),
    ],
  } as unknown as Shipment);
  fixture.componentRef.setInput('lockedPoints', lockedPoints);
  fixture.componentRef.setInput('locations', []);
  fixture.detectChanges();
  TestBed.inject(HttpTestingController)
    .expectOne((req) => req.url === `${environment.apiBaseUrl}/locations`)
    .flush({ items: [], total: 0, page: 1, limit: 100 });
  return fixture.componentInstance as unknown as {
    docks: () => string[];
    drop: (event: { previousIndex: number; currentIndex: number }) => void;
    canDropAt: (index: number) => boolean;
  };
}

describe('PathEditor', () => {
  it('moves a dock to the place where it is dropped', () => {
    const editor = setup(1);
    expect(editor.docks()).toEqual(['DOCK_A', 'DOCK_B']);
    editor.drop({ previousIndex: 1, currentIndex: 0 });
    expect(editor.docks()).toEqual(['DOCK_B', 'DOCK_A']);
  });

  it('does not allow a drop before a dock that a started leg already reaches', () => {
    // The first dock (DOCK_A) is the end of a started leg: two points have started.
    const editor = setup(2);
    expect(editor.canDropAt(0)).toBe(false);
    expect(editor.canDropAt(1)).toBe(true);
  });
});
