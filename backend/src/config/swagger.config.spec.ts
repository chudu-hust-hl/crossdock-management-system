import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { OpenAPIObject, SchemaObject } from '@nestjs/swagger';
import { HealthController } from '../health/health.controller';
import { AuthController } from '../modules/auth/auth.controller';
import { AuthService } from '../modules/auth/auth.service';
import { DockTasksController } from '../modules/dock-tasks/dock-tasks.controller';
import { DockTasksService } from '../modules/dock-tasks/dock-tasks.service';
import { ItemHistoryService } from '../modules/dock-tasks/item-history.service';
import { LocationsController } from '../modules/locations/locations.controller';
import { LocationsService } from '../modules/locations/locations.service';
import { RoutesController } from '../modules/routes/routes.controller';
import { RoutesService } from '../modules/routes/routes.service';
import { BookingImportService } from '../modules/shipments/booking-import.service';
import { ShipmentEditsService } from '../modules/shipments/shipment-edits.service';
import { ShipmentPathService } from '../modules/shipments/shipment-path.service';
import { ShipmentsController } from '../modules/shipments/shipments.controller';
import { ShipmentsService } from '../modules/shipments/shipments.service';
import { UsersController } from '../modules/users/users.controller';
import { UsersService } from '../modules/users/users.service';
import { createSwaggerDocument } from './swagger.config';

