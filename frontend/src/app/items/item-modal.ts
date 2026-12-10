import {
  Component,
  Directive,
  effect,
  ElementRef,
  inject,
  Injectable,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { of, switchMap } from 'rxjs';
import { ItemEventType, ItemHistory } from '../api/api.models';
import { ApiService } from '../api/api.service';
import { load, LoadState } from '../api/load-state';
import { whenLabel } from '../shared/status-log';

/** Which item the modal shows: its ULID, or `null` when the modal is closed. */
@Injectable({ providedIn: 'root' })
export class ItemModalState {
  readonly itemId = signal<string | null>(null);

  open(itemId: string): void {
    this.itemId.set(itemId);
  }

  close(): void {
    this.itemId.set(null);
  }
}

/** Put on the code of an item anywhere in the app: a click opens the item modal. */
@Directive({
  selector: 'button[appItemLink]',
  host: { type: 'button', class: 'item-link', '(click)': 'open()' },
})
export class ItemLink {
  private readonly modal = inject(ItemModalState);
  readonly appItemLink = input.required<string>();

  protected open(): void {
    this.modal.open(this.appItemLink());
  }
}

/** What the timeline says for each kind of event, short enough for one line. */
const EVENT_LABELS: Record<ItemEventType, string> = {
  PICKED_UP: 'Picked up',
  SCANNED_IN: 'Scanned in',
  SCANNED_OUT: 'Scanned out',
  PHOTO: 'Photo',
  MISSING: 'Missing',
  FOUND: 'Found',
  DELIVERED: 'Delivered',
};

/**
 * The one item modal of the app, placed once in `App`. It shows the item, its legs and
 * its timeline, one line each. Closing: the × button, a click outside, or the Escape key.
 */
@Component({
  selector: 'app-item-modal',
  imports: [RouterLink],
  templateUrl: './item-modal.html',
})
export class ItemModal {
  protected readonly modal = inject(ItemModalState);
  private readonly api = inject(ApiService);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  protected readonly whenLabel = whenLabel;

  /** `GET /dock-tasks/history` for the open item; `null` while the modal is closed. */
  protected readonly state = toSignal(
    toObservable(this.modal.itemId).pipe(
      switchMap((id) => (id ? load(this.api.getItemHistory(id)) : of(null))),
    ),
    { initialValue: null as LoadState<ItemHistory> | null },
  );

  constructor() {
    effect(() => {
      const dialog = this.dialog().nativeElement;
      const open = this.modal.itemId() !== null;
      if (open && !dialog.open) {
        dialog.showModal();
      } else if (!open && dialog.open) {
        dialog.close();
      }
    });
  }

  protected eventLabel(type: ItemEventType): string {
    return EVENT_LABELS[type];
  }

  /** A click on the dark area around the modal lands on the `dialog` element itself. */
  protected onClick(event: MouseEvent): void {
    if (event.target === this.dialog().nativeElement) {
      this.modal.close();
    }
  }
}
