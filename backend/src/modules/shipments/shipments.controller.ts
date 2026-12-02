import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  Query,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPayloadTooLargeResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ErrorResponseDto } from '../../common/dto/error-response.dto';
import { UlidParamDto } from '../../common/dto/ulid-param.dto';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { Roles } from '../auth/roles.decorator';
import { UpdateItemDto } from '../items/dto/update-item.dto';
import { UserRole } from '../users/enums/user-role.enum';
import type { AuthenticatedUser } from '../users/users.service';
import { BookingImportService } from './booking-import.service';
import { BOOKING_TEMPLATE_TYPE } from './booking-workbook';
import { CreateShipmentDto } from './dto/create-shipment.dto';
import { ListShipmentsQueryDto } from './dto/list-shipments-query.dto';
import { ShipmentItemParamDto } from './dto/shipment-item-param.dto';
import {
  BookShipmentResponse,
  ShipmentResponse,
  toBookShipmentResponse,
  toShipmentResponse,
} from './dto/shipment-response.dto';
import {
  ShipmentPageResponse,
  toShipmentPageResponse,
} from './dto/shipment-summary-response.dto';
import {
  ShipmentViewResponse,
  toShipmentViewResponse,
} from './dto/shipment-view-response.dto';
import { UpdateAppointmentsDto } from './dto/update-appointments.dto';
import { UpdateShipmentCustomerDto } from './dto/update-shipment-customer.dto';
import {
  BookingBatchResponse,
  BookingImportFormDto,
  BookingImportResponse,
  toBookingBatchResponse,
} from './dto/booking-batch-response.dto';
import { ShipmentEditsService } from './shipment-edits.service';
import { ShipmentsService } from './shipments.service';

/** A workbook of 200 rows is far smaller than this. */
const MAX_WORKBOOK_BYTES = 2 * 1024 * 1024;

interface UploadedWorkbook {
  buffer: Buffer;
}

@ApiTags('shipments')
@Controller('shipments')
export class ShipmentsController {
  constructor(
    private readonly shipmentsService: ShipmentsService,
    private readonly editsService: ShipmentEditsService,
    private readonly bookingImport: BookingImportService,
  ) {}

