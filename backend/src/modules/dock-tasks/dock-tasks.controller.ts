import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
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
  ApiProduces,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ErrorResponseDto } from '../../common/dto/error-response.dto';
import { UlidParamDto } from '../../common/dto/ulid-param.dto';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { Roles } from '../auth/roles.decorator';
import { UserRole } from '../users/enums/user-role.enum';
import type { AuthenticatedUser } from '../users/users.service';
import { DockTasksService } from './dock-tasks.service';
import { ItemHistoryService } from './item-history.service';
import { AssignBarcodeDto } from './dto/assign-barcode.dto';
import {
  BarcodeResponse,
  DockActionResponse,
  DockTaskRowResponse,
  toDockActionResponse,
  toDockTaskRowResponse,
} from './dto/dock-task-response.dto';
import { DockStatsQueryDto } from './dto/dock-stats-query.dto';
import { DockStatsResponse } from './dto/dock-stats-response.dto';
import { ItemHistoryQueryDto } from './dto/item-history-query.dto';
import { ItemHistoryResponse } from './dto/item-history-response.dto';
import { ListDockTasksQueryDto } from './dto/list-dock-tasks-query.dto';
import { FoundItemDto } from './dto/found-item.dto';
import { MarkMissingDto } from './dto/mark-missing.dto';
import { PhotoDto, PhotoFormDto } from './dto/photo.dto';
import type { UploadedPhoto } from './dto/photo.dto';
import { ConfirmStopDto } from './dto/confirm-stop.dto';
import { ScanDto } from './dto/scan.dto';

/** Largest accepted photo: 10 MB. */
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

const UNAUTHORIZED = {
  type: ErrorResponseDto,
  description: 'Missing or invalid token, or the user is no longer ACTIVE.',
};
const NOT_PUBLISHED = {
  type: ErrorResponseDto,
  description:
    'RABBITMQ_URL is not set, or RabbitMQ is not reachable. Nothing was written.',
};
const ACTION_RESULT =
  'The tasks this call completed, and the scan and photo tasks it created for the next ' +
  'step (after a pickup, and after the second task of a scan and photo pair). The item, the ' +
  'route and the shipments are updated by a consumer afterwards, so they may lag behind this answer.';

@ApiTags('dock-tasks')
@ApiBearerAuth()
@Controller('dock-tasks')
@UseGuards(AuthGuard)
export class DockTasksController {
  constructor(
    private readonly dockTasksService: DockTasksService,
    private readonly itemHistoryService: ItemHistoryService,
  ) {}

