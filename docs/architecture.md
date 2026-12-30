# Architecture

This document describes how the `cross-dock-management` backend and frontend are structured. Domain rules live in [`domain-model.md`](./domain-model.md).

## 1. Approach: modular monolith

The backend is a single NestJS application (one process, one deployment, one MongoDB database) divided into feature modules with clear boundaries.

Why:

- Simple to run, debug, and explain for a graduation project.
- Module boundaries keep the code organised and leave room to extract services later if a real need appears.
- Modules call each other in-process. They do not use the network or a distributed transaction. The scanning broker below is the one exception.

Not in the initial design: microservices, caches (e.g. Redis), cloud SDKs, hardware/RFID/IoT integrations, AI/ML.

Scanning is the one approved use of a message broker. Queue names, events, and the status rules are in [`scanning-flows.md`](./scanning-flows.md). The backend implements it with `amqplib` and no messaging framework. A dock request that completes an action publishes one `dock.item.handled`, and one consumer (`ItemHandledConsumer`, in `dock-tasks`) calls the services of `items`, `routes`, and `shipments` in turn, each updating only the data its module owns. The Excel booking (`booking.requested`, `shipment.booked`) uses the same broker. A single booking, routing, login, and the read APIs do not publish or consume messages.

## 2. Project structure

The repository is a monorepo:

```text
cross-dock-management/
├── backend/                    # NestJS application (npm commands run here)
├── frontend/                   # Angular application (npm commands run here), see §9
├── docs/                       # project and domain documentation
├── .cursor/rules/              # Cursor project rules
└── docker-compose.yml          # local MongoDB and RabbitMQ
```

