import { Model } from 'mongoose';
import { ListLocationsQueryDto } from './dto/list-locations-query.dto';
import { LocationStatus } from './enums/location-status.enum';
import { LocationType } from './enums/location-type.enum';
import { LocationsService } from './locations.service';
import { Location } from './schemas/location.schema';

function query(fields: Partial<ListLocationsQueryDto> = {}) {
  return Object.assign(new ListLocationsQueryDto(), fields);
}

describe('LocationsService list query', () => {
  // The filter builder does not use the model.
  const service = new LocationsService({} as Model<Location>);

  it('excludes soft-deleted Locations when no filter is given', () => {
    expect(service.buildListFilter(query())).toEqual({ deletedAt: null });
  });

  it('combines every given filter', () => {
    expect(
      service.buildListFilter(
        query({
          type: LocationType.STORE,
          status: LocationStatus.ACTIVE,
          name: 'store a',
          postalCode: '100  000',
        }),
      ),
    ).toEqual({
      deletedAt: null,
      type: 'STORE',
      status: 'ACTIVE',
      name: /store a/i,
      'address.postalCode': '100 000',
    });
  });
});