describe('Swagger document', () => {
  let app: INestApplication;
  let document: OpenAPIObject;

  const schema = (name: string): SchemaObject =>
    document.components!.schemas![name] as SchemaObject;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [
        HealthController,
        AuthController,
        LocationsController,
        RoutesController,
        ShipmentsController,
        UsersController,
        DockTasksController,
      ],
      providers: [
        { provide: DockTasksService, useValue: {} },
        { provide: ItemHistoryService, useValue: {} },
        { provide: AuthService, useValue: {} },
        { provide: UsersService, useValue: {} },
        { provide: JwtService, useValue: {} },
        { provide: LocationsService, useValue: {} },
        { provide: RoutesService, useValue: {} },
        { provide: ShipmentsService, useValue: {} },
        { provide: ShipmentEditsService, useValue: {} },
        { provide: ShipmentPathService, useValue: {} },
        { provide: BookingImportService, useValue: {} },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    document = createSwaggerDocument(app);
  });

  afterAll(async () => {
    await app.close();
  });

  it('documents every endpoint', () => {
    expect(Object.keys(document.paths).sort()).toEqual([
      '/auth/login',
      '/auth/me',
      '/dock-tasks',
      '/dock-tasks/barcode',
      '/dock-tasks/confirm',
      '/dock-tasks/found',
      '/dock-tasks/history',
      '/dock-tasks/missing',
      '/dock-tasks/photo',
      '/dock-tasks/scan',
      '/dock-tasks/stats',
      '/dock-tasks/{id}/photo',
      '/health',
      '/locations',
      '/locations/{id}',
      '/routes',
      '/routes/{id}',
      '/shipments',
      '/shipments/book',
      '/shipments/book/import',
      '/shipments/book/imports/{id}',
      '/shipments/book/template',
      '/shipments/{id}',
      '/shipments/{id}/path',
      '/users',
      '/users/{id}',
    ]);
    expect(Object.keys(document.paths['/locations'])).toEqual(['post', 'get']);
    expect(Object.keys(document.paths['/users'])).toEqual(['post', 'get']);
    expect(Object.keys(document.paths['/users/{id}'])).toEqual(['get', 'put']);
    expect(Object.keys(document.paths['/shipments'])).toEqual(['get']);
    expect(Object.keys(document.paths['/shipments/{id}'])).toEqual([
      'get',
      'put',
    ]);
  });

  it('documents the booking view and the single PUT endpoint', () => {
    const responses = (path: string, method: 'get' | 'post' | 'put') =>
      Object.keys(document.paths[path][method]!.responses).sort();

    expect(responses('/shipments/{id}', 'get')).toEqual([
      '200',
      '400',
      '401',
      '404',
    ]);
    const viewOk = document.paths['/shipments/{id}'].get!.responses['200'] as {
      content: Record<string, { schema: unknown }>;
    };
    expect(viewOk.content['application/json'].schema).toEqual({
      $ref: '#/components/schemas/ShipmentViewResponse',
    });
    expect(responses('/shipments/{id}', 'put')).toEqual([
      '200',
      '400',
      '401',
      '403',
      '404',
      '409',
      '503',
    ]);
    const putBody = document.paths['/shipments/{id}'].put!.requestBody as {
      content: Record<string, { schema: unknown }>;
    };
    expect(putBody.content['application/json'].schema).toEqual({
      $ref: '#/components/schemas/UpdateShipmentDto',
    });
    const putOk = document.paths['/shipments/{id}'].put!.responses['200'] as {
      content: Record<string, { schema: unknown }>;
    };
    expect(putOk.content['application/json'].schema).toEqual({
      $ref: '#/components/schemas/ShipmentViewResponse',
    });
    expect(schema('UpdateShipmentDto').required).toBeUndefined();
    expect(Object.keys(schema('UpdateShipmentDto').properties!)).toEqual([
      'customerName',
      'pickup',
      'dropoff',
      'items',
    ]);
    expect(schema('ItemChangeDto').required).toEqual(['itemId']);
    expect(Object.keys(schema('ItemChangeDto').properties!).sort()).toEqual([
      'description',
      'dimensions',
      'itemId',
      'itemUnit',
      'weight',
      'weightUnit',
    ]);
    expect(schema('ShipmentViewResponse').required).toEqual([
      'shipment',
      'locations',
      'items',
      'children',
      'routes',
      'lockedPoints',
    ]);
    expect(Object.keys(schema('RouteItemResponse').properties!)).toEqual([
      'itemId',
      'shipmentId',
      'itemCode',
      'barcode',
      'description',
      'itemUnit',
      'weight',
      'weightUnit',
    ]);
  });

  it('describes a list row as a summary, not as the full Shipment', () => {
    expect(schema('ShipmentPageResponse').properties!.items).toEqual({
      type: 'array',
      items: { $ref: '#/components/schemas/ShipmentSummaryResponse' },
    });
    expect(schema('ShipmentSummaryResponse').required).toEqual([
      'id',
      'code',
      'status',
      'createdAt',
      'origin',
      'destination',
      'pickupAppointment',
      'dropoffAppointment',
      'items',
      'routed',
    ]);
    expect(schema('ShipmentEndResponse').required).toEqual([
      'id',
      'name',
      'type',
      'province',
    ]);
  });

  const operations = () =>
    Object.entries(document.paths).flatMap(([path, item]) =>
      (['get', 'post', 'put'] as const)
        .filter((method) => item[method])
        .map((method) => ({
          route: `${method.toUpperCase()} ${path}`,
          operation: item[method]!,
        })),
    );

  it('declares the bearer scheme and marks exactly the protected writes with it', () => {
    expect(document.components!.securitySchemes).toEqual({
      bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
    });

    const secured = operations()
      .filter(({ operation }) => operation.security?.length)
      .map(({ route }) => route)
      .sort();
    expect(secured).toEqual([
      'GET /auth/me',
      'GET /dock-tasks',
      'GET /dock-tasks/history',
      'GET /dock-tasks/stats',
      'GET /dock-tasks/{id}/photo',
      'GET /locations',
      'GET /locations/{id}',
      'GET /routes',
      'GET /routes/{id}',
      'GET /shipments',
      'GET /shipments/book/imports/{id}',
      'GET /shipments/book/template',
      'GET /shipments/{id}',
      'GET /users',
      'GET /users/{id}',
      'POST /dock-tasks/barcode',
      'POST /dock-tasks/confirm',
      'POST /dock-tasks/found',
      'POST /dock-tasks/missing',
      'POST /dock-tasks/photo',
      'POST /dock-tasks/scan',
      'POST /locations',
      'POST /shipments/book',
      'POST /shipments/book/import',
      'POST /users',
      'PUT /routes/{id}',
      'PUT /shipments/{id}',
      'PUT /shipments/{id}/path',
      'PUT /users/{id}',
    ]);
    // POST /auth/login also answers 401 (wrong credentials), but never 403. These reads
    // need only a token (any role), so they answer 401 and never 403.
    const anyLoggedInUser = [
      'GET /auth/me',
      'GET /locations',
      'GET /locations/{id}',
      'GET /routes',
      'GET /shipments',
      'GET /shipments/{id}',
    ];
    for (const { route, operation } of operations()) {
      const statuses = Object.keys(operation.responses);
      if (anyLoggedInUser.includes(route)) {
        expect([route, operation.security]).toEqual([route, [{ bearer: [] }]]);
        expect([route, statuses]).toEqual([
          route,
          expect.arrayContaining(['401']),
        ]);
        expect([route, statuses.includes('403')]).toEqual([route, false]);
      } else if (secured.includes(route)) {
        expect([route, operation.security]).toEqual([route, [{ bearer: [] }]]);
        expect([route, statuses]).toEqual([
          route,
          expect.arrayContaining(['401', '403']),
        ]);
      } else {
        expect([route, statuses.includes('403')]).toEqual([route, false]);
      }
    }
  });

  it('documents login and the user endpoints', () => {
    const responses = (path: string, method: 'get' | 'post' | 'put') =>
      Object.keys(document.paths[path][method]!.responses).sort();

    expect(responses('/auth/login', 'post')).toEqual(['200', '400', '401']);
    expect(responses('/users', 'post')).toEqual([
      '201',
      '400',
      '401',
      '403',
      '409',
    ]);
    expect(responses('/users', 'get')).toEqual(['200', '400', '401', '403']);
    expect(responses('/users/{id}', 'get')).toEqual([
      '200',
      '400',
      '401',
      '403',
      '404',
    ]);
    expect(responses('/users/{id}', 'put')).toEqual([
      '200',
      '400',
      '401',
      '403',
      '404',
      '409',
    ]);
    expect(document.paths['/users/{id}'].put!.parameters).toEqual([
      expect.objectContaining({ name: 'id', in: 'path', required: true }),
    ]);

    expect(schema('LoginDto').required).toEqual(['email', 'password']);
    expect(schema('LoginResponse').required).toEqual([
      'accessToken',
      'tokenType',
      'expiresIn',
      'user',
    ]);
    expect(schema('CreateUserDto').required).toEqual([
      'fullName',
      'email',
      'password',
      'roles',
    ]);
    expect(schema('UpdateUserDto').required).toBeUndefined();
    expect(Object.keys(schema('UserResponse').properties!)).toEqual([
      'id',
      'fullName',
      'email',
      'roles',
      'locationIds',
      'status',
      'lastLoginAt',
      'createdAt',
      'updatedAt',
    ]);
    expect(schema('UserRole').enum).toEqual([
      'SYS_ADMIN',
      'ADMIN',
      'DOCK_MANAGER',
      'DOCK_OPERATOR',
    ]);
    expect(schema('UserPageResponse').required).toEqual([
      'page',
      'limit',
      'total',
      'items',
    ]);
    const query = document.paths['/users'].get!.parameters as {
      name: string;
    }[];
    expect(query.map((parameter) => parameter.name)).toEqual([
      'page',
      'limit',
      'email',
      'status',
      'sortBy',
      'sortOrder',
    ]);
    expect(schema('UserSortField').enum).toEqual([
      'fullName',
      'email',
      'createdAt',
      'updatedAt',
    ]);
  });

  it('documents the dock actions and the dock task list', () => {
    const responses = (path: string, method: 'get' | 'post' | 'put') =>
      Object.keys(document.paths[path][method]!.responses).sort();
    const actionRef = {
      $ref: '#/components/schemas/DockActionResponse',
    };

    for (const action of ['confirm', 'found', 'missing']) {
      const path = `/dock-tasks/${action}`;
      expect([path, responses(path, 'post')]).toEqual([
        path,
        ['201', '400', '401', '403', '404', '409', '503'],
      ]);
    }
    expect(responses('/dock-tasks/barcode', 'post')).toEqual([
      '200',
      '400',
      '401',
      '403',
      '404',
      '409',
    ]);
    expect(responses('/dock-tasks/scan', 'post')).toEqual([
      '201',
      '400',
      '401',
      '403',
      '404',
      '409',
      '503',
    ]);
    expect(responses('/dock-tasks/photo', 'post')).toEqual([
      '201',
      '400',
      '401',
      '403',
      '404',
      '413',
      '503',
    ]);
    expect(responses('/dock-tasks', 'get')).toEqual([
      '200',
      '400',
      '401',
      '403',
      '404',
    ]);
    expect(responses('/dock-tasks/history', 'get')).toEqual([
      '200',
      '400',
      '401',
      '403',
      '404',
    ]);
    expect(responses('/dock-tasks/stats', 'get')).toEqual([
      '200',
      '400',
      '401',
      '403',
    ]);
    const history = document.paths['/dock-tasks/history'].get!;
    expect(
      (history.parameters as { name: string; required: boolean }[]).map((p) => [
        p.name,
        p.required,
      ]),
    ).toEqual([['itemId', true]]);
    expect(
      (
        history.responses['200'] as {
          content: Record<string, { schema: unknown }>;
        }
      ).content['application/json'].schema,
    ).toEqual({ $ref: '#/components/schemas/ItemHistoryResponse' });
    expect(schema('ItemHistoryResponse').required).toEqual([
      'item',
      'legs',
      'events',
    ]);
    expect(schema('ItemHistoryEventType').enum).toEqual([
      'PICKED_UP',
      'SCANNED_IN',
      'SCANNED_OUT',
      'PHOTO',
      'MISSING',
      'FOUND',
      'DELIVERED',
    ]);
    for (const action of ['confirm', 'scan', 'photo', 'found', 'missing']) {
      const created = document.paths[`/dock-tasks/${action}`].post!.responses[
        '201'
      ] as {
        content: Record<string, { schema: unknown }>;
      };
      expect(created.content['application/json'].schema).toEqual(actionRef);
    }
    const listed = document.paths['/dock-tasks'].get!.responses['200'] as {
      content: Record<string, { schema: unknown }>;
    };
    expect(listed.content['application/json'].schema).toEqual({
      type: 'array',
      items: { $ref: '#/components/schemas/DockTaskRowResponse' },
    });

    const body = (path: string) =>
      document.paths[path].post!.requestBody as {
        content: Record<string, { schema: unknown }>;
      };
    expect(body('/dock-tasks/barcode').content).toEqual({
      'application/json': {
        schema: { $ref: '#/components/schemas/AssignBarcodeDto' },
      },
    });
    expect(schema('AssignBarcodeDto').required).toEqual(['taskId']);
    expect(schema('BarcodeResponse').required).toEqual(['barcode']);
    const barcodeOk = document.paths['/dock-tasks/barcode'].post!.responses[
      '200'
    ] as { content: Record<string, { schema: unknown }> };
    expect(barcodeOk.content['application/json'].schema).toEqual({
      $ref: '#/components/schemas/BarcodeResponse',
    });
    expect(schema('ItemResponse').required).not.toContain('barcode');
    expect(Object.keys(schema('ItemResponse').properties!)).toEqual(
      expect.arrayContaining(['shipmentId', 'currentLegId']),
    );
    expect(schema('ItemResponse').properties).not.toHaveProperty(
      'currentShipmentId',
    );
    expect(schema('ItemResponse').required).toContain('shipmentId');
    expect(schema('RouteItemResponse').required ?? []).not.toContain('barcode');
    expect(body('/dock-tasks/scan').content).toEqual({
      'application/json': {
        schema: { $ref: '#/components/schemas/ScanDto' },
      },
    });
    expect(schema('ScanDto').required).toEqual(['taskId', 'barcode']);
    expect(Object.keys(schema('ScanDto').properties!)).not.toContain('photo');
    expect(body('/dock-tasks/photo').content).toEqual({
      'multipart/form-data': {
        schema: { $ref: '#/components/schemas/PhotoFormDto' },
      },
    });
    expect(schema('PhotoFormDto').required).toEqual(['taskId', 'photo']);
    expect(schema('PhotoFormDto').properties!.photo).toMatchObject({
      type: 'string',
      format: 'binary',
    });
    expect(schema('ConfirmStopDto').required).toEqual([
      'routeId',
      'locationId',
      'type',
    ]);
    expect(schema('MarkMissingDto').required).toEqual([
      'routeId',
      'locationId',
      'itemId',
      'note',
    ]);
    expect(schema('DockActionResponse').required).toEqual([
      'completedTasks',
      'pendingTasks',
    ]);
    expect(schema('DockTaskRowResponse').required).toEqual(
      expect.arrayContaining([
        'id',
        'taskNumber',
        'itemCode',
        'barcode',
        'shipmentCode',
        'description',
        'itemUnit',
        'weight',
        'weightUnit',
      ]),
    );

    const query = document.paths['/dock-tasks'].get!.parameters as {
      name: string;
      required: boolean;
    }[];
    expect(query.map((p) => [p.name, p.required])).toEqual([
      ['locationId', true],
      ['routeId', true],
    ]);
    expect(schema('DockTaskStatus').enum).toEqual([
      'PENDING',
      'IN_PROGRESS',
      'COMPLETED',
      'FAILED',
      'CANCELLED',
    ]);
  });

  it('documents both POST /locations outcomes and the error responses', () => {
    const responses = document.paths['/locations'].post!.responses;
    expect(Object.keys(responses).sort()).toEqual([
      '200',
      '201',
      '400',
      '401',
      '403',
    ]);
    expect(
      Object.keys(document.paths['/locations/{id}'].get!.responses).sort(),
    ).toEqual(['200', '400', '401', '404']);
    expect(
      Object.keys(document.paths['/shipments/book'].post!.responses).sort(),
    ).toEqual(['201', '400', '401', '403', '409', '503']);
    expect(
      Object.keys(
        document.paths['/shipments/book/template'].get!.responses,
      ).sort(),
    ).toEqual(['200', '401', '403']);
    expect(
      Object.keys(
        document.paths['/shipments/book/import'].post!.responses,
      ).sort(),
    ).toEqual(['201', '400', '401', '403', '413', '503']);
    expect(
      Object.keys(
        document.paths['/shipments/book/imports/{id}'].get!.responses,
      ).sort(),
    ).toEqual(['200', '400', '401', '403', '404']);
    expect(schema('BookingImportResponse').required).toEqual(['id']);
    expect(schema('BookingBatchResponse').required).toEqual([
      'id',
      'customerName',
      'uploadedBy',
      'status',
      'rows',
    ]);
    expect(schema('BookingBatchRowResponse').properties).toHaveProperty(
      'planStatus',
    );
    expect(schema('BookingBatchRowResponse').properties).toHaveProperty(
      'planError',
    );
    expect(schema('BookingItemResponse').properties).not.toHaveProperty(
      'barcode',
    );
    expect(schema('BookingItemResponse').required).toEqual([
      'itemUnit',
      'weight',
      'weightUnit',
    ]);
  });

  it('documents the list and detail responses of both modules', () => {
    for (const path of ['/locations', '/shipments']) {
      expect(Object.keys(document.paths[path].get!.responses).sort()).toEqual([
        '200',
        '400',
        '401',
      ]);
    }
    expect(
      Object.keys(document.paths['/shipments/{id}'].get!.responses).sort(),
    ).toEqual(['200', '400', '401', '404']);
    for (const name of ['LocationPageResponse', 'ShipmentPageResponse']) {
      expect(schema(name).required).toEqual([
        'page',
        'limit',
        'total',
        'items',
      ]);
    }
  });

  it('documents the path parameters', () => {
    for (const path of ['/locations/{id}', '/shipments/{id}']) {
      expect(document.paths[path].get!.parameters).toEqual([
        expect.objectContaining({ name: 'id', in: 'path', required: true }),
      ]);
    }
  });

  const optionalQuery = (path: string) => {
    const parameters = document.paths[path].get!.parameters as {
      name: string;
      in: string;
      required: boolean;
    }[];
    expect(parameters.every((p) => p.in === 'query' && !p.required)).toBe(true);
    return parameters.map((p) => p.name);
  };

  it('documents the same paging parameters on both lists, and no sorting', () => {
    for (const path of ['/locations', '/shipments']) {
      const names = optionalQuery(path);
      expect(names).toEqual(expect.arrayContaining(['page', 'limit']));
      expect(names).not.toContain('sortBy');
      expect(names).not.toContain('sortOrder');
    }
  });

  it('documents the filters of each list', () => {
    expect(optionalQuery('/locations')).toEqual([
      'page',
      'limit',
      'type',
      'status',
      'name',
      'postalCode',
    ]);
    expect(optionalQuery('/shipments')).toEqual([
      'page',
      'limit',
      'status',
      'code',
      'customerName',
    ]);
    expect(document.components?.schemas).not.toHaveProperty(
      'LocationSortField',
    );
    expect(document.components?.schemas).not.toHaveProperty(
      'ShipmentSortField',
    );
  });

  it('documents the route list, the view and the move', () => {
    const responses = (path: string, method: 'get' | 'post' | 'put') =>
      Object.keys(document.paths[path][method]!.responses).sort();

    expect(responses('/routes', 'get')).toEqual(['200', '400', '401']);
    expect(responses('/routes/{id}', 'get')).toEqual([
      '200',
      '400',
      '401',
      '403',
      '404',
    ]);
    expect(responses('/routes/{id}', 'put')).toEqual([
      '200',
      '400',
      '401',
      '403',
      '404',
      '409',
    ]);
    expect(optionalQuery('/routes')).toEqual([
      'page',
      'limit',
      'status',
      'routeNumber',
      'stopLocationId',
      'stopType',
    ]);
    expect(schema('RoutePageResponse').required).toEqual([
      'page',
      'limit',
      'total',
      'items',
    ]);
    expect(schema('RouteSummaryResponse').required).toEqual([
      'id',
      'routeNumber',
      'status',
      'driverName',
      'vehiclePlate',
      'appointment',
      'shipmentCount',
      'stops',
    ]);
    expect(schema('RouteStopSummaryResponse').required).toEqual([
      'sequence',
      'type',
      'locationId',
      'locationName',
      'locationType',
      'province',
      'status',
      'pendingTaskCount',
    ]);
    expect(schema('RouteViewResponse').required).toEqual([
      'route',
      'locations',
      'shipments',
      'warnings',
    ]);
    // Every part of the route update is optional.
    expect(schema('UpdateRouteDto').required).toBeUndefined();
    expect(Object.keys(schema('UpdateRouteDto').properties!)).toEqual([
      'addShipmentCodes',
      'removeShipmentIds',
      'stopOrder',
      'failStops',
    ]);
    expect(document.paths).not.toHaveProperty('/routes/{id}/candidates');
    expect(schema('StopRefDto').required).toEqual(['type', 'locationId']);
  });

  it('exposes statusChangeLog on routes, stops and shipments, and no route ends', () => {
    for (const name of [
      'RouteResponse',
      'RouteStopResponse',
      'ShipmentResponse',
    ]) {
      expect(schema(name).properties).toHaveProperty('statusChangeLog');
      expect(schema(name).required).toContain('statusChangeLog');
    }
    for (const field of [
      'fromLocationId',
      'toLocationId',
      'serviceDate',
      'slot',
    ]) {
      expect(schema('RouteResponse').properties).not.toHaveProperty(field);
    }
    expect(document.components!.schemas!['RouteSlot']).toBeUndefined();
  });

  it('has no separate dock route list: the dock screen uses GET /routes', () => {
    expect(document.paths['/docks/{locationId}/routes']).toBeUndefined();
    for (const name of [
      'DockDirection',
      'DockRoutePageResponse',
      'DockRouteResponse',
      'DockRouteEndResponse',
    ]) {
      expect(document.components!.schemas![name]).toBeUndefined();
    }
  });

  it('describes the create body with its required fields', () => {
    expect(schema('CreateLocationDto').required).toEqual([
      'name',
      'type',
      'address',
    ]);
    expect(schema('AddressDto').required).toEqual([
      'addressLine1',
      'postalCode',
    ]);
    expect(schema('LocationType').enum).toEqual([
      'WAREHOUSE',
      'CROSS_DOCK',
      'STORE',
      'CUSTOMER',
    ]);
  });

  it('describes the shipment body, including both appointments', () => {
    expect(schema('CreateShipmentDto').required).toEqual([
      'customerName',
      'pickup',
      'dropoff',
      'items',
    ]);
    expect(schema('CreateItemDto').required).toEqual([
      'itemUnit',
      'weight',
      'weightUnit',
    ]);
    expect(schema('CreateItemDto').properties).not.toHaveProperty('barcode');
    expect(schema('ItemUnit').enum).toEqual(['BOX', 'PALLET', 'KEG', 'BAG']);
    expect(schema('CreateShipmentDto').properties).not.toHaveProperty(
      'itemIds',
    );
    expect(schema('ShipmentEndpointDto').required).toEqual([
      'location',
      'appointment',
    ]);
    expect(schema('LocationCandidateDto').required).toEqual([
      'name',
      'contactName',
      'address',
    ]);
    expect(schema('TimeWindowDto').required).toEqual(['from', 'to']);
  });

  it('exposes only public fields in the Shipment response', () => {
    const properties = Object.keys(schema('ShipmentResponse').properties!);
    expect(properties).toEqual(
      expect.arrayContaining([
        'id',
        'code',
        'customerName',
        'cost',
        'deliveryInfos',
      ]),
    );
    // A root lists its booking's Items, a leg the Items it carries.
    expect(properties).toContain('itemIds');
    expect(properties).not.toContain('_id');
    expect(properties).not.toContain('deletedAt');
  });

  it('exposes only public fields in the Location response', () => {
    const properties = Object.keys(schema('LocationResponse').properties!);
    expect(properties).toContain('id');
    expect(properties).not.toContain('_id');
    expect(properties).not.toContain('deletedAt');
  });
});
