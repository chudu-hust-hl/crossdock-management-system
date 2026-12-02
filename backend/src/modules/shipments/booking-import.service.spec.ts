import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import ExcelJS from 'exceljs';
import { Model } from 'mongoose';
import { RabbitMqService } from '../dock-tasks/rabbitmq.service';
import { BookingImportService } from './booking-import.service';
import { BOOKING_HEADERS } from './booking-workbook';
import { BookingBatch } from './schemas/booking-batch.schema';

const UPLOADER = '01M5HJ2FXJ9RYWMT6YT7YX9KH7';

function dataRow(
  phone = '0900000001',
  description: string | null = 'Rice',
): unknown[] {
  const values: Record<string, unknown> = {
    pickupName: 'Store A',
    pickupContactName: 'An',
    pickupPhone: phone,
    pickupAddress: '1 Hang Bai',
    pickupProvince: 'Ha Noi',
    pickupPostalCode: '10000',
    pickupFrom: '2026-10-27T08:00:00+07:00',
    pickupTo: '2026-10-27T12:00:00+07:00',
    dropoffName: 'Store B',
    dropoffContactName: 'Binh',
    dropoffPhone: '0900000002',
    dropoffAddress: '2 Le Loi',
    dropoffProvince: 'Hai Phong',
    dropoffPostalCode: '18000',
    dropoffFrom: '2026-10-28T08:00:00+07:00',
    dropoffTo: '2026-10-28T12:00:00+07:00',
    description,
    itemUnit: 'BOX',
    weight: 2.5,
    weightUnit: 'KG',
  };
  return BOOKING_HEADERS.map((header) => values[header]);
}

async function workbook(options: {
  customer?: string | null;
  headers?: string[];
  rows?: unknown[][];
  dateCell?: boolean;
}): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Bookings');
  sheet.getCell('A1').value = 'customerName';
  if (options.customer !== null) {
    sheet.getCell('B1').value = options.customer ?? 'Acme';
  }
  (options.headers ?? [...BOOKING_HEADERS]).forEach((header, index) => {
    sheet.getCell(3, index + 1).value = header;
  });
  for (const [index, values] of (options.rows ?? []).entries()) {
    values.forEach((value, column) => {
      sheet.getCell(4 + index, column + 1).value = value as ExcelJS.CellValue;
    });
  }
  if (options.dateCell) {
    sheet.getCell('G4').value = new Date('2026-10-27T01:00:00.000Z');
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}

describe('BookingImportService', () => {
  const batches = { create: jest.fn() };
  const rabbit = { assertConnected: jest.fn(), publish: jest.fn() };
  const service = new BookingImportService(
    batches as unknown as Model<BookingBatch>,
    rabbit as unknown as RabbitMqService,
  );

  beforeEach(() => jest.resetAllMocks());

  it('writes nothing when a header cell is wrong', async () => {
    const file = await workbook({
      headers: ['name', ...BOOKING_HEADERS.slice(1)],
      rows: [dataRow()],
    });

    await expect(service.import(file, UPLOADER)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.import(file, UPLOADER)).rejects.toThrow(/A3/);
    expect(batches.create).not.toHaveBeenCalled();
    expect(rabbit.publish).not.toHaveBeenCalled();
    expect(rabbit.assertConnected).not.toHaveBeenCalled();
  });

  it('writes nothing when the header still contains barcode', async () => {
    const file = await workbook({
      headers: [
        ...BOOKING_HEADERS.slice(0, BOOKING_HEADERS.indexOf('description')),
        'barcode',
        ...BOOKING_HEADERS.slice(BOOKING_HEADERS.indexOf('description')),
      ],
      rows: [dataRow()],
    });

    await expect(service.import(file, UPLOADER)).rejects.toThrow(/barcode/);
    expect(batches.create).not.toHaveBeenCalled();
    expect(rabbit.publish).not.toHaveBeenCalled();
  });

  it('writes nothing when an appointment cell is an Excel date', async () => {
    const file = await workbook({
      rows: [dataRow()],
      dateCell: true,
    });

    await expect(service.import(file, UPLOADER)).rejects.toThrow(/G4/);
    expect(batches.create).not.toHaveBeenCalled();
    expect(rabbit.publish).not.toHaveBeenCalled();
  });

  it('stores nothing when the broker is down', async () => {
    rabbit.assertConnected.mockImplementation(() => {
      throw new ServiceUnavailableException('RabbitMQ is not reachable');
    });
    const file = await workbook({
      rows: [dataRow(), dataRow('', null)],
    });

    await expect(service.import(file, UPLOADER)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(batches.create).not.toHaveBeenCalled();
    expect(rabbit.publish).not.toHaveBeenCalled();
  });

  it('stores one batch and publishes one message per row', async () => {
    rabbit.publish.mockResolvedValue(undefined);
    batches.create.mockImplementation((doc: { rows: unknown[] }) => ({
      ...doc,
      id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
    }));
    const file = await workbook({
      rows: [dataRow(), dataRow('', null)],
    });

    await expect(service.import(file, UPLOADER)).resolves.toBe(
      '01ARZ3NDEKTSV4RRFFQ69G5FAV',
    );

    expect(batches.create).toHaveBeenCalledTimes(1);
    const stored = batches.create.mock.calls[0][0] as {
      customerName: string;
      uploadedBy: string;
      status: string;
      rows: {
        rowNumber: number;
        status: string;
        booking: {
          customerName?: string;
          pickup: { location: { contactPhone?: string } };
          items: { barcode?: string; description?: string; itemUnit: string }[];
        };
      }[];
    };
    expect(stored.customerName).toBe('Acme');
    expect(stored.uploadedBy).toBe(UPLOADER);
    expect(stored.status).toBe('PENDING');
    expect(stored.rows.map((row) => row.rowNumber)).toEqual([4, 5]);
    expect(stored.rows.every((row) => row.status === 'PENDING')).toBe(true);
    expect(stored.rows[0].booking.customerName).toBeUndefined();
    expect(stored.rows[0].booking.items).toEqual([
      expect.objectContaining({
        description: 'Rice',
        itemUnit: 'BOX',
        weight: 2.5,
      }),
    ]);
    expect(stored.rows[0].booking.items[0]).not.toHaveProperty('barcode');
    expect(stored.rows[1].booking.pickup.location.contactPhone).toBeUndefined();
    expect(stored.rows[1].booking.items[0].description).toBeUndefined();

    expect(rabbit.publish).toHaveBeenCalledTimes(2);
    const messages = rabbit.publish.mock.calls.map((call) => ({
      exchange: call[0],
      routingKey: call[1],
      body: JSON.parse((call[2] as Buffer).toString()) as unknown,
    }));
    expect(messages).toEqual([
      {
        exchange: 'crossdock.events',
        routingKey: 'booking.requested',
        body: { batchId: '01ARZ3NDEKTSV4RRFFQ69G5FAV', rowNumber: 4 },
      },
      {
        exchange: 'crossdock.events',
        routingKey: 'booking.requested',
        body: { batchId: '01ARZ3NDEKTSV4RRFFQ69G5FAV', rowNumber: 5 },
      },
    ]);
  });
});
