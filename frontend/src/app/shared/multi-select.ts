import {
  Component,
  computed,
  ElementRef,
  HostListener,
  inject,
  input,
  output,
  signal,
} from '@angular/core';

export interface SelectOption {
  value: string;
  label: string;
}

/**
 * A dropdown that picks several values. The chosen ones show as small chips; the open list can be
 * searched by text. Close it by clicking outside, pressing Escape, or opening it again.
 */
@Component({
  selector: 'app-multi-select',
  template: `
    <div class="ms-box" (click)="toggle()">
      @for (option of chosen(); track option.value) {
        <span class="ms-chip">
          {{ option.label }}
          <button
            type="button"
            class="ms-remove"
            [attr.aria-label]="'Remove ' + option.label"
            (click)="remove(option.value, $event)"
          >
            ×
          </button>
        </span>
      } @empty {
        <span class="ms-placeholder">{{ placeholder() }}</span>
      }
      <span class="ms-arrow" aria-hidden="true">▾</span>
    </div>
    @if (open()) {
      <div class="ms-panel">
        @if (searchable()) {
          <input
            class="ms-search"
            type="search"
            placeholder="Search…"
            autocomplete="off"
            [value]="query()"
            (input)="query.set($any($event.target).value)"
          />
        }
        <ul class="ms-list">
          @for (option of shown(); track option.value) {
            <li>
              <button
                type="button"
                class="ms-option"
                [class.picked]="selected().includes(option.value)"
                (click)="pick(option.value)"
              >
                <span class="ms-tick">{{ selected().includes(option.value) ? '✓' : '' }}</span>
                {{ option.label }}
              </button>
            </li>
          } @empty {
            <li class="ms-none">Nothing found.</li>
          }
        </ul>
      </div>
    }
  `,
})
export class MultiSelect {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly options = input.required<SelectOption[]>();
  readonly selected = input.required<string[]>();
  readonly placeholder = input('Choose…');
  readonly searchable = input(false);
  readonly selectedChange = output<string[]>();

  protected readonly open = signal(false);
  protected readonly query = signal('');

  protected readonly chosen = computed(() =>
    this.options().filter((option) => this.selected().includes(option.value)),
  );

  protected readonly shown = computed(() => {
    const text = this.query().trim().toLowerCase();
    return text === ''
      ? this.options()
      : this.options().filter((option) => option.label.toLowerCase().includes(text));
  });

  protected toggle(): void {
    this.open.update((value) => !value);
    this.query.set('');
  }

  protected pick(value: string): void {
    const now = this.selected();
    this.selectedChange.emit(
      now.includes(value) ? now.filter((item) => item !== value) : [...now, value],
    );
  }

  protected remove(value: string, event: Event): void {
    event.stopPropagation();
    this.selectedChange.emit(this.selected().filter((item) => item !== value));
  }

  @HostListener('document:click', ['$event'])
  protected closeOnOutsideClick(event: Event): void {
    if (!this.host.nativeElement.contains(event.target as Node)) {
      this.open.set(false);
    }
  }

  @HostListener('keydown.escape')
  protected closeOnEscape(): void {
    this.open.set(false);
  }
}
