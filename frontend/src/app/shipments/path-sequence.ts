import {
  Component,
  computed,
  ElementRef,
  HostListener,
  inject,
  input,
  signal,
} from '@angular/core';
import { DeliveryInfo, Location, Shipment, ShipmentStatus } from '../api/api.models';
import { logLines, whenLabel } from '../shared/status-log';

/** The colour of a leg's block for each status; the block shows only the leg code. */
export const LEG_STATUS_COLORS: Record<ShipmentStatus, string> = {
  CREATED: '#6b7a90',
  IN_TRANSIT: '#c27c0e',
  AT_DOCK: '#7a4fc2', // only a booking is AT_DOCK; a leg never is
  COMPLETED: '#1d8a4b',
  CANCELLED: '#8c8f96',
  EXCEPTION: '#c4332b',
};

/** Width of the history popover in pixels (narrower on a small screen). */
const POPOVER_WIDTH = 220;

/** Short names that initials would make unreadable. */
const SHORT_NAMES: Record<string, string> = { Hanoi: 'HN', 'Ho Chi Minh City': 'HCM' };

/** "Hai Phong" → "HP", "Bac Ninh" → "BN", "Hanoi" → "HN"; a single word keeps its first 3 letters. */
export function abbreviate(place: string | undefined): string {
  if (!place) return '?';
  const known = SHORT_NAMES[place];
  if (known) return known;
  const words = place.split(/\s+/).filter(Boolean);
  const short =
    words.length > 1 ? words.map((word) => word[0]).join('') : (words[0] ?? '?').slice(0, 3);
  return short.toUpperCase();
}

interface Stop {
  locationId: string;
  type: DeliveryInfo['type'];
  status: DeliveryInfo['status'];
  abbreviation: string;
  name: string;
}

interface Hop {
  /** The leg that carries this hop; `null` while the booking is not routed. */
  leg: Shipment | null;
}

/**
 * The path of a booking as one connected row: a box per point (abbreviated province, then the
 * location's name) joined by a line, and on the line a block with the code of the leg that carries
 * the hop, coloured by the leg's status. A click on a block opens the history of that leg. The row
 * scrolls sideways when it is wider than the screen.
 */
@Component({
  selector: 'app-path-sequence',
  template: `
    <div class="sequence" role="list" aria-label="Path of the booking" (scroll)="close()">
      @for (stop of stops(); track $index; let i = $index) {
        <div
          class="seq-stop"
          role="listitem"
          [attr.data-type]="stop.type"
          [attr.data-status]="stop.status"
          [title]="stop.name + ' · ' + stop.type + ' · ' + stop.status"
        >
          <span class="seq-code">{{ stop.abbreviation }}</span>
          <span class="seq-name">{{ stop.name }}</span>
        </div>
        @if (hops()[i]; as hop) {
          <span class="seq-link">
            @if (hop.leg; as leg) {
              <button
                type="button"
                class="seq-leg"
                [style.--leg]="color(leg.status)"
                [title]="leg.code + ' · ' + leg.status"
                (click)="toggle($event, leg)"
              >
                {{ leg.code }}
              </button>
            }
          </span>
        }
      }
    </div>

    @if (open(); as pop) {
      <div class="seq-pop" role="dialog" [style.top.px]="pop.top" [style.left.px]="pop.left">
        <p class="line head">
          <span class="key">{{ pop.leg.code }}</span>
          <span class="status" [attr.data-status]="pop.leg.status">{{ pop.leg.status }}</span>
        </p>
        @for (line of logLines(pop.leg.statusChangeLog); track $index) {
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
export class PathSequence {
  readonly shipment = input.required<Shipment>();
  readonly legs = input.required<Shipment[]>();
  readonly locations = input.required<Location[]>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  /** The leg whose history is open, and where to draw it (page coordinates); `null` when closed. */
  protected readonly open = signal<{ leg: Shipment; top: number; left: number } | null>(null);

  protected readonly logLines = logLines;
  protected readonly whenLabel = whenLabel;

  protected color(status: ShipmentStatus): string {
    return LEG_STATUS_COLORS[status];
  }

  /** A click on a block opens the history just below it; a second click on it closes it. */
  protected toggle(event: MouseEvent, leg: Shipment): void {
    if (this.open()?.leg.id === leg.id) {
      this.close();
      return;
    }
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const width = Math.min(POPOVER_WIDTH, window.innerWidth - 16);
    const left = Math.min(
      Math.max(box.left + box.width / 2 - width / 2, 8),
      window.innerWidth - width - 8,
    );
    this.open.set({ leg, top: box.bottom + 6, left });
  }

  protected close(): void {
    this.open.set(null);
  }

  /** A click anywhere outside the popover and the blocks closes it; so do Escape, a resize or a page scroll. */
  @HostListener('document:click', ['$event'])
  protected onDocumentClick(event: MouseEvent): void {
    const target = event.target as HTMLElement;
    if (!target.closest('.seq-pop, .seq-leg') || !this.host.nativeElement.contains(target)) {
      this.close();
    }
  }

  @HostListener('document:keydown.escape')
  @HostListener('window:resize')
  @HostListener('window:scroll')
  protected onDismiss(): void {
    this.close();
  }

  protected readonly stops = computed<Stop[]>(() => {
    const byId = new Map(this.locations().map((place) => [place.id, place]));
    return sorted(this.shipment()).map((point) => {
      const place = byId.get(point.locationId);
      return {
        locationId: point.locationId,
        type: point.type,
        status: point.status,
        abbreviation: abbreviate(place?.address?.province ?? place?.name),
        name: place?.name ?? 'Unknown location',
      };
    });
  });

  /** One entry per gap between two stops (so one fewer than the stops). */
  protected readonly hops = computed<Hop[]>(() => {
    const path = this.stops();
    const ends = this.legs().map((leg) => {
      const points = sorted(leg);
      return { leg, from: points[0]?.locationId, to: points[points.length - 1]?.locationId };
    });
    return path.slice(0, -1).map((stop, i) => ({
      leg:
        ends.find((e) => e.from === stop.locationId && e.to === path[i + 1].locationId)?.leg ??
        null,
    }));
  });
}

function sorted(shipment: Shipment): DeliveryInfo[] {
  return [...shipment.deliveryInfos].sort((a, b) => a.sequence - b.sequence);
}
