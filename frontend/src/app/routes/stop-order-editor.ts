import {
  CdkDrag,
  CdkDragDrop,
  CdkDragHandle,
  CdkDropList,
  moveItemInArray,
} from '@angular/cdk/drag-drop';
import { Component, input, OnInit, output, signal } from '@angular/core';
import { CheckOutline, CloseOutline } from '@ant-design/icons-angular/icons';
import { NzIconDirective, provideNzIconsPatch } from 'ng-zorro-antd/icon';
import { RouteLocation, RouteStop, StopRef } from '../api/api.models';

/**
 * Changes the order of the stops of a route: each stop is dragged into place by its handle, then
 * Save sends the whole new order (`stopOrder`). Nothing is sent before Save, and an unchanged
 * order sends nothing.
 */
@Component({
  selector: 'app-stop-order-editor',
  imports: [CdkDropList, CdkDrag, CdkDragHandle, NzIconDirective],
  providers: [provideNzIconsPatch([CheckOutline, CloseOutline])],
  template: `
    <section class="card stop-order">
      <h2>
        Stop order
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
          (click)="closed.emit()"
        >
          <nz-icon nzType="close" />
        </button>
      </h2>
      <p class="muted">Drag a stop by its handle. Each pickup has to come before its drop-off.</p>
      <ul class="rows" cdkDropList (cdkDropListDropped)="drop($event)">
        @for (stop of order(); track stop.type + stop.locationId; let i = $index) {
          <li class="row" cdkDrag [cdkDragDisabled]="saving()">
            <div class="row-main">
              <span class="drag-handle" cdkDragHandle aria-label="Drag to move" title="Drag to move"
                >⠿</span
              >
              <span class="key">{{ i + 1 }} · {{ stop.type }}</span> {{ nameOf(stop) }}
            </div>
          </li>
        }
      </ul>
    </section>
  `,
})
export class StopOrderEditor implements OnInit {
  readonly stops = input.required<RouteStop[]>();
  readonly locations = input.required<RouteLocation[]>();
  readonly saving = input(false);
  /** The whole new order, when it differs from the current one. */
  readonly saved = output<StopRef[]>();
  /** The editor was cancelled or nothing changed: the page can hide it. */
  readonly closed = output<void>();

  protected readonly order = signal<RouteStop[]>([]);

  ngOnInit(): void {
    this.order.set([...this.stops()]);
  }

  protected nameOf(stop: RouteStop): string {
    return (
      this.locations().find((place) => place.id === stop.locationId)?.name ?? 'Unknown location'
    );
  }

  protected drop(event: CdkDragDrop<RouteStop[]>): void {
    this.order.update((list) => {
      const next = [...list];
      moveItemInArray(next, event.previousIndex, event.currentIndex);
      return next;
    });
  }

  protected save(): void {
    const same = this.order().every((stop, i) => stop === this.stops()[i]);
    if (same) {
      this.closed.emit();
      return;
    }
    this.saved.emit(this.order().map((stop) => ({ type: stop.type, locationId: stop.locationId })));
  }
}