The backend uses NestJS 11 (the newest major whose CLI supports the project's Node.js 22.14), TypeScript 6 (strict by default), Mongoose 8, `@nestjs/config`, `ulid`, `class-validator` / `class-transformer` for request validation, `@nestjs/swagger` for the API documentation, and `amqplib` for RabbitMQ.

```text
backend/src/
├── main.ts                     # bootstrap: create app, set up Swagger, read port, start HTTP server
├── app.module.ts               # root module: config, database, feature modules, global ValidationPipe
├── config/
│   ├── configuration.ts        # maps environment variables to typed config (incl. booking pricing)
│   ├── swagger.config.ts       # OpenAPI document; Swagger UI at /docs (+ spec)
│   └── validation.config.ts    # options of the global ValidationPipe
├── common/                     # code shared by several modules
│   ├── constants/
│   │   └── business-code-patterns.ts  # itemCode, code, routeNumber, taskNumber formats
│   ├── decorators/             # @Trim(), @IsUlid(), @IsNotBefore() for DTOs
│   ├── dto/
│   │   ├── error-response.dto.ts  # Nest's default error body, for Swagger only
│   │   ├── page-response.dto.ts   # `page`, `limit`, `total` of every list response
│   │   ├── pagination-query.dto.ts  # `?page=&limit=` of every list endpoint
│   │   ├── time-window.dto.ts  # appointment `{ from, to }` in requests and responses
│   │   └── ulid-param.dto.ts   # `:id` route parameter validated as a ULID
│   ├── enums/                  # DeliveryPointType, DeliveryPointStatus, BusinessCodeType, SortOrder
│   ├── interfaces/
│   ├── schemas/
│   │   └── time-window.schema.ts   # embedded { from, to }
│   └── utils/
│       ├── business-code.util.ts  # builds T-0001-1026-style codes
│       ├── mongo-error.util.ts # recognises duplicate-key errors (11000)
│       ├── pagination.util.ts  # findPage() and buildSort() for list endpoints
│       ├── sequence.util.ts    # unique `sequence` check for ordered arrays
│       ├── text-filter.util.ts # case-insensitive "contains" match for text filters
│       └── ulid.util.ts        # the single ULID generator
├── database/
│   └── database.module.ts      # one MongoDB connection for the whole app
├── health/
│   └── health.controller.ts    # GET /health (API process only)
└── modules/
    ├── auth/                   # POST /auth/login, the JWT config, AuthGuard, @Roles(), @CurrentUser()
    ├── locations/
    ├── users/                  # user management by SYS_ADMIN (/users), startup seed of the first SYS_ADMIN
    ├── items/                  # Item schema, CreateItemDto, UpdateItemDto, ItemsService (booking, barcode, applyHandled)
    ├── shipments/              # booking (POST /shipments/book), the Excel batch (§ business-workflows 4.5),
    │                           #   list, detail, view; ShipmentCostService;
    │                           #   ShipmentEditsService (the booking correction, `PUT /shipments/:id`);
    │                           #   ShipmentStatusService (leg and root status after a dock action)
    ├── routing/                # hub selection after booking; reads provinces, updates deliveryInfos
    ├── routes/                 # route assignment, route API, RoutesService (also applyHandled and update)
    ├── dock-tasks/             # the dock actions (also found again), GET /dock-tasks, GET /dock-tasks/history, GET /dock-tasks/stats, and the next-pair rule and the
    │                           #   publish of dock.item.handled and its republish at startup; ItemHandledConsumer (the one consumer)
    ├── messaging/              # RabbitMqService (the only amqplib user, retry and dead letter), queue and
    │                           #   routing-key names, event types
    └── metadata/               # `metadata` collection: business-code counters
```

Each feature module grows as needed:

```text
modules/<feature>/
├── enums/                      # enums owned by this feature
├── schemas/                    # Mongoose schemas (+ *.schema.spec.ts)
├── dto/                        # request/response DTOs
├── <feature>.controller.ts     # added when the feature exposes an API
├── <feature>.service.ts        # added when the feature has logic
└── <feature>.module.ts
```

Controllers, services, and DTOs are created when a feature needs them, not as empty placeholders. `common/` only holds code that is genuinely shared by more than one module.

## 3. Modules

One NestJS feature module per domain collection. `RoutingModule` is the booking routing rule, `AuthModule` is login, and `MessagingModule` is RabbitMQ; none of them owns a domain collection.

| Module            | Collection                                                                                                                                                                                                                                                                                                               |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `LocationsModule` | `locations`                                                                                                                                                                                                                                                                                                              |
| `UsersModule`     | `users`                                                                                                                                                                                                                                                                                                                  |
| `ItemsModule`     | `items`                                                                                                                                                                                                                                                                                                                  |
| `ShipmentsModule` | `shipments`, and the operational collection `booking_batches`                                                                                                                                                                                                                                                            |
| `RoutesModule`    | `routes`                                                                                                                                                                                                                                                                                                                 |
| `DockTasksModule` | `dock_tasks`                                                                                                                                                                                                                                                                                                             |
| `MetadataModule`  | `metadata` (supporting collection: counters and changeable rules)                                                                                                                                                                                                                                                        |
| `RoutingModule`   | no domain collection of its own. Reads the existing `provinces` reference data and updates a booked shipment's `deliveryInfos`                                                                                                                                                                                           |
| `MessagingModule` | no collection. `RabbitMqService` (connection, topology, publish, and the one consumer helper with retry and dead letter), the queue and routing-key names, and the event types. Imported by every module that publishes or consumes. It exists so that `ShipmentsModule` and `DockTasksModule` do not import each other. |
| `AuthModule`      | no domain collection of its own. `POST /auth/login`; registers `JwtModule` once, as global, so `AuthGuard` can verify tokens anywhere                                                                                                                                                                                    |

Guidelines:

- A module registers its own Mongoose models with `MongooseModule.forFeature(...)`.
- Another module that needs this data imports the owning module and uses its **exported service**, rather than registering the same model again. Each module writes only its own collection: `DockTasksModule` writes `dock_tasks`, `ItemsModule` writes `items`, `RoutesModule` writes `routes` (stops, route status, item rows), and `ShipmentsModule` writes `shipments` (legs, roots, delivery points). `DockTasksModule` registers only `DockTask`; it reads and changes items, routes, shipments, and locations through `ItemsService`, `RoutesService`, `ShipmentsService`, and `LocationsService`. Every status of a Shipment, Route or RouteStop is set through the one status-log helper in `common/utils/status-log.util.ts`, which also appends its `statusChangeLog` entry. A status change after a dock action is made by the owning module's service, called in turn by the one consumer ([`scanning-flows.md` §3 and §8](./scanning-flows.md#3-what-the-request-writes-and-what-the-consumer-writes)). The import cycle between `ShipmentsModule` and `DockTasksModule` is avoided by `MessagingModule`. Cross-docks are loaded through the exported `LocationsService`. `RoutingModule` still registers the `Shipment` model so it can save `deliveryInfos` at booking without importing `ShipmentsModule`; it is the one earlier exception and does not belong to the scan flow.
- There is exactly one MongoDB connection, configured once at application level.

## 4. Layer responsibilities

| Layer             | Responsibility                                                                                                                     | Must not                                              |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| **Controller**    | HTTP routing, reading params/body, calling a service, returning the result                                                         | Contain business rules or query the database directly |
| **Service**       | Domain/business logic, validation of business rules, database access through Mongoose models, checking that referenced ULIDs exist | Depend on HTTP request objects                        |
| **DTO**           | Shape and validation of data entering or leaving the API                                                                           | Be used as the persistence model                      |
| **Schema**        | Mongoose persistence model: fields, types, references, indexes, timestamps                                                         | Contain request-validation concerns                   |
| **Configuration** | Read environment variables (`@nestjs/config`) and expose typed values                                                              | Hardcode secrets or environment-specific values       |

**Domain logic belongs in services, not controllers.**

### Schemas vs. DTOs

- A **schema** describes how a document is stored in MongoDB (including `_id`, ULID references, indexes, `createdAt`/`updatedAt`).
- A **DTO** describes what a client sends or receives. DTOs use ULID `id` values (validated with `@IsUlid()`), never `_id` ObjectIds, and never expose internal-only fields such as password hashes.
- The two are kept separate even when they look similar, because they change for different reasons.

### Request validation

- One global `ValidationPipe` is registered in `AppModule` (`APP_PIPE`), with the options in `config/validation.config.ts`:
  - `whitelist` and `forbidNonWhitelisted`: a property the DTO does not declare, such as `_id`, `status`, or `deliveryInfos`, fails the request with `400` instead of being silently dropped. Server-controlled fields are protected simply by not declaring them.
  - `transform`: controllers receive DTO class instances.
- Nested objects use `@IsObject()`, `@ValidateNested()`, and `@Type(() => NestedDto)`. Error messages carry the path, e.g. `pickup.location.address.postalCode should not be empty`.
- Required strings use `@Trim()` + `@IsNotEmpty()`, so whitespace-only values are rejected. Public IDs use `@IsUlid()` (both in `common/decorators/`).
- DTOs only check structure and basic input constraints. They never query MongoDB, resolve or create Locations, or apply business rules. That is the services' job.
- DTO tests (`dto/*.dto.spec.ts`) run bodies through the same pipe configuration with `test/utils/validate-body.ts`.

### Responses and errors

- Controllers return plain response objects built by a mapping function, e.g. `toLocationResponse()`. They never return Mongoose documents, so `_id`, `__v`, and `deletedAt` don't leak.
- Errors use Nest's built-in HTTP exceptions with the default body:
  - `400` for validation errors
  - `401` (`UnauthorizedException`) for a failed login, or a protected endpoint called without a valid token
  - `403` (`ForbiddenException`) for a valid token without an allowed role
  - `404` (`NotFoundException`) for an unknown or soft-deleted ULID (`GET /<resource>/:id`)
  - `409` (`ConflictException`) for a unique value that is already taken, e.g. an item barcode
  - `503` (`ServiceUnavailableException`) when required configuration or infrastructure is missing, e.g. booking pricing, or RabbitMQ for a dock action
- Services handle MongoDB duplicate-key errors (`11000`) where they are expected, with `isDuplicateKeyError()` (`common/utils/mongo-error.util.ts`). Examples are the store find-or-create in `LocationsService` and the booking in `ShipmentsService`.
- API integration tests (`test/<feature>-api.e2e-spec.ts`) boot only the feature module against their own test database and register the global pipe with `validationPipeOptions`. A module with a protected endpoint also needs `AuthModule`. `tokenFor(moduleRef, ...roles)` (`test/utils/test-auth.ts`) creates a user with those roles and signs a token for it.

### Protected endpoints

- `AuthGuard` (`modules/auth/auth.guard.ts`) reads `Authorization: Bearer`, verifies the token, and loads the user. It answers `401` unless the user is `ACTIVE` and not deleted. It then sets the request user to `{ id, roles, locationIds }` from the database.
- `@Roles(...)` lists the roles that may call a handler; any one of the caller's roles is enough, otherwise `403`.
- Both are applied per handler with `@UseGuards(AuthGuard)` (or on the whole `UsersController` and `DockTasksController`). Every endpoint except login, `GET /health` and Swagger needs a token; the roles per endpoint are in [`domain-model.md` §4.2](./domain-model.md#42-user). A read that lists no `@Roles` accepts any logged-in user.
- **Docks.** `@Roles` says _what_ a user may do; `modules/users/dock-scope.ts` says _where_. `isGlobal(user)` is true for a `SYS_ADMIN` or `ADMIN`. `assertDock(user, locationId)` and `assertAnyDock(user, locationIds)` answer `403` "You are not assigned to this dock." for any other user whose `locationIds` do not hold the dock. Services call them with the `AuthenticatedUser` the controller passes on: `DockTasksService` for the task's or the request's `locationId`, `ItemHistoryService` for the docks the item has been at, `RoutesService` for the stops of the route. `GET /routes` adds `stops.locationId ∈ locationIds` to its query for a dock-scoped user, so the total and the paging stay right.
- A module whose controller uses the guard imports `UsersModule`, because the guard needs `UsersService`. `JwtService` comes from the global `JwtModule` that `AuthModule` registers.
- `@CurrentUser()` gives a handler the caller, e.g. to stop a `SYS_ADMIN` from locking themselves.

### Lists: filtering, sorting and pagination

`GET /locations`, `GET /shipments` and `GET /users` work the same way. `GET /locations` and `GET /shipments` have a fixed order (name ascending, newest first) and only filters and paging; only `GET /users` takes `sortBy` and `sortOrder`:

- **Query DTO:** `List<Feature>QueryDto` extends `PaginationQueryDto` (`common/dto/`) and adds the module's filters (and, for users, `sortBy` and `sortOrder`). Like every DTO it is validated by the global pipe. An invalid value or an unknown parameter is a `400`, never silently ignored.
- **Paging:** `page` starts at 1 (default 1). `limit` is 1–100 (default 20).
- **Sorting:** the order is fixed by the service, except for users (`sortBy` is an enum of the sortable fields, `sortOrder` is `asc` or `desc`). `buildSort()` always adds the ULID `id` as a second sort key, so that records with equal values keep a stable order across pages.
- **Response:** `{ items, page, limit, total }`, where `total` counts the matches on all pages. An empty result, including a page past the last one, is `200` with `items: []`, not `404`.
- **Filter construction:** each service has a public `buildListFilter(query)` method that turns the query DTO into the MongoDB filter (users also have `buildListSort(query)`). They always add `deletedAt: null`. The service's `findAll()` passes them to `findPage()` (`common/utils/pagination.util.ts`), which runs the page query and the count. Controllers only map the result.
- **Text filters** match any part of the value, ignoring case (`containsIgnoringCase()`). The input is escaped, so `.*` matches literally. **Reference filters** are validated with `@IsUlid()` and compared with the stored ULID strings; `_id` is never queried.

### API documentation (Swagger)

Every endpoint must appear in Swagger; this is a client requirement. `config/swagger.config.ts` builds the OpenAPI document, and `main.ts` serves it:

- `/docs`: Swagger UI
- `/docs-json`: the raw OpenAPI JSON

The documentation is written with explicit `@nestjs/swagger` decorators, so it is visible next to the code. The Nest CLI plugin that infers it automatically is not used.

- **Controllers:**
  - `@ApiTags('<feature>')` on the class.
  - On each handler, `@ApiOperation({ summary })` plus one response decorator per status it can return, e.g. `@ApiCreatedResponse`, `@ApiOkResponse`, `@ApiBadRequestResponse`, `@ApiNotFoundResponse`.
  - Error responses use `ErrorResponseDto` (`common/dto/`).
  - A protected handler also has `@ApiBearerAuth()`, `@ApiUnauthorizedResponse` and `@ApiForbiddenResponse`. `swagger.config.ts` declares the `bearer` scheme, so Swagger UI has an Authorize button.
- **DTOs:** every property gets `@ApiProperty()`, or `@ApiPropertyOptional()` when it is optional. Enums use `{ enum, enumName }`. Nested objects use `{ type: NestedDto }`.
- **Response bodies** are classes, not interfaces, because Swagger can only describe classes. Example: `LocationResponse`.
- `config/swagger.config.spec.ts` generates the document without a database. It checks that every endpoint, response status, parameter, and required field is documented. When a controller is added, add it to this test.

Implemented DTOs: `CreateLocationDto`, `AddressDto`, `LocationCandidateDto`, `ListLocationsQueryDto`, and the `LocationResponse` / `LocationPageResponse` mappings (`locations/dto/`); `CreateShipmentDto`, `ShipmentEndpointDto`, `ListShipmentsQueryDto`, `UpdateShipmentDto` / `ItemChangeDto`, and `ShipmentResponse` / `BookShipmentResponse` / `ShipmentSummaryResponse` / `ShipmentPageResponse` / `ShipmentViewResponse` (`shipments/dto/`); `CreateItemDto`, `UpdateItemDto`, `DimensionsDto` and `ItemResponse` (`items/dto/`); `RouteResponse`, `RouteViewResponse`, and `UpdateRouteDto` (`routes/dto/`); `CreateUserDto`, `UpdateUserDto`, `ListUsersQueryDto`, and `UserResponse` / `UserPageResponse` (`users/dto/`); `LoginDto` and `LoginResponse` (`auth/dto/`); `RouteActionDto`, `ScanDto`, `PhotoDto` / `PhotoFormDto`, `MarkMissingDto`, `ListDockTasksQueryDto`, and `DockTaskResponse` / `DockTaskRowResponse` / `DockActionResponse` (`dock-tasks/dto/`); `UlidParamDto`, `PaginationQueryDto`, `PageResponse`, and `TimeWindowDto` / `TimeWindowResponse` (`common/dto/`). See [`business-workflows.md`](./business-workflows.md) for the workflows they serve.

## 5. Identifier strategy

- `id` (ULID string, unique index): the identifier used everywhere: references between documents, lookups (`findOne({ id })`), and the API.
- `_id` (ObjectId): MongoDB's default primary key. It is kept but not used by the application, and never stored in references.
- The ULID is generated by `generateUlid()` in `backend/src/common/utils/ulid.util.ts`, used as `@Prop({ default: generateUlid })`.
- `ulidValidator` in the same file is the Mongoose `validate` option for `id` and every reference field. `isValidUlid()` accepts only the canonical upper-case form. DTOs use `@IsUlid()`, which calls it.
- Because stored references and API values are the same ULIDs, services need no ID conversion. `populate` is not used, because it only follows `_id`. Related documents are loaded with explicit `findOne({ id })` / `find({ id: { $in: ids } })` queries.

See [`domain-model.md` §2](./domain-model.md#2-identifiers).

## 6. Configuration and local infrastructure

- Configuration uses `@nestjs/config` with environment variables. At minimum: `NODE_ENV`, `PORT`, `MONGODB_URI`.
- `CORS_ORIGIN` (default `http://localhost:4200`, the Angular dev server) is the one browser origin allowed to call the API; `main.ts` passes it to `app.enableCors()`.
- `backend/.env.example` documents the variables; `backend/.env` is local only and ignored by Git. `MONGODB_URI` is required; the app fails at startup with a clear message if it is missing.
- Local infrastructure is the root `docker-compose.yml`. MongoDB (`mongo:8.0`) is on `127.0.0.1:27018` (to avoid clashing with a local MongoDB on `27017`), with the named volume `cross-dock-management-mongodb-data`. RabbitMQ (`rabbitmq:4-management`) is on `127.0.0.1:5673` (AMQP) and the management UI is at <http://localhost:15673> (guest / guest), with the named volume `cross-dock-management-rabbitmq-data`. Both ports are bound to `127.0.0.1` only.
- Default local MongoDB URI: `mongodb://localhost:27018/cross_dock_management`.
- `RABBITMQ_URL` (`amqp://guest:guest@localhost:5673`) is documented in `backend/.env.example` and read in `configuration.ts`. It is optional: without it, or when the broker is unreachable at startup, the app starts with a warning and the dock actions and the Excel upload answer `503`. With it, `RabbitMqService` connects at startup and declares `crossdock.events`, `crossdock.dlx`, `crossdock.item-handled`, `crossdock.booking`, `crossdock.planning`, and a `.dlq` queue for each of the three queues ([`scanning-flows.md` §8](./scanning-flows.md#8-rabbitmq), [`business-workflows.md` §4.5](./business-workflows.md#45-bulk-booking-from-excel)).
- `POD_DIR` (default `uploads/pod`, relative to `backend/`) is where a `PHOTO` task's file is saved, in `<locationId>/<yyyy-MM>/<dd>/` (UTC day of the photo) below it, and read again by `GET /dock-tasks/:id/photo`. The barcode scan does not write there. The photo task, together with its scan task, completes the action ([`scanning-flows.md` §4.6](./scanning-flows.md#46-photograph-an-item)). `backend/uploads/pod/` is ignored by Git.
- A `GET /health` endpoint reports that the API process is running. It does not claim that MongoDB is healthy; a database health check may be added later.
- Authentication is implemented: a JWT bearer token signed with `@nestjs/jwt` and passwords hashed with `bcryptjs`. There are no sessions, no refresh tokens, no Passport, and no public registration. Roles and the endpoint table are in [`domain-model.md` §4.2](./domain-model.md#42-user).
  - `JWT_SECRET` is required. The app fails at startup with a message naming it when it is missing or empty.
  - On startup, when no non-deleted `SYS_ADMIN` exists and `AUTH_SEED_EMAIL`, `AUTH_SEED_PASSWORD` and `AUTH_SEED_NAME` are all set, `UsersService` creates that user as an `ACTIVE` `SYS_ADMIN`. When they are not all set, the app starts and logs a warning. When a `SYS_ADMIN` exists, it does nothing.
  - All four variables are documented in `backend/.env.example` without values and are never committed in `.env`.

## 7. Design before APIs

Schemas and relationships are designed deliberately, one entity at a time, before business APIs are built on top of them. Each schema is reviewed against `domain-model.md`, and open questions are resolved with the project owner rather than guessed.

## 8. Implementation roadmap

1. Initialize NestJS and database configuration. _(done)_
2. Implement the Location schema. _(done)_
3. Implement the User schema. _(done)_
4. Implement the Item schema. _(done)_
5. Implement the Shipment schema. _(done)_
6. Implement the Route schema. _(done)_
7. Implement the DockTask schema. _(done)_
8. Add DTO validation, services, APIs, and tests incrementally. _(in progress: validation setup, the Location service and API, shipment booking with items and cost (`POST /shipments/book`), routing of that shipment's delivery infos, list/detail endpoints for Locations and Shipments, the booking view, and the booking-correction `PUT /shipments/:id` are done)_
9. Add authentication (token login, user management by `SYS_ADMIN`, guards on the writes in [`domain-model.md` §4.2](./domain-model.md#42-user)). _(done, including the frontend login screen)_
10. Add the dock actions, the RabbitMQ topology, and the status consumer ([`scanning-flows.md`](./scanning-flows.md)). _(done: a scan task and a `PHOTO` task per item and stop, the request decides when the pair is complete, and one consumer lets `items`, `routes`, and `shipments` each write their own collection.)_
11. Bulk-book one customer from an Excel file ([`business-workflows.md` §4.5](./business-workflows.md#45-bulk-booking-from-excel)). _(done)_

Each step should build, lint, and (where tests exist) pass tests before moving to the next.

Schema steps add two kinds of tests:

- `src/**/<name>.schema.spec.ts` (`npm test`): schema definition and in-memory validation, no database.
- `test/*.e2e-spec.ts` (`npm run test:e2e`): integration against MongoDB (indexes, duplicate keys, timestamps). Each file uses its own `cross_dock_management_test_<name>` database through `test/utils/test-database.ts`. Jest runs files in parallel and each file drops its database when it finishes, so two files must never share a database.

## 9. Frontend

The frontend is an Angular 21 application in `frontend/`. Angular 21 (LTS) is the newest major whose CLI supports the project's Node.js 22.14. It is a standalone-component app with no Tailwind, and no Angular Material. Every page except `/login` requires a logged-in user. Its one form that creates records is the Users screen (`SYS_ADMIN` only). The other writes are the booking corrections (`PUT /shipments/:id`) and the cross-docks of the booking (`PUT /shipments/:id/path`) on the booking detail page (`ADMIN` or `SYS_ADMIN`), the route edits (`PUT /routes/:id`, `SYS_ADMIN`, `ADMIN`, or a `DOCK_MANAGER` at a stop of the route), confirming pickup and delivery at a store on the route page (`SYS_ADMIN` or `ADMIN`), and, on the dock work page, assigning a barcode once, printing its label, the barcode match, the committing photo (`SYS_ADMIN` or `DOCK_OPERATOR`), and mark missing or found again (also `DOCK_MANAGER`). Every one of these is hidden or refused for the other roles the same way the backend refuses it, and a dock user sees only their own docks (see **Roles and docks** below). `@zxing/browser` decodes barcodes from the camera; it is the only scanning library. The label's Code 128 is drawn in the browser.

```text
frontend/src/
├── environments/environment.ts  # apiBaseUrl (default http://localhost:3100)
├── styles.css                  # the only stylesheet
└── app/
    ├── app.ts / app.html       # shell: header with navigation and the user, <router-outlet>; reads GET /auth/me once on start
    ├── app.config.ts           # router, the one HttpClient (with authInterceptor), date format
    ├── app.routes.ts           # /login, and one lazy, guarded route per feature: /shipments, /routes, /docks, /locations, and /users (SYS_ADMIN only)
    ├── auth/
    │   ├── session.ts          # Session: the token and user (kept in localStorage until expiry), roles(), locationIds(), hasRole(), isGlobal(), canAccessDock()
    │   ├── auth.interceptor.ts # sends Authorization: Bearer; a 401 ends the session
    │   ├── logged-in.guard.ts  # not logged in → /login?returnUrl=…
    │   ├── role.guard.ts       # roleGuard(...roles): another role → /shipments; dockGuard: a dock that is not the user's → /docks
    │   └── login.ts / .html    # the login page
    ├── api/
    │   ├── api.models.ts       # response types, mirroring the backend *Response classes
    │   ├── api.service.ts      # ApiService: the only class calling the API; errorMessage()
    │   └── load-state.ts       # load(): loading → loaded | error, for every page
    ├── shared/
    │   ├── list-query.ts       # URL query ⇄ API list query (filters, page)
    │   ├── multi-select.ts     # dropdown that picks several values: chips, optional text search
    │   └── pager.ts            # Previous / Next for the lists
    ├── shipments/              # shipments.routes.ts, shipment-list, shipment-detail, booking-form, booking-import
    ├── routes/                 # routes.routes.ts, route-list, route-detail
    ├── docks/                  # docks.routes.ts, dock-list, dock-location, dock-work, dock-camera
    ├── locations/              # locations.routes.ts, location-list, location-detail
    └── users/                  # users.routes.ts, user-list, user-form (create and edit)
```

- **Login:** `/login` posts the email and password to `POST /auth/login` through `ApiService.login()`.
  - On success, `Session` stores the `accessToken`, its expiry (`expiresIn` from now) and the user in `localStorage`, so a reload or a new tab stays logged in. The page then opens the `returnUrl` (only a path inside the app) or `/shipments`. On failure it shows the API's error, and the button is disabled while the request runs.
  - `loggedInGuard` sends a visitor who is not logged in, or whose token has expired, to `/login?returnUrl=…`.
  - `authInterceptor` adds `Authorization: Bearer <token>` to every API request while logged in. A `401` on such a request (an expired token or a deactivated user) ends the session and opens `/login`, with "Your session has ended" and the page to return to. A `403` (a role that may not edit) is shown as the editor's error.
  - The header shows the navigation, the user's name and roles, and Log out only while logged in. On a screen up to 800px wide it is one thin bar with the application name and a menu button; the links, the user and Log out fold into a menu that the button opens, and that a click on a link, a click outside the header, or Escape closes. Log out removes the session and opens `/login`; there is no logout endpoint, since tokens are stateless.
- **Roles and docks:** the frontend repeats the backend's checks so that a user is not offered what the API would refuse ([`domain-model.md` §4.2](./domain-model.md#42-user)). The API stays the real check; the frontend only hides and redirects.
  - **Session:** `Session` exposes `roles()`, `locationIds()`, `hasRole(...)`, `isGlobal()` (a `SYS_ADMIN` or `ADMIN`, not limited to docks), and `canAccessDock(id)`. The stored user may be out of date after an admin changed the roles or docks, so the shell calls `GET /auth/me` once when the app starts with a valid token and stores the answer.
  - **Pages:** `roleGuard('SYS_ADMIN')` guards `/users`. A user with another role who opens it goes to `/shipments`. `dockGuard` guards `/docks/:locationId` and the work page: a dock that is not the user's goes back to `/docks`. The Users link in the header shows only for a `SYS_ADMIN`.
  - **Buttons:** each write is shown only to the roles that may call it. Booking a shipment, editing a booking and importing a file: `SYS_ADMIN` or `ADMIN`. The route tools (add or remove legs, reorder, mark failed): `SYS_ADMIN`, `ADMIN`, or a `DOCK_MANAGER` whose docks include a stop of the route. Confirming a store pickup or delivery: `SYS_ADMIN` or `ADMIN`. Assign, scan, photo, camera and Bulk scan: `SYS_ADMIN` or `DOCK_OPERATOR`. Missing and Found: also `DOCK_MANAGER`.
  - **Refusals:** a `403` from the API is shown as `403: <its message>`, or `403: You do not have permission to do this.` when it has none. A dock-scoped user with no docks sees an empty dock list and an empty route list, not an error.
- **Pages:** each feature has a list (`/shipments`, `/routes`, `/locations`) and a detail page (`/shipments/:id`, `/routes/:id`, `/locations/:id`).
  - A list calls `GET /<feature>` with the filters from its form. The code or name in a row links to the detail page.
  - The Locations pages call `GET /locations` and `GET /locations/:id`.
  - The shipments list shows bookings only (the API lists nothing else). Its filters are code, customer and status. Each row shows the code, status and "Not routed" when there is no `TRANSIT` point, then the origin → destination stores, the two appointments, and the customer, cost and items (three items, then "+N"). An `ADMIN` or `SYS_ADMIN` can book one shipment on `/shipments/book` (customer, a store and an appointment window for pickup and for dropoff, one or more items; it calls `POST /shipments/book` and opens the new booking, which stays a single root with no legs when a province has no cross-dock), and can download the booking template and upload one `.xlsx` for one customer. The upload opens `/shipments/imports/:id`, which shows the customer and one line per row, including `planStatus` and `planError`, and reloads `GET /shipments/book/imports/:id` until the batch is `FINISHED` ([`business-workflows.md` §4.5](./business-workflows.md#45-bulk-booking-from-excel)).
  - The booking detail calls `GET /shipments/:id`. It shows the path as one row that scrolls sideways (a box per point with the abbreviated province and the location name, and the code and status of the leg between two boxes; the two store appointments are listed under it), the items, and each leg with its routes as compact stacked rows (no tables) at the same page width as the other screens. The **Path** heading has an edit button for `ADMIN` and `SYS_ADMIN` that opens the cross-dock editor under the path (a new dock is added before the drop-off and dragged into place, with Angular CDK drag and drop) (`PUT /shipments/:id/path`, [`business-workflows.md` §5.1](./business-workflows.md#51-setting-the-cross-docks-by-hand)): add, move and remove docks between the two stores, except the part that has started. Location names link to their Location.
  - On a `CREATED` booking it can edit the customer name, the pickup or drop-off window (the `PUT` always sends both), and one item. One editor is open at a time. Save is disabled while it runs, the page reloads the view on success, and an error is shown above the editor. A `TRANSIT` row and a route's Edit stay disabled, and every Edit is disabled on a booking that is not `CREATED`.
  - The routes list filters by route number, status, and a stop (`stopLocationId`, `stopType`). A row lists the route's stops in order with their status. The detail calls `GET /routes/:id` and shows the stops with their type, status and legs, the shipments, the warnings, and the route's items grouped by shipment code, with each item's data read from the Item. On a `PLANNED` route, a `SYS_ADMIN`, an `ADMIN`, or a `DOCK_MANAGER` at a stop of the route can add legs by typing shipment codes, remove legs, reorder the stops, and mark stops failed, all with `PUT /routes/:id`. The stops are reordered in a separate editor opened by an icon next to the **Stops** heading: each stop is dragged into place by its handle (Angular CDK drag and drop, mouse or touch), and Save sends the whole new `stopOrder`; there are no up and down arrows. The page reloads the detail on success. A `SYS_ADMIN` or `ADMIN` confirms a pickup at a `PICKUP` stop that is a store and a delivery at a `DROPOFF` stop that is a store; both call `POST /dock-tasks/confirm` with `{ routeId, locationId, type }`. The page reloads until the route status changes, and does not set that status itself. Scan links open the dock work page. Scanning stays off the route page. Stops, locations, the driver and the vehicle are not edited.
  - The dock desk ([`scanning-flows.md` §12](./scanning-flows.md#12-dock-desk)) is `/docks`, `/docks/:locationId`, `/docks/:locationId/routes/:routeId`, and `/docks/:locationId/stats` (the dock's numbers, for `SYS_ADMIN`, `ADMIN` and `DOCK_MANAGER`: scans per day as a bar chart, the time a stop is worked on, and the lost items; `GET /dock-tasks/stats`). `/docks` lists the cross-docks the user may work at: every cross-dock from `GET /locations?type=CROSS_DOCK` for a `SYS_ADMIN` or `ADMIN`, and for anyone else only the docks of their `locationIds`, each read with `GET /locations/:id`. A `DOCK_MANAGER` also sees, for each dock, the number of routes coming in and going out and the dock tasks still waiting (read from `GET /routes` filtered by the dock; it reads at most 100 routes per direction, so a busier dock can show a lower task count). A dock shows two tabs at the top, Inbound and Outbound, each with its total, and one list at a time (`?list=outbound` selects the outbound tab, and switching tabs drops the page). The lists come from `GET /routes?stopLocationId=&stopType=DROPOFF` and `GET /routes?stopLocationId=&stopType=PICKUP`, both loaded at once, with the route filters and page in the URL; switching the tab sends no new request. A missing `direction` in the work page URL (a screen parameter, not an API one) returns to the dock. The heading uses `GET /routes/:id` for the route number and the dock's route row (`GET /routes` filtered by the dock) for the stop status. A `SYS_ADMIN`, `DOCK_MANAGER`, or `DOCK_OPERATOR` (at one of their docks) sees one card per shipment. Each item sits on that card with its next action. The barcode is empty until the first inbound assigns one. A `SYS_ADMIN` or `DOCK_OPERATOR` assigns that barcode, prints the label, scans it, and must take a photo before the item moves. Bulk scan, a bar at the bottom, reads many barcodes of this route only. The camera, when open, is full width under the heading. A later dock scans the same barcode and does not assign another. A `DOCK_MANAGER` can reprint, mark missing, and mark found again, and does not get Assign, the cameras, or Bulk scan. An `ADMIN` does not work the dock desk. The page calls `POST /dock-tasks/barcode`, `POST /dock-tasks/scan`, `POST /dock-tasks/photo`, and `POST /dock-tasks/missing`. The rules are in [`scanning-flows.md` §12](./scanning-flows.md#12-dock-desk).
  - The Users screen (`/users`, `SYS_ADMIN` only) uses the four `/users` endpoints. The list (`GET /users`) filters by email and status, with the page in the URL; a row shows the name, email, roles, number of docks and status, and links to `/users/:id`. `/users/new` and `/users/:id` share one form: a single column, centred, with the full name, email, password (required when creating; when editing, empty keeps the password), the roles, the docks, and the status (editing only). Roles and docks are dropdowns that pick several values and show the choice as chips; the docks dropdown has a text search over the cross-docks that `GET /locations?type=CROSS_DOCK` returns (it reads the first 100). The docks field shows only for a user who holds `DOCK_MANAGER` or `DOCK_OPERATOR` and neither `SYS_ADMIN` nor `ADMIN`. The form asks for at least one role, and for a dock when one is needed, before it sends anything; the API repeats both checks. A `SYS_ADMIN` cannot lock themselves or remove their own `SYS_ADMIN`, and the form shows the API's message. Saving your own user also refreshes the session.
  - The item modal (one shared component, opened from any item code, with no URL of its own) shows one item's history: its status and place, the legs that carry it, and a timeline of what happened to it (scanned in and out, photographed, picked up, delivered, marked missing, found again). Item codes in the route detail, the booking detail and the dock work page open it. It calls `GET /dock-tasks/history?itemId=`; the events are read from the DockTasks and the store stops, not stored ([`scanning-flows.md` §12](./scanning-flows.md#12-dock-desk)). On the dock work page, a `SYS_ADMIN` or `DOCK_OPERATOR` can record a missing item as found with `POST /dock-tasks/found` ([`scanning-flows.md` §4.8](./scanning-flows.md#48-found-again-at-a-dock)).
- **State in the URL:** a list's filters and page are query parameters, e.g. `/shipments?status=CREATED&page=2`. Each change of the URL loads the list again, so reload and the back button keep the list. The page size is fixed at 20.
- **Loading, empty, error:** every page shows `Loading…`, then the data, a "No … found." line, or the error. The error text is the `message` from Nest's error body (validation messages joined with `;`), or "Cannot reach the API" when there is no response.
- **Styling:** `styles.css` is the only stylesheet; components have none. The `@schematics/angular:component` default in `angular.json` is `style: none`. The **soft look** (rounded corners, small type, compact rows, made for a phone) is a block at the end of `styles.css`, driven by the tokens `--radius`, `--radius-sm`, `--soft-line` and `--soft-head` in `:root`. A page opts in with `host: { class: 'soft' }`. The docks, locations, routes, shipments and booking-import pages use it, and the header bar is soft by itself; only the login page is left. Shared helpers: `.sub` (a small muted line under a value), `.nowrap`, `.actions` (a row of buttons), `.rows` / `.row` / `.editor` (the stacked rows and their inline form on the booking page), and `windowLabel()` in `shared/time-window.ts` for a time window on one line. When the login page has moved too, the class can become the default. A shipment code always opens the booking (`/shipments/:id`; a leg opens its root), a route number opens `/routes/:id`, and a store or dock name opens `/locations/:id`.
  - `:root` variables: text, muted, background, accent, and error colours, one spacing step, and one border.
  - No rounded corners, shadows or gradients.
  - Below 800px the header stacks, each filter fills the width, and a table row becomes a card (`data-label` on the cell). The dock work page keeps the scan stage full width and the bulk-scan bar at least 56px tall. Phone fields use 16px type so the browser does not zoom in on focus.
  - The accent marks only the active navigation item, the primary button, and the arrow between origin and destination in the shipments list.
- **Commands** (in `frontend/`): `npm start` (dev server on <http://localhost:4200>), `npm run build`, `npm test` (Vitest).
