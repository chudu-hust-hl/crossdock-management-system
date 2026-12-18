import { Component, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import {
  BookingEndpoint,
  BookShipmentRequest,
  ITEM_UNITS,
  ItemUnit,
  WEIGHT_UNITS,
  WeightUnit,
} from '../api/api.models';
import { ApiService, errorMessage } from '../api/api.service';

/** Book a shipment (`/shipments/book`): the customer, the two stores with their windows, the items. */
@Component({
  selector: 'app-booking-form',
  imports: [RouterLink],
  templateUrl: './booking-form.html',
  host: { class: 'soft' },
})
export class BookingForm {
  private readonly api = inject(ApiService);
  private readonly router = inject(Router);

  protected readonly ends = [
    { key: 'pickup', title: 'Pickup' },
    { key: 'dropoff', title: 'Dropoff' },
  ];
  protected readonly itemUnits = ITEM_UNITS;
  protected readonly weightUnits = WEIGHT_UNITS;
  /** The keys of the item rows on screen; at least one stays. */
  protected readonly rows = signal<number[]>([0]);
  private nextRow = 1;
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);

  protected addItem(): void {
    this.rows.update((rows) => [...rows, this.nextRow++]);
  }

  protected removeItem(row: number): void {
    this.rows.update((rows) => (rows.length > 1 ? rows.filter((id) => id !== row) : rows));
  }

  protected submit(event: SubmitEvent): void {
    event.preventDefault();
    const data = new FormData(event.target as HTMLFormElement);
    const text = (name: string) => String(data.get(name) ?? '').trim();
    const customerName = text('customerName');
    const pickup = this.endpoint(text, 'pickup');
    const dropoff = this.endpoint(text, 'dropoff');
    const items = this.rows().map((row) => ({
      description: text(`description-${row}`),
      itemUnit: text(`itemUnit-${row}`) as ItemUnit,
      weight: Number(text(`weight-${row}`)),
      weightUnit: text(`weightUnit-${row}`) as WeightUnit,
    }));

    const problem = this.validate(customerName, pickup, dropoff, items);
    if (problem) {
      this.error.set(problem);
      return;
    }
    const body: BookShipmentRequest = {
      customerName,
      pickup,
      dropoff,
      items: items.map(({ description, ...item }) => ({
        ...(description && { description }),
        ...item,
      })),
    };

    this.saving.set(true);
    this.error.set(null);
    this.api.bookShipment(body).subscribe({
      next: (booked) => void this.router.navigate(['/shipments', booked.id]),
      error: (error: unknown) => {
        this.saving.set(false);
        this.error.set(errorMessage(error));
      },
    });
  }

  /** One end of the booking from the fields `<prefix>-name`, `-contactName`, ... of the form. */
  private endpoint(text: (name: string) => string, prefix: string): BookingEndpoint {
    const province = text(`${prefix}-province`);
    return {
      location: {
        name: text(`${prefix}-name`),
        contactName: text(`${prefix}-contactName`),
        address: {
          addressLine1: text(`${prefix}-addressLine1`),
          ...(province && { province }),
          postalCode: text(`${prefix}-postalCode`),
        },
      },
      appointment: {
        from: this.toIso(text(`${prefix}-from`)),
        to: this.toIso(text(`${prefix}-to`)),
      },
    };
  }

  /** `datetime-local` gives local time without a zone; the API gets the instant. */
  private toIso(local: string): string {
    const date = new Date(local);
    return local && !Number.isNaN(date.getTime()) ? date.toISOString() : '';
  }

  /** The first thing wrong with the form, or `null`; the API checks everything again. */
  private validate(
    customerName: string,
    pickup: BookingEndpoint,
    dropoff: BookingEndpoint,
    items: { weight: number }[],
  ): string | null {
    if (!customerName) {
      return 'Enter the customer name.';
    }
    for (const [label, end] of [
      ['Pickup', pickup],
      ['Dropoff', dropoff],
    ] as const) {
      const { name, contactName, address } = end.location;
      if (!name || !contactName || !address.addressLine1 || !address.postalCode) {
        return `${label}: enter the store name, contact name, address and postal code.`;
      }
      if (!end.appointment.from || !end.appointment.to) {
        return `${label}: enter both ends of the appointment window.`;
      }
      if (end.appointment.to < end.appointment.from) {
        return `${label}: the window must end after it starts.`;
      }
    }
    const same = (field: (end: BookingEndpoint) => string) =>
      field(pickup).toLowerCase() === field(dropoff).toLowerCase();
    if (
      same((end) => end.location.name) &&
      same((end) => end.location.contactName) &&
      same((end) => end.location.address.postalCode)
    ) {
      return 'Pickup and dropoff are the same store.';
    }
    if (items.some((item) => !(item.weight > 0))) {
      return 'Every item needs a weight above zero.';
    }
    return null;
  }
}