  @Post('book')
  @ApiOperation({
    summary:
      'Book a shipment: endpoints, items, cost, and routing in one operation',
    description:
      'Each endpoint is resolved to a STORE: a store with the same `name`, `contactName` and ' +
      '`address.postalCode` (ignoring case and extra whitespace) is reused, otherwise one is created. ' +
      'Every entry of `items` becomes a new Item at the pickup Location; existing Items are never ' +
      'reused. The shipment gets a generated `code` (`S-<nnnn>-MMYY`), the calculated `cost`, and ' +
      'status `CREATED`. Routing then inserts the cross-dock hubs into `deliveryInfos` when each ' +
      'province has exactly one ACTIVE cross-dock. The pickup and drop-off appointments are kept. ' +
      'Each hop then becomes its own child shipment, listed in `childrenIds`. ' +
      'Each child is placed on a route: a store and a dock get their own route, and two docks share ' +
      "that direction's morning or evening route. No dock task is created. " +
      'If routing cannot choose the hubs, those two delivery infos stay, `childrenIds` stays empty, ' +
      'and `routingStoppedReason` says why. A failed booking is undone; a routing miss, a failed ' +
      'child insert, or a failed route assignment is not.',
  })
  @ApiCreatedResponse({ type: BookShipmentResponse })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description:
      'Invalid body (e.g. no items); pickup and drop-off are the same Location; or an endpoint ' +
      'resolves to an INACTIVE Location.',
  })
  @ApiConflictResponse({
    type: ErrorResponseDto,
    description:
      'A unique value was taken by another request at the same time. Nothing was booked.',
  })
  @ApiServiceUnavailableResponse({
    type: ErrorResponseDto,
    description: 'Pricing rates (PRICING_* variables) are not configured.',
  })
  @ApiBearerAuth()
  @ApiUnauthorizedResponse({
    type: ErrorResponseDto,
    description: 'Missing or invalid token, or the user is no longer ACTIVE.',
  })
  @ApiForbiddenResponse({
    type: ErrorResponseDto,
    description: 'The caller is neither a SYS_ADMIN nor an ADMIN.',
  })
  @UseGuards(AuthGuard)
  @Roles(UserRole.SYS_ADMIN, UserRole.ADMIN)
  async create(@Body() dto: CreateShipmentDto): Promise<BookShipmentResponse> {
    const booked = await this.shipmentsService.create(dto);
    return toBookShipmentResponse(booked.shipment, booked.routingStoppedReason);
  }

  @Get('book/template')
  @ApiOperation({
    summary: 'Download the empty Bookings workbook',
    description:
      'Sheet Bookings. A1 is the text customerName, B1 is empty, row 2 is empty, ' +
      'and row 3 is the column headers. There are no data rows. The four appointment ' +
      'columns are stored as text.',
  })
  @ApiOkResponse({
    description: 'The .xlsx workbook.',
    content: {
      [BOOKING_TEMPLATE_TYPE]: {
        schema: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiBearerAuth()
  @ApiUnauthorizedResponse({ type: ErrorResponseDto })
  @ApiForbiddenResponse({
    type: ErrorResponseDto,
    description: 'The caller is neither a SYS_ADMIN nor an ADMIN.',
  })
  @UseGuards(AuthGuard)
  @Roles(UserRole.SYS_ADMIN, UserRole.ADMIN)
  async template(): Promise<StreamableFile> {
    return new StreamableFile(await this.bookingImport.template(), {
      type: BOOKING_TEMPLATE_TYPE,
      disposition: 'attachment; filename="bookings.xlsx"',
    });
  }

  @Post('book/import')
  @ApiOperation({
    summary: 'Book many one-item shipments from one Excel file',
    description:
      'Multipart field `file`. The customer is cell B1 and is used for every row. ' +
      'The whole file is checked first. A wrong sheet, a wrong header (including a ' +
      '`barcode` column), an empty B1, a missing or bad cell, or more than 200 data ' +
      'rows is 400 and names the cell or the row. Nothing is stored and nothing is ' +
      'published. When the file is valid, a broker that is down is 503 and stores ' +
      'nothing. Otherwise one booking_batches document is stored and one message per ' +
      'row is published. Each row is booked by bookRoot only. Planning follows ' +
      'shipment.booked.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: BookingImportFormDto })
  @ApiCreatedResponse({ type: BookingImportResponse })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description:
      'The file is missing or not an .xlsx workbook, or a cell or row is wrong. The message names it.',
  })
  @ApiPayloadTooLargeResponse({
    type: ErrorResponseDto,
    description: 'The file is larger than 2 MB.',
  })
  @ApiServiceUnavailableResponse({
    type: ErrorResponseDto,
    description: 'RabbitMQ is not connected. Nothing is stored.',
  })
  @ApiBearerAuth()
  @ApiUnauthorizedResponse({ type: ErrorResponseDto })
  @ApiForbiddenResponse({
    type: ErrorResponseDto,
    description: 'The caller is neither a SYS_ADMIN nor an ADMIN.',
  })
  @UseGuards(AuthGuard)
  @Roles(UserRole.SYS_ADMIN, UserRole.ADMIN)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_WORKBOOK_BYTES } }),
  )
  async import(
    @UploadedFile() file: UploadedWorkbook | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<BookingImportResponse> {
    if (!file?.buffer?.length) {
      throw new BadRequestException('The file is missing');
    }
    return { id: await this.bookingImport.import(file.buffer, user.id) };
  }

  @Get('book/imports/:id')
  @ApiOperation({
    summary: 'Get one booking batch',
    description:
      'The customer and one entry per data row. A row is PENDING, BOOKED (with the ' +
      'shipment code, planStatus and planError), or FAILED (with the booking error). ' +
      'The batch is FINISHED when every row is FAILED, or BOOKED with planStatus ' +
      'PLANNED or FAILED.',
  })
  @ApiOkResponse({ type: BookingBatchResponse })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description: '`id` is not a ULID.',
  })
  @ApiNotFoundResponse({
    type: ErrorResponseDto,
    description: 'No such booking batch.',
  })
  @ApiBearerAuth()
  @ApiUnauthorizedResponse({ type: ErrorResponseDto })
  @ApiForbiddenResponse({
    type: ErrorResponseDto,
    description: 'The caller is neither a SYS_ADMIN nor an ADMIN.',
  })
  @UseGuards(AuthGuard)
  @Roles(UserRole.SYS_ADMIN, UserRole.ADMIN)
  async findImport(
    @Param() params: UlidParamDto,
  ): Promise<BookingBatchResponse> {
    return toBookingBatchResponse(await this.bookingImport.findById(params.id));
  }

  @Get()
  @ApiOperation({
    summary: 'List non-deleted Shipments: filtered, sorted and paginated',
    description:
      'Root shipments (bookings) and segments (legs) are listed together; use `isRoot` or ' +
      '`parentId` to choose. All filters are optional and combined with AND. `code` and ' +
      '`customerName` match any part of the value, ignoring case. Default: newest first ' +
      '(`createdAt` descending), page 1 of 20. A page past the last one returns no `items`. ' +
      'Each row is a summary: the PICKUP and DROPOFF stores with their appointments, the ' +
      'items, and whether routing inserted a hub.',
  })
  @ApiOkResponse({ type: ShipmentPageResponse })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description:
      'Invalid query, e.g. an unknown `status` or `sortBy`, an `itemId` that is not a ULID, ' +
      '`limit` above 100, an unknown parameter, or `parentId` together with `isRoot=true`.',
  })
  async findAll(
    @Query() query: ListShipmentsQueryDto,
  ): Promise<ShipmentPageResponse> {
    return toShipmentPageResponse(
      await this.shipmentsService.findSummaryPage(query),
    );
  }

  // Declared before `GET :id`, so that `view` is never read as an id.
  @Get(':id/view')
  @ApiOperation({
    summary: 'Get one booking with its Locations, Items, legs and routes',
    description:
      '`id` must be a root shipment. `children` follow `childrenIds`, `items` follow ' +
      '`itemIds`, and `routes` are the non-deleted routes carrying one of the children.',
  })
  @ApiOkResponse({ type: ShipmentViewResponse })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description: '`id` is not a ULID.',
  })
  @ApiNotFoundResponse({
    type: ErrorResponseDto,
    description: 'No such booking: unknown, deleted, or a child shipment.',
  })
  async findView(@Param() params: UlidParamDto): Promise<ShipmentViewResponse> {
    return toShipmentViewResponse(
      await this.shipmentsService.findView(params.id),
    );
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get one Shipment by its ULID' })
  @ApiOkResponse({ type: ShipmentResponse })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description: '`id` is not a ULID.',
  })
  @ApiNotFoundResponse({
    type: ErrorResponseDto,
    description: 'No such Shipment, or it was deleted.',
  })
  async findOne(@Param() params: UlidParamDto): Promise<ShipmentResponse> {
    return toShipmentResponse(await this.shipmentsService.findById(params.id));
  }

  @Put(':id')
  @ApiOperation({
    summary: "Change a booking's customer name",
    description:
      'Only while the booking is `CREATED`. Children have no customer.',
  })
  @ApiOkResponse({ type: ShipmentResponse })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description: '`id` is not a ULID, or the customer name is empty.',
  })
  @ApiNotFoundResponse({
    type: ErrorResponseDto,
    description: 'No such booking: unknown, deleted, or a child shipment.',
  })
  @ApiConflictResponse({
    type: ErrorResponseDto,
    description: 'The booking is no longer `CREATED`.',
  })
  @ApiBearerAuth()
  @ApiUnauthorizedResponse({
    type: ErrorResponseDto,
    description: 'Missing or invalid token, or the user is no longer ACTIVE.',
  })
  @ApiForbiddenResponse({
    type: ErrorResponseDto,
    description: 'The caller is neither a SYS_ADMIN nor an ADMIN.',
  })
  @UseGuards(AuthGuard)
  @Roles(UserRole.SYS_ADMIN, UserRole.ADMIN)
  async updateCustomer(
    @Param() params: UlidParamDto,
    @Body() dto: UpdateShipmentCustomerDto,
  ): Promise<ShipmentResponse> {
    return toShipmentResponse(
      await this.editsService.updateCustomer(params.id, dto),
    );
  }

  @Put(':id/appointments')
  @ApiOperation({
    summary: "Change a booking's pickup and drop-off appointments",
    description:
      'Only while the booking is `CREATED`. Both windows are required: `from` before `to`, ' +
      'and the pickup ends no later than the drop-off starts. The pickup window is written ' +
      'to the root PICKUP point and to point 1 of the leg starting at that store; the ' +
      'drop-off window to the root DROPOFF point and to point 2 of the leg ending there. ' +
      "Those legs' dedicated routes and their store stops get the same window. A dock–dock " +
      'route keeps its slot window.',
  })
  @ApiOkResponse({ type: ShipmentViewResponse })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description: 'Invalid `id` or body, or windows in the wrong order.',
  })
  @ApiNotFoundResponse({
    type: ErrorResponseDto,
    description: 'No such booking: unknown, deleted, or a child shipment.',
  })
  @ApiConflictResponse({
    type: ErrorResponseDto,
    description: 'The booking is no longer `CREATED`.',
  })
  @ApiBearerAuth()
  @ApiUnauthorizedResponse({
    type: ErrorResponseDto,
    description: 'Missing or invalid token, or the user is no longer ACTIVE.',
  })
  @ApiForbiddenResponse({
    type: ErrorResponseDto,
    description: 'The caller is neither a SYS_ADMIN nor an ADMIN.',
  })
  @UseGuards(AuthGuard)
  @Roles(UserRole.SYS_ADMIN, UserRole.ADMIN)
  async updateAppointments(
    @Param() params: UlidParamDto,
    @Body() dto: UpdateAppointmentsDto,
  ): Promise<ShipmentViewResponse> {
    return toShipmentViewResponse(
      await this.editsService.updateAppointments(params.id, dto),
    );
  }

  @Put(':id/items/:itemId')
  @ApiOperation({
    summary: 'Correct one booked item',
    description:
      'Only while the booking is `CREATED`. Fields that are not sent keep their value; ' +
      '`description: null` removes it. The booking cost is recalculated from all its items, ' +
      "and the item's rows in the route snapshots get the new description, unit and weight.",
  })
  @ApiOkResponse({ type: ShipmentViewResponse })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description:
      'Invalid ids or body, e.g. a weight without `weightUnit` or a `barcode`.',
  })
  @ApiNotFoundResponse({
    type: ErrorResponseDto,
    description: 'No such booking, or the item is not on it.',
  })
  @ApiConflictResponse({
    type: ErrorResponseDto,
    description: 'The booking is no longer `CREATED`.',
  })
  @ApiServiceUnavailableResponse({
    type: ErrorResponseDto,
    description: 'Pricing rates (PRICING_* variables) are not configured.',
  })
  @ApiBearerAuth()
  @ApiUnauthorizedResponse({
    type: ErrorResponseDto,
    description: 'Missing or invalid token, or the user is no longer ACTIVE.',
  })
  @ApiForbiddenResponse({
    type: ErrorResponseDto,
    description: 'The caller is neither a SYS_ADMIN nor an ADMIN.',
  })
  @UseGuards(AuthGuard)
  @Roles(UserRole.SYS_ADMIN, UserRole.ADMIN)
  async updateItem(
    @Param() params: ShipmentItemParamDto,
    @Body() dto: UpdateItemDto,
  ): Promise<ShipmentViewResponse> {
    return toShipmentViewResponse(
      await this.editsService.updateItem(params.id, params.itemId, dto),
    );
  }
}
