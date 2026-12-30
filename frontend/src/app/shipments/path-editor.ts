import {
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  OnInit,
  output,
  signal,
} from '@angular/core';
import {
  CdkDrag,
  CdkDragDrop,
  CdkDragHandle,
  CdkDropList,
  moveItemInArray,
} from '@angular/cdk/drag-drop';
import { CheckOutline, CloseOutline } from '@ant-design/icons-angular/icons';
import { NzIconDirective, provideNzIconsPatch } from 'ng-zorro-antd/icon';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize } from 'rxjs';
import { Location, Shipment } from '../api/api.models';
import { ApiService, errorMessage } from '../api/api.service';

/**
 * Edits the cross-docks of a booking (`PUT /shipments/:id/path`), shown under the path when its
 * edit button is pressed. The two stores stay the ends. The docks that a started leg already
 * reaches are shown but cannot move; a new dock is added before the drop-off, and the docks that
 * can still change are dragged into place by their handle, or removed. Nothing is sent until Save.
 */
@Component({
  selector: 'app-path-editor',
  imports: [CdkDropList, CdkDrag, CdkDragHandle, NzIconDirective],
  providers: [provideNzIconsPatch([CheckOutline, CloseOutline])],
  template: `
    <section class="path-editor">
      <ul class="rows">
        <li class="row">
          <div class="row-main"><span class="key">1 · PICKUP</span> {{ nameOf(firstId()) }}</div>
        </li>
      </ul>
      <ul
        class="rows"
        cdkDropList
        [cdkDropListSortPredicate]="canDropAt"
        (cdkDropListDropped)="drop($event)"
      >
        @for (dockId of docks(); track dockId; let i = $index) {
          <li class="row" cdkDrag [cdkDragDisabled]="isFixed(i)">
            <div class="row-main">
              @if (!isFixed(i)) {
                <span
                  class="drag-handle"
                  cdkDragHandle
                  aria-label="Drag to move"
                  title="Drag to move"
                  >⠿</span
                >
              }
              <span class="key">{{ i + 2 }} · TRANSIT</span> {{ nameOf(dockId) }}
              @if (isFixed(i)) {
                <span class="sub">Started, cannot change</span>
              }
            </div>
            @if (!isFixed(i)) {
              <button type="button" class="icon" aria-label="Remove" (click)="remove(i)">✕</button>
            }
          </li>
        }
      </ul>
      <ul class="rows">
        <li class="row">
          <div class="row-main">
            <span class="key">{{ docks().length + 2 }} · DROPOFF</span>
            {{ nameOf(lastId()) }}
          </div>
        </li>
      </ul>
      @if (error(); as message) {
        <p class="error">{{ message }}</p>
      }
      <div class="editor">
        <select
          aria-label="Add a cross-dock"
          [disabled]="saving()"
          (change)="add($any($event.target).value); $any($event.target).value = ''"
        >
          <option value="">Add a cross-dock…</option>
          @for (option of addable(); track option.id) {
            <option [value]="option.id">{{ option.name }} · {{ option.address.province }}</option>
          }
        </select>
        <div class="actions wide">
          <button
            type="button"
            class="icon inline-icon"
            aria-label="Save"
            title="Save"
            [disabled]="saving()"
            (click)="save()"
          >
            <nz-icon nzType="check" />
          </button>
          <button
            type="button"
            class="icon inline-icon"
            aria-label="Cancel"
            title="Cancel"
            [disabled]="saving()"
            (click)="cancel()"
          >
            <nz-icon nzType="close" />
          </button>
        </div>
      </div>
    </section>
  `,
})
export class PathEditor implements OnInit {
  private readonly api = inject(ApiService);
  private readonly destroyRef = inject(DestroyRef);

  readonly shipment = input.required<Shipment>();
  /** `lockedPoints` of the booking view: the points at the start that cannot change. */
  readonly lockedPoints = input.required<number>();
  /** The Locations the booking already references, for the names. */
  readonly locations = input.required<Location[]>();
  /** The path was saved. */
  readonly saved = output<void>();
  /** The editor was cancelled or saved: the page can hide it. */
  readonly closed = output<void>();

  protected readonly docks = signal<string[]>([]);
  protected readonly choices = signal<Location[]>([]);
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);

  private readonly points = computed(() =>
    [...this.shipment().deliveryInfos].sort((left, right) => left.sequence - right.sequence),
  );
  protected readonly firstId = computed(() => this.points()[0]?.locationId);
  protected readonly lastId = computed(() => this.points().at(-1)?.locationId);

  /** Active cross-docks not on the path yet. */
  protected readonly addable = computed(() =>
    this.choices().filter((dock) => dock.status === 'ACTIVE' && !this.docks().includes(dock.id)),
  );

  ngOnInit(): void {
    this.docks.set(
      this.points()
        .filter((point) => point.type === 'TRANSIT')
        .map((point) => point.locationId),
    );
    this.error.set(null);
    this.api
      .getLocations({ type: 'CROSS_DOCK', limit: 100 })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (page) => this.choices.set(page.items),
        error: (error: unknown) => this.error.set(errorMessage(error)),
      });
  }

  protected cancel(): void {
    this.closed.emit();
  }

  protected nameOf(id: string | undefined): string {
    const known = [...this.locations(), ...this.choices()].find((place) => place.id === id);
    return known?.name ?? id ?? '–';
  }

  /** The dock at this index of the list is the end of a started leg. */
  protected isFixed(index: number): boolean {
    return index + 1 < this.lockedPoints();
  }

  /** A dock may be dropped anywhere except before one that a started leg already reaches. */
  protected readonly canDropAt = (index: number): boolean => !this.isFixed(index);

  protected drop(event: CdkDragDrop<string[]>): void {
    this.docks.update((list) => {
      const next = [...list];
      moveItemInArray(next, event.previousIndex, event.currentIndex);
      return next;
    });
  }

  /** The new dock goes before the drop-off; the user drags it into place. */
  protected add(id: string): void {
    if (id !== '') {
      this.docks.update((list) => [...list, id]);
    }
  }

  protected remove(index: number): void {
    this.docks.update((list) => list.filter((_, position) => position !== index));
  }

  protected save(): void {
    this.saving.set(true);
    this.error.set(null);
    this.api
      .updateShipmentPath(this.shipment().id, this.docks())
      .pipe(
        finalize(() => this.saving.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.saved.emit();
          this.closed.emit();
        },
        error: (failure: unknown) => this.error.set(errorMessage(failure)),
      });
  }
}