  @Post('confirm')
  @Roles(UserRole.SYS_ADMIN, UserRole.ADMIN)
  @ApiOperation({
    summary: 'Confirm the pickup or the delivery at a store stop of a route',
    description:
      'The body names the stop: `routeId`, `locationId` (a store) and `type`. A PICKUP ' +
      'stop at a store is picked up; a DROPOFF stop at a store is delivered. Neither is a ' +
      'scan, so no task is written for it. **Pickup**: for every expected item of the ' +
      "stop's legs still CREATED, the scan-in and photo tasks at the next dock are created " +
      '(returned in `pendingTasks`). **Delivery**: every expected item of the stop must ' +
      'already be IN_TRANSIT on its leg (scanned out of the last dock). Either way one ' +
      '`dock.item.handled` message is published per item, and the consumer updates the ' +
      'item, the route and the shipments.',
  })
  @ApiCreatedResponse({ type: DockActionResponse, description: ACTION_RESULT })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description:
      '`routeId` or `locationId` is not a ULID, or `type` is not PICKUP or DROPOFF.',
  })
  @ApiUnauthorizedResponse(UNAUTHORIZED)
  @ApiForbiddenResponse({
    type: ErrorResponseDto,
    description: 'The caller is neither a SYS_ADMIN nor an ADMIN.',
  })
  @ApiNotFoundResponse({
    type: ErrorResponseDto,
    description: 'No such route, or the route has no such stop.',
  })
  @ApiConflictResponse({
    type: ErrorResponseDto,
    description:
      'The stop is not at a store; a pickup stop has no item left to pick up; or a delivery ' +
      'stop has an item that is not IN_TRANSIT on its leg yet.',
  })
  @ApiServiceUnavailableResponse(NOT_PUBLISHED)
  async confirm(@Body() dto: ConfirmStopDto): Promise<DockActionResponse> {
    return toDockActionResponse(await this.dockTasksService.confirm(dto));
  }

  @Post('barcode')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SYS_ADMIN, UserRole.DOCK_OPERATOR)
  @ApiOperation({
    summary: 'Assign a barcode at the first scan of an item',
    description:
      'The task must be a PENDING SCAN_INBOUND or SCAN_OUTBOUND (an item found again after it was missing on arrival never had an inbound). If its item has no barcode, one ' +
      '`B-<nnnn>-<MMYY>` is saved on the Item. If it already has one, that value is returned and ' +
      'nothing is written. The call does not scan, does not complete a task, and does not publish.',
  })
  @ApiOkResponse({ type: BarcodeResponse })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description: '`taskId` is not a ULID, or the body has another field.',
  })
  @ApiUnauthorizedResponse(UNAUTHORIZED)
  @ApiForbiddenResponse({
    type: ErrorResponseDto,
    description:
      'The caller is neither a SYS_ADMIN nor a DOCK_OPERATOR, or the task is at a dock that is not one of theirs.',
  })
  @ApiNotFoundResponse({
    type: ErrorResponseDto,
    description: 'No PENDING scan task with this id. Nothing was written.',
  })
  @ApiConflictResponse({
    type: ErrorResponseDto,
    description:
      'The generated barcode is already registered. The item stays without one.',
  })
  async assignBarcode(
    @Body() dto: AssignBarcodeDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<BarcodeResponse> {
    return { barcode: await this.dockTasksService.assignBarcode(dto, user) };
  }

  @Post('scan')
  @Roles(UserRole.SYS_ADMIN, UserRole.DOCK_OPERATOR)
  @ApiOperation({
    summary: 'Complete a scan task with its barcode',
    description:
      'The task must be a SCAN_INBOUND or SCAN_OUTBOUND, and the barcode must be ' +
      "the barcode of that task's own item. The task becomes COMPLETED. When the PHOTO task " +
      'of the same item, route and Location is COMPLETED too (either order), the next scan ' +
      'and photo tasks are created and `dock.item.handled` is published; otherwise nothing ' +
      'else happens. Repeating the scan of a COMPLETED task only checks the pair again.',
  })
  @ApiCreatedResponse({ type: DockActionResponse, description: ACTION_RESULT })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description:
      '`taskId` is not a ULID, the barcode is empty, or the body has another field.',
  })
  @ApiUnauthorizedResponse(UNAUTHORIZED)
  @ApiForbiddenResponse({
    type: ErrorResponseDto,
    description:
      'The caller is neither a SYS_ADMIN nor a DOCK_OPERATOR, or the task is at a dock that is not one of theirs.',
  })
  @ApiNotFoundResponse({
    type: ErrorResponseDto,
    description:
      'No SCAN_INBOUND or SCAN_OUTBOUND task with this id, or its item has no barcode yet. Nothing was written.',
  })
  @ApiConflictResponse({
    type: ErrorResponseDto,
    description:
      "The barcode is not the one of the task's item, or the item was marked missing.",
  })
  @ApiServiceUnavailableResponse(NOT_PUBLISHED)
  async scan(
    @Body() dto: ScanDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<DockActionResponse> {
    return toDockActionResponse(await this.dockTasksService.scan(dto, user));
  }

  @Post('photo')
  @Roles(UserRole.SYS_ADMIN, UserRole.DOCK_OPERATOR)
  @UseInterceptors(
    FileInterceptor('photo', { limits: { fileSize: MAX_PHOTO_BYTES } }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: PhotoFormDto })
  @ApiOperation({
    summary: 'Complete a photo task with its picture',
    description:
      'The task must be a PHOTO. The file is stored under `POD_DIR/<locationId>/<yyyy-MM>/<dd>/` (UTC day), the task ' +
      'becomes COMPLETED. When the scan task of the same item, route and Location is ' +
      'COMPLETED too (either order), the next scan and photo tasks are created and ' +
      '`dock.item.handled` is published; otherwise nothing else happens. Repeating the ' +
      'photo of a COMPLETED task stores no second file and only checks the pair again.',
  })
  @ApiCreatedResponse({ type: DockActionResponse, description: ACTION_RESULT })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description:
      '`taskId` is not a ULID, or the photo is missing or not an image/jpeg or image/png file.',
  })
  @ApiUnauthorizedResponse(UNAUTHORIZED)
  @ApiForbiddenResponse({
    type: ErrorResponseDto,
    description:
      'The caller is neither a SYS_ADMIN nor a DOCK_OPERATOR, or the task is at a dock that is not one of theirs.',
  })
  @ApiNotFoundResponse({
    type: ErrorResponseDto,
    description: 'No PHOTO task with this id.',
  })
  @ApiPayloadTooLargeResponse({
    type: ErrorResponseDto,
    description: 'The photo is larger than 10 MB.',
  })
  @ApiServiceUnavailableResponse(NOT_PUBLISHED)
  async addPhoto(
    @Body() dto: PhotoDto,
    @UploadedFile() photo: UploadedPhoto | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<DockActionResponse> {
    return toDockActionResponse(
      await this.dockTasksService.addPhoto(dto, photo, user),
    );
  }

  @Get(':id/photo')
  @Roles(
    UserRole.SYS_ADMIN,
    UserRole.ADMIN,
    UserRole.DOCK_MANAGER,
    UserRole.DOCK_OPERATOR,
  )
  @ApiOperation({
    summary: 'The picture of a completed photo task',
    description:
      'Returns the stored JPEG or PNG. A DOCK_MANAGER or DOCK_OPERATOR sees only the photos ' +
      'of their own docks. Files are kept under `POD_DIR/<locationId>/<yyyy-MM>/<dd>/`.',
  })
  @ApiProduces('image/jpeg', 'image/png')
  @ApiOkResponse({ description: 'The image file.' })
  @ApiUnauthorizedResponse(UNAUTHORIZED)
  @ApiForbiddenResponse({
    type: ErrorResponseDto,
    description: 'The task is at a dock that is not one of the caller’s.',
  })
  @ApiNotFoundResponse({
    type: ErrorResponseDto,
    description:
      'No PHOTO task with this id, or it is not COMPLETED, or its file is missing.',
  })
  async photo(
    @Param() params: UlidParamDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<StreamableFile> {
    const { content, contentType } = await this.dockTasksService.readPhoto(
      params.id,
      user,
    );
    return new StreamableFile(content, { type: contentType });
  }

  @Post('missing')
  @Roles(
    UserRole.SYS_ADMIN,

    UserRole.DOCK_MANAGER,
    UserRole.DOCK_OPERATOR,
  )
  @ApiOperation({
    summary: 'Mark one expected item missing at a stop of a route',
    description:
      'Completes the open scan and photo tasks of the item there, if any, and writes a ' +
      'COMPLETED EXCEPTION task (`errorCode: MISSING`, `errorMessage` the note). The item ' +
      'becomes EXCEPTION and is no longer expected. Publishes `dock.item.handled` with ' +
      'action MISSING.',
  })
  @ApiCreatedResponse({ type: DockActionResponse, description: ACTION_RESULT })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description: 'An id is not a ULID, or the note is empty.',
  })
  @ApiUnauthorizedResponse(UNAUTHORIZED)
  @ApiForbiddenResponse({
    type: ErrorResponseDto,
    description:
      'The caller is not a SYS_ADMIN, a DOCK_MANAGER, or a DOCK_OPERATOR, or the Location is not one of their docks.',
  })
  @ApiNotFoundResponse({
    type: ErrorResponseDto,
    description:
      'No such route, the Location is not one of its stops, or the item is not on it.',
  })
  @ApiConflictResponse({
    type: ErrorResponseDto,
    description: 'The item is already EXCEPTION or DELIVERED.',
  })
  @ApiServiceUnavailableResponse(NOT_PUBLISHED)
  async markMissing(
    @Body() dto: MarkMissingDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<DockActionResponse> {
    return toDockActionResponse(
      await this.dockTasksService.markMissing(dto, user),
    );
  }

  @Post('found')
  @Roles(
    UserRole.SYS_ADMIN,

    UserRole.DOCK_MANAGER,
    UserRole.DOCK_OPERATOR,
  )
  @ApiOperation({
    summary: 'An item marked missing at a dock is found again',
    description:
      'The item must be EXCEPTION and have a missing task at that stop of the route. The ' +
      'missing task is resolved (`metadata.foundAt`), the item goes back to AT_DOCK at the ' +
      'dock and its scan and photo tasks are made again: when it was missing on arrival, ' +
      'the scan-out pair of the next leg; when it was missing as it was about to leave, a ' +
      'new scan-out pair of the same leg. Publishes `dock.item.handled` with action FOUND. ' +
      'A repeated request after a `503` only publishes again.',
  })
  @ApiCreatedResponse({ type: DockActionResponse, description: ACTION_RESULT })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description: 'An id is not a ULID, or the note is too long.',
  })
  @ApiUnauthorizedResponse(UNAUTHORIZED)
  @ApiForbiddenResponse({
    type: ErrorResponseDto,
    description:
      'The caller is not a SYS_ADMIN, a DOCK_MANAGER, or a DOCK_OPERATOR, or the Location is not one of their docks.',
  })
  @ApiNotFoundResponse({
    type: ErrorResponseDto,
    description:
      'No such route, the Location is not one of its stops, the item is not on it, or it was not marked missing there.',
  })
  @ApiConflictResponse({
    type: ErrorResponseDto,
    description: 'The Location is not a dock, or the item is not EXCEPTION.',
  })
  @ApiServiceUnavailableResponse(NOT_PUBLISHED)
  async found(
    @Body() dto: FoundItemDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<DockActionResponse> {
    return toDockActionResponse(await this.dockTasksService.found(dto, user));
  }

  @Get()
  @Roles(
    UserRole.SYS_ADMIN,
    UserRole.ADMIN,
    UserRole.DOCK_MANAGER,
    UserRole.DOCK_OPERATOR,
  )
  @ApiOperation({
    summary: 'List the dock tasks of one route at one Location',
    description:
      'Every non-deleted task, PENDING and COMPLETED, oldest first. Each row adds the ' +
      "item's data (`itemCode`, `barcode`, `description`, `itemUnit`, `weight`, " +
      '`weightUnit`) and the shipment code. A scan task and its PHOTO task of the same ' +
      'item are two rows.',
  })
  @ApiOkResponse({ type: [DockTaskRowResponse] })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description: '`locationId` or `routeId` is missing or not a ULID.',
  })
  @ApiUnauthorizedResponse(UNAUTHORIZED)
  @ApiForbiddenResponse({
    type: ErrorResponseDto,
    description:
      'The caller is not a SYS_ADMIN, an ADMIN, a DOCK_MANAGER or a DOCK_OPERATOR, or `locationId` is not one of their docks.',
  })
  @ApiNotFoundResponse({
    type: ErrorResponseDto,
    description: 'No such route, or the route has no such stop.',
  })
  async findTasks(
    @Query() query: ListDockTasksQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<DockTaskRowResponse[]> {
    const rows = await this.dockTasksService.findTasks(query, user);
    return rows.map((row) => toDockTaskRowResponse(row));
  }

  @Get('stats')
  @Roles(UserRole.SYS_ADMIN, UserRole.ADMIN, UserRole.DOCK_MANAGER)
  @ApiOperation({
    summary: 'The numbers of one dock',
    description:
      'Over the last `days` UTC days (default 14, at most 90, today included): the items ' +
      "scanned in and out per day (zeros included), the minutes the dock's stops were " +
      'worked on (PROCESSING to COMPLETED, average and longest), and the items lost there ' +
      '(missing, found again, still missing now). A DOCK_MANAGER sees only their own docks.',
  })
  @ApiOkResponse({ type: DockStatsResponse })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description:
      '`locationId` is missing or not a ULID, or `days` is not 1 to 90.',
  })
  @ApiUnauthorizedResponse(UNAUTHORIZED)
  @ApiForbiddenResponse({
    type: ErrorResponseDto,
    description:
      'The caller is not a SYS_ADMIN, an ADMIN or a DOCK_MANAGER, or `locationId` is not one of their docks.',
  })
  stats(
    @Query() query: DockStatsQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<DockStatsResponse> {
    return this.dockTasksService.stats(query, user);
  }

  @Get('history')
  @Roles(
    UserRole.SYS_ADMIN,
    UserRole.ADMIN,
    UserRole.DOCK_MANAGER,
    UserRole.DOCK_OPERATOR,
  )
  @ApiOperation({
    summary: 'The history of one item',
    description:
      'The item, the legs that carry it, and what happened to it, oldest first: pickup ' +
      'and delivery at a store (read from the completed stop), scan in, scan out and photo ' +
      'at a dock, missing and found again. A pair closed by "mark missing" is not an event.',
  })
  @ApiOkResponse({ type: ItemHistoryResponse })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description: '`itemId` is missing or not a ULID.',
  })
  @ApiUnauthorizedResponse(UNAUTHORIZED)
  @ApiForbiddenResponse({
    type: ErrorResponseDto,
    description:
      'The caller is not a SYS_ADMIN, an ADMIN, a DOCK_MANAGER or a DOCK_OPERATOR, or the item has no dock task at one of their docks.',
  })
  @ApiNotFoundResponse({
    type: ErrorResponseDto,
    description: 'No such item.',
  })
  findHistory(
    @Query() query: ItemHistoryQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ItemHistoryResponse> {
    return this.itemHistoryService.find(query, user);
  }
}
