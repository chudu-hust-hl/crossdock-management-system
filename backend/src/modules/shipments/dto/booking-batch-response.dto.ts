import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BookingRowBody } from '../booking-workbook';
import { BookingBatch, BookingBatchRow } from '../schemas/booking-batch.schema';

export class BookingImportResponse {
  @ApiProperty({
    description: 'ULID of the stored booking batch.',
    example: '01M5HJ2FXJ9RYWMT6YT7YX9KH7',
  })
  id!: string;
}

export class BookingImportFormDto {
  @ApiProperty({
    type: 'string',
    format: 'binary',
    description: 'The Bookings workbook (.xlsx). The file is not stored.',
  })
  file!: unknown;
}

class BookingWindowResponse {
  @ApiProperty({ example: '2026-10-27T08:00:00+07:00' })
  from!: string;

  @ApiProperty({ example: '2026-10-27T12:00:00+07:00' })
  to!: string;
}

class BookingAddressResponse {
  @ApiProperty({ example: '1 Hang Bai' })
  addressLine1!: string;

  @ApiProperty({ example: 'Ha Noi' })
  province!: string;

  @ApiProperty({ example: '10000' })
  postalCode!: string;
}

class BookingLocationResponse {
  @ApiProperty({ example: 'Store A' })
  name!: string;

  @ApiProperty({ example: 'An' })
  contactName!: string;

  @ApiPropertyOptional({ example: '0900000001' })
  contactPhone?: string;

  @ApiProperty({ type: BookingAddressResponse })
  address!: BookingAddressResponse;
}

class BookingEndpointResponse {
  @ApiProperty({ type: BookingLocationResponse })
  location!: BookingLocationResponse;

  @ApiProperty({ type: BookingWindowResponse })
  appointment!: BookingWindowResponse;
}

class BookingItemResponse {
  @ApiProperty({ example: '8930000000017' })
  barcode!: string;

  @ApiPropertyOptional({ example: 'Rice' })
  description?: string;

  @ApiProperty({ example: 'BOX', enum: ['BOX', 'PALLET', 'KEG', 'BAG'] })
  itemUnit!: string;

  @ApiProperty({ example: 2.5 })
  weight!: number;

  @ApiProperty({ example: 'KG', enum: ['KG', 'LB'] })
  weightUnit!: string;
}

class StoredBookingResponse {
  @ApiProperty({ type: BookingEndpointResponse })
  pickup!: BookingEndpointResponse;

  @ApiProperty({ type: BookingEndpointResponse })
  dropoff!: BookingEndpointResponse;

  @ApiProperty({ type: [BookingItemResponse] })
  items!: BookingItemResponse[];
}

export class BookingBatchRowResponse {
  @ApiProperty({ example: 4, description: 'The Excel row.' })
  rowNumber!: number;

  @ApiProperty({ enum: ['PENDING', 'BOOKED', 'FAILED'] })
  status!: 'PENDING' | 'BOOKED' | 'FAILED';

  @ApiPropertyOptional({ description: 'Set when the row is BOOKED.' })
  shipmentId?: string;

  @ApiPropertyOptional({ example: 'S-0001-1126' })
  shipmentCode?: string;

  @ApiPropertyOptional({
    description: 'The booking error when the row is FAILED.',
  })
  error?: string;

  @ApiProperty({
    type: StoredBookingResponse,
    description: 'The one-item booking body, without customerName.',
  })
  booking!: StoredBookingResponse;
}

export class BookingBatchResponse {
  @ApiProperty({ example: '01M5HJ2FXJ9RYWMT6YT7YX9KH7' })
  id!: string;

  @ApiProperty({ example: 'Cong ty TNHH ABC', description: 'Cell B1.' })
  customerName!: string;

  @ApiProperty({ description: 'ULID of the user who uploaded the file.' })
  uploadedBy!: string;

  @ApiProperty({
    enum: ['PENDING', 'FINISHED'],
    description:
      'PENDING while any row is PENDING. FINISHED when every row is BOOKED or FAILED.',
  })
  status!: 'PENDING' | 'FINISHED';

  @ApiProperty({ type: [BookingBatchRowResponse] })
  rows!: BookingBatchRowResponse[];
}

export function toBookingBatchResponse(
  batch: BookingBatch,
): BookingBatchResponse {
  return {
    id: batch.id,
    customerName: batch.customerName,
    uploadedBy: batch.uploadedBy,
    status: batch.status,
    rows: batch.rows.map((row) => toRow(row)),
  };
}

function toRow(row: BookingBatchRow): BookingBatchRowResponse {
  const booking: BookingRowBody = row.booking;
  return {
    rowNumber: row.rowNumber,
    status: row.status,
    shipmentId: row.shipmentId,
    shipmentCode: row.shipmentCode,
    error: row.error,
    booking: {
      pickup: booking.pickup,
      dropoff: booking.dropoff,
      items: booking.items.map((item) => ({
        barcode: item.barcode,
        description: item.description,
        itemUnit: item.itemUnit,
        weight: item.weight,
        weightUnit: item.weightUnit,
      })),
    },
  };
}
