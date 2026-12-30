import { Component, ElementRef, HostListener, inject, input, signal } from '@angular/core';
import { ClockCircleOutline } from '@ant-design/icons-angular/icons';
import { NzIconDirective, provideNzIconsPatch } from 'ng-zorro-antd/icon';
import { StatusChangeLog } from '../api/api.models';
import { logLines, whenLabel } from './status-log';

/** Width of the popover in pixels (narrower on a small screen). */
const POPOVER_WIDTH = 220;

/**
 * A clock button that shows the `statusChangeLog` of a document in a small popover just under it.
 * A click outside, Escape, a resize or a page scroll closes it.
 */
@Component({
  selector: 'app-status-history',
  imports: [NzIconDirective],
  providers: [provideNzIconsPatch([ClockCircleOutline])],
  template: `
    <button
      type="button"
      class="icon inline-icon"
      aria-label="Status history"
      title="Status history"
      (click)="toggle($event)"
    >
      <nz-icon nzType="clock-circle" />
    </button>
    @if (position(); as at) {
      <div class="seq-pop" role="dialog" [style.top.px]="at.top" [style.left.px]="at.left">
        @for (line of lines(); track $index) {
          <p class="line">
            {{ line.status }} <span class="sub">{{ whenLabel(line.when) }}</span>
          </p>
        } @empty {
          <p class="line muted">No history yet.</p>
        }
      </div>
    }
  `,
})
export class StatusHistory {
  readonly log = input.required<StatusChangeLog | null | undefined>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  /** Where to draw the popover (page coordinates); `null` while it is closed. */
  protected readonly position = signal<{ top: number; left: number } | null>(null);

  protected readonly whenLabel = whenLabel;

  protected lines() {
    return logLines(this.log());
  }

  protected toggle(event: MouseEvent): void {
    if (this.position()) {
      this.position.set(null);
      return;
    }
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const width = Math.min(POPOVER_WIDTH, window.innerWidth - 16);
    const left = Math.min(Math.max(box.left, 8), window.innerWidth - width - 8);
    this.position.set({ top: box.bottom + 6, left });
  }

  /** A click anywhere outside this component closes the popover. */
  @HostListener('document:click', ['$event'])
  protected onDocumentClick(event: MouseEvent): void {
    if (!this.host.nativeElement.contains(event.target as Node)) {
      this.position.set(null);
    }
  }

  @HostListener('document:keydown.escape')
  @HostListener('window:resize')
  @HostListener('window:scroll')
  protected close(): void {
    this.position.set(null);
  }
}
