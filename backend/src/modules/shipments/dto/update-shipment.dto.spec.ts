import { validateBody } from '../../../../test/utils/validate-body';
import { generateUlid } from '../../../common/utils/ulid.util';
import { UpdateShipmentDto } from './update-shipment.dto';

describe('UpdateShipmentDto', () => {
  const pickup = {
    from: '2026-10-27T08:00:00+07:00',
    to: '2026-10-27T10:00:00+07:00',
  };
  const dropoff = {
    from: '2026-10-29T13:00:00+07:00',
    to: '2026-10-29T17:00:00+07:00',
  };

  it('accepts each part alone', async () => {
    for (const body of [
      { customerName: 'Cong ty ABC' },
      { pickup, dropoff },
      { items: [{ itemId: generateUlid(), description: 'Books' }] },
    ]) {
      expect((await validateBody(UpdateShipmentDto, body)).errors).toEqual([]);
    }
  });

  it('converts both windows to dates', async () => {
    const { value, errors } = await validateBody(UpdateShipmentDto, {
      pickup,
      dropoff,
    });

    expect(errors).toEqual([]);
    expect(value!.pickup!.from).toEqual(new Date('2026-10-27T01:00:00Z'));
    expect(value!.dropoff!.to).toBeInstanceOf(Date);
  });

  it('checks the date-times of a window that was sent', async () => {
    const { errors } = await validateBody(UpdateShipmentDto, {
      pickup: { from: 'soon', to: pickup.to },
    });

    expect(errors).toContain('pickup.from must be a Date instance');
  });

  it('trims the name and rejects a blank one', async () => {
    const { value } = await validateBody(UpdateShipmentDto, {
      customerName: ' Cong ty ABC ',
    });
    expect(value!.customerName).toBe('Cong ty ABC');

    expect(
      (await validateBody(UpdateShipmentDto, { customerName: ' ' })).errors,
    ).toEqual(['customerName should not be empty']);
  });

  it('validates every item change, including its itemId', async () => {
    const { errors } = await validateBody(UpdateShipmentDto, {
      items: [
        { itemId: 'nope', description: 'Books' },
        { itemId: generateUlid(), barcode: 'NEW' },
        { itemId: generateUlid(), weight: 5 },
      ],
    });

    expect(errors).toEqual(
      expect.arrayContaining([
        'items.0.itemId must be a ULID',
        'items.1.property barcode should not exist',
        'items.2.weightUnit must be one of the following values: KG, LB',
      ]),
    );
  });

  it('rejects an empty items list and other fields', async () => {
    expect(
      (await validateBody(UpdateShipmentDto, { items: [] })).errors,
    ).toEqual(['items should not be empty']);
    expect(
      (await validateBody(UpdateShipmentDto, { customerName: 'ABC', cost: 1 }))
        .errors,
    ).toEqual(['property cost should not exist']);
  });
});
