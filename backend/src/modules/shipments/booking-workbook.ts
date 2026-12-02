import { BadRequestException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { ItemUnit } from '../items/enums/item-unit.enum';
import { WeightUnit } from '../items/enums/weight-unit.enum';

/** Sheet and columns of docs/business-workflows.md §4.5. */
export const BOOKINGS_SHEET = 'Bookings';
export const MAX_BOOKING_ROWS = 200;

export const BOOKING_HEADERS = [
  'pickupName',
  'pickupContactName',
  'pickupPhone',
  'pickupAddress',
  'pickupProvince',
  'pickupPostalCode',
  'pickupFrom',
  'pickupTo',
  'dropoffName',
  'dropoffContactName',
  'dropoffPhone',
  'dropoffAddress',
  'dropoffProvince',
  'dropoffPostalCode',
  'dropoffFrom',
  'dropoffTo',
  'description',
  'itemUnit',
  'weight',
  'weightUnit',
] as const;

type Header = (typeof BOOKING_HEADERS)[number];

const OPTIONAL = new Set<Header>(['pickupPhone', 'description']);
const APPOINTMENTS = new Set<Header>([
  'pickupFrom',
  'pickupTo',
  'dropoffFrom',
  'dropoffTo',
]);
/** Text in ISO 8601 with an offset (`Z` or `±HH:MM`). An Excel date cell is not this. */
const ISO_WITH_OFFSET =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

const ITEM_UNITS = new Set<string>(Object.values(ItemUnit));
const WEIGHT_UNITS = new Set<string>(Object.values(WeightUnit));

/** One data row, stored on the batch and passed to `ShipmentsService.bookRoot()` with the file's customer. */
export interface BookingRowBody {
  pickup: BookingEndpoint;
  dropoff: BookingEndpoint;
  items: [BookingItem];
}

export interface ParsedBookingRow {
  rowNumber: number;
  booking: BookingRowBody;
}

export interface ParsedWorkbook {
  customerName: string;
  rows: ParsedBookingRow[];
}

interface BookingEndpoint {
  location: {
    name: string;
    contactName: string;
    contactPhone?: string;
    address: {
      addressLine1: string;
      province: string;
      postalCode: string;
    };
  };
  appointment: { from: string; to: string };
}

interface BookingItem {
  description?: string;
  itemUnit: ItemUnit;
  weight: number;
  weightUnit: WeightUnit;
}

const XLSX =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** The empty Bookings workbook: headers filled, no data rows. */
export async function bookingTemplate(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(BOOKINGS_SHEET);
  sheet.getCell('A1').value = 'customerName';
  BOOKING_HEADERS.forEach((header, index) => {
    sheet.getCell(3, index + 1).value = header;
  });
  // Text, so Excel does not turn the four appointment columns into date cells.
  for (const column of [7, 8, 15, 16]) {
    sheet.getColumn(column).numFmt = '@';
  }
  const written = await workbook.xlsx.writeBuffer();
  return Buffer.from(written);
}

export const BOOKING_TEMPLATE_TYPE = XLSX;

/**
 * Reads the whole file. A wrong sheet, header, or cell throws `400` and names
 * that cell or row. Nothing is written by this function.
 */
export async function readBookingWorkbook(
  buffer: Buffer,
): Promise<ParsedWorkbook> {
  const workbook = new ExcelJS.Workbook();
  try {
    // exceljs declares a global Buffer that is an ArrayBuffer, not Node's Buffer.
    await workbook.xlsx.load(
      buffer as unknown as Parameters<ExcelJS.Xlsx['load']>[0],
    );
  } catch {
    throw new BadRequestException('The file is not an .xlsx workbook');
  }
  const sheet = workbook.getWorksheet(BOOKINGS_SHEET);
  if (!sheet) {
    throw new BadRequestException(
      `The workbook has no sheet named ${BOOKINGS_SHEET}`,
    );
  }

  const errors: string[] = [];
  const customerName = readCustomer(sheet, errors);
  readEmptyRow(sheet, errors);
  const headersOk = readHeaders(sheet, errors);
  const rows = headersOk ? readDataRows(sheet, errors) : [];
  if (errors.length > 0) {
    throw new BadRequestException(errors.join('; '));
  }
  return { customerName, rows };
}

function readCustomer(sheet: ExcelJS.Worksheet, errors: string[]): string {
  const label = unwrap(sheet.getCell('A1').value);
  if (label instanceof Date || textOf(label) !== 'customerName') {
    errors.push('A1 must be the text customerName');
  }
  const customer = unwrap(sheet.getCell('B1').value);
  if (customer instanceof Date || typeof customer === 'number') {
    errors.push('B1 must be text');
    return '';
  }
  const name = textOf(customer);
  if (!name) {
    errors.push('B1 is empty');
  }
  return name;
}

function readEmptyRow(sheet: ExcelJS.Worksheet, errors: string[]): void {
  for (let column = 1; column <= BOOKING_HEADERS.length; column += 1) {
    if (present(unwrap(sheet.getCell(2, column).value))) {
      errors.push(`${address(column, 2)} must be empty`);
      return;
    }
  }
}

function readHeaders(sheet: ExcelJS.Worksheet, errors: string[]): boolean {
  let ok = true;
  BOOKING_HEADERS.forEach((header, index) => {
    const column = index + 1;
    const value = unwrap(sheet.getCell(3, column).value);
    if (value instanceof Date || textOf(value) !== header) {
      errors.push(`${address(column, 3)} must be ${header}`);
      ok = false;
    }
  });
  // A file from before the barcode was removed still names that column.
  for (let column = 1; column <= 40; column += 1) {
    const value = unwrap(sheet.getCell(3, column).value);
    if (textOf(value) === 'barcode') {
      errors.push(`${address(column, 3)} must not be barcode`);
      ok = false;
    }
  }
  return ok;
}

function readDataRows(
  sheet: ExcelJS.Worksheet,
  errors: string[],
): ParsedBookingRow[] {
  const rows: ParsedBookingRow[] = [];
  const last = sheet.rowCount;
  for (let rowNumber = 4; rowNumber <= last; rowNumber += 1) {
    const values = BOOKING_HEADERS.map((_, index) =>
      unwrap(sheet.getCell(rowNumber, index + 1).value),
    );
    if (!values.some((value) => present(value))) {
      continue;
    }
    if (rows.length >= MAX_BOOKING_ROWS) {
      errors.push(
        `Row ${rowNumber} is past the limit of ${MAX_BOOKING_ROWS} data rows`,
      );
      break;
    }
    const booking = readRow(rowNumber, values, errors);
    if (booking) {
      rows.push({ rowNumber, booking });
    }
  }
  return rows;
}

function readRow(
  rowNumber: number,
  values: unknown[],
  errors: string[],
): BookingRowBody | null {
  const before = errors.length;
  const cells = new Map<Header, string>();
  BOOKING_HEADERS.forEach((header, index) => {
    if (header === 'weight') {
      return;
    }
    const value = values[index];
    const cell = address(index + 1, rowNumber);
    if (APPOINTMENTS.has(header)) {
      cells.set(header, readAppointment(cell, value, errors));
      return;
    }
    if (value instanceof Date || typeof value === 'number') {
      errors.push(`${cell} must be text`);
      cells.set(header, '');
      return;
    }
    const written = textOf(value);
    if (!written && !OPTIONAL.has(header)) {
      errors.push(`${cell} is empty`);
    }
    cells.set(header, written);
  });

  const pickupFrom = cells.get('pickupFrom') ?? '';
  const pickupTo = cells.get('pickupTo') ?? '';
  const dropoffFrom = cells.get('dropoffFrom') ?? '';
  const dropoffTo = cells.get('dropoffTo') ?? '';
  checkWindow(rowNumber, 'G', 'H', pickupFrom, pickupTo, errors);
  checkWindow(rowNumber, 'O', 'P', dropoffFrom, dropoffTo, errors);

  const itemUnit = cells.get('itemUnit') ?? '';
  if (itemUnit && !ITEM_UNITS.has(itemUnit)) {
    errors.push(
      `${address(columnOf('itemUnit'), rowNumber)} must be BOX, PALLET, KEG, or BAG`,
    );
  }
  const weightUnit = cells.get('weightUnit') ?? '';
  if (weightUnit && !WEIGHT_UNITS.has(weightUnit)) {
    errors.push(
      `${address(columnOf('weightUnit'), rowNumber)} must be KG or LB`,
    );
  }
  const weight = readWeight(
    rowNumber,
    values[BOOKING_HEADERS.indexOf('weight')],
    errors,
  );
  if (errors.length > before || weight === null || !itemUnit || !weightUnit) {
    return null;
  }

  const optional = (header: Header): string | undefined => {
    const written = cells.get(header) ?? '';
    return written || undefined;
  };
  return {
    pickup: endpoint(
      cells.get('pickupName') ?? '',
      cells.get('pickupContactName') ?? '',
      optional('pickupPhone'),
      cells.get('pickupAddress') ?? '',
      cells.get('pickupProvince') ?? '',
      cells.get('pickupPostalCode') ?? '',
      pickupFrom,
      pickupTo,
    ),
    dropoff: endpoint(
      cells.get('dropoffName') ?? '',
      cells.get('dropoffContactName') ?? '',
      optional('dropoffPhone'),
      cells.get('dropoffAddress') ?? '',
      cells.get('dropoffProvince') ?? '',
      cells.get('dropoffPostalCode') ?? '',
      dropoffFrom,
      dropoffTo,
    ),
    items: [
      {
        description: optional('description'),
        itemUnit: itemUnit as ItemUnit,
        weight,
        weightUnit: weightUnit as WeightUnit,
      },
    ],
  };
}

function endpoint(
  name: string,
  contactName: string,
  contactPhone: string | undefined,
  addressLine1: string,
  province: string,
  postalCode: string,
  from: string,
  to: string,
): BookingEndpoint {
  return {
    location: {
      name,
      contactName,
      ...(contactPhone ? { contactPhone } : {}),
      address: { addressLine1, province, postalCode },
    },
    appointment: { from, to },
  };
}

function readAppointment(
  cell: string,
  value: unknown,
  errors: string[],
): string {
  if (
    value instanceof Date ||
    typeof value === 'number' ||
    (value && typeof value === 'object')
  ) {
    errors.push(
      `${cell} is an Excel date; write it as text in ISO 8601 with an offset`,
    );
    return '';
  }
  const written = textOf(value);
  if (!written) {
    errors.push(`${cell} is empty`);
    return '';
  }
  if (!ISO_WITH_OFFSET.test(written) || Number.isNaN(Date.parse(written))) {
    errors.push(`${cell} must be an ISO 8601 date-time with an offset`);
    return '';
  }
  return written;
}

function readWeight(
  rowNumber: number,
  value: unknown,
  errors: string[],
): number | null {
  const cell = address(columnOf('weight'), rowNumber);
  const weight =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value.trim())
        : Number.NaN;
  if (!Number.isFinite(weight) || weight <= 0) {
    errors.push(`${cell} must be a positive number`);
    return null;
  }
  return weight;
}

function checkWindow(
  rowNumber: number,
  fromColumn: string,
  toColumn: string,
  from: string,
  to: string,
  errors: string[],
): void {
  if (!from || !to) {
    return;
  }
  if (Date.parse(to) < Date.parse(from)) {
    errors.push(
      `${toColumn}${rowNumber} is earlier than ${fromColumn}${rowNumber}`,
    );
  }
}

function columnOf(header: Header): number {
  return BOOKING_HEADERS.indexOf(header) + 1;
}

function address(column: number, row: number): string {
  return `${String.fromCharCode(64 + column)}${row}`;
}

/** A formula, a rich-text run, or a hyperlink becomes the value Excel shows. */
function unwrap(value: ExcelJS.CellValue): unknown {
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('');
    }
    if ('text' in value && typeof value.text === 'string') {
      return value.text;
    }
    if ('result' in value) {
      return unwrap(value.result);
    }
  }
  return value;
}

function textOf(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return '';
}

function present(value: unknown): boolean {
  if (value == null || value === '') {
    return false;
  }
  if (typeof value === 'string') {
    return value.trim() !== '';
  }
  return true;
}
