import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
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
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { Roles } from '../auth/roles.decorator';
import { UserRole } from '../users/enums/user-role.enum';
import type { AuthenticatedUser } from '../users/users.service';
import { DockTasksService } from './dock-tasks.service';
import { AssignBarcodeDto } from './dto/assign-barcode.dto';
import {
  BarcodeResponse,
  DockActionResponse,
  DockTaskRowResponse,
  toDockActionResponse,
  toDockTaskRowResponse,
} from './dto/dock-task-response.dto';
import { ListDockTasksQueryDto } from './dto/list-dock-tasks-query.dto';
import { MarkMissingDto } from './dto/mark-missing.dto';
import { PhotoDto, PhotoFormDto } from './dto/photo.dto';
import type { UploadedPhoto } from './dto/photo.dto';
import { RouteActionDto } from './dto/route-action.dto';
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
  constructor(private readonly dockTasksService: DockTasksService) {}

  @Post('pickup')
  @Roles(UserRole.SYS_ADMIN, UserRole.DOCK_MANAGER)
  @ApiOperation({
    summary: 'Confirm pickup at the store for a whole store–dock route',
    description:
      'Leaving the store is not a scan, so no task is written for it. For every expected ' +
      'item still CREATED, the scan-in and photo tasks at the dock are created (returned in ' +
      '`pendingTasks`) and one `dock.item.handled` message is published. The consumer then ' +
      'makes the item IN_TRANSIT and updates the route and the shipments.',
  })
  @ApiCreatedResponse({ type: DockActionResponse, description: ACTION_RESULT })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description: '`routeId` is not a ULID.',
  })
  @ApiUnauthorizedResponse(UNAUTHORIZED)
  @ApiForbiddenResponse({
    type: ErrorResponseDto,
    description: 'The caller is neither a SYS_ADMIN nor a DOCK_MANAGER.',
  })
  @ApiNotFoundResponse({
    type: ErrorResponseDto,
    description: 'No such route.',
  })
  @ApiConflictResponse({
    type: ErrorResponseDto,
    description:
      'The route is not PLANNED, does not start at a store, or has no item left to pick up.',
  })
  @ApiServiceUnavailableResponse(NOT_PUBLISHED)
  async confirmPickup(
    @Body() dto: RouteActionDto,
  ): Promise<DockActionResponse> {
    return toDockActionResponse(await this.dockTasksService.confirmPickup(dto));
  }

  @Post('barcode')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SYS_ADMIN, UserRole.DOCK_OPERATOR)
  @ApiOperation({
    summary: 'Assign a barcode at the first inbound',
    description:
      'The task must be a PENDING SCAN_INBOUND. If its item has no barcode, one ' +
      '`B-<nnnn>-<MMYY>` is saved on the Item and copied onto every non-deleted route ' +
      'snapshot row for that item. If it already has one, that value is returned and ' +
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
    description: 'The caller is neither a SYS_ADMIN nor a DOCK_OPERATOR.',
  })
  @ApiNotFoundResponse({
    type: ErrorResponseDto,
    description:
      'No PENDING SCAN_INBOUND task with this id. Nothing was written.',
  })
  @ApiConflictResponse({
    type: ErrorResponseDto,
    description:
      'The generated barcode is already registered. The item stays without one.',
  })
  async assignBarcode(@Body() dto: AssignBarcodeDto): Promise<BarcodeResponse> {
    return { barcode: await this.dockTasksService.assignBarcode(dto) };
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
    description: 'The caller is neither a SYS_ADMIN nor a DOCK_OPERATOR.',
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
      'The task must be a PHOTO. The file is stored under `POD_DIR`, the task ' +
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
    description: 'The caller is neither a SYS_ADMIN nor a DOCK_OPERATOR.',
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

  @Post('missing')
  @Roles(UserRole.SYS_ADMIN, UserRole.DOCK_MANAGER, UserRole.DOCK_OPERATOR)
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
      'The caller is not a SYS_ADMIN, a DOCK_MANAGER, or a DOCK_OPERATOR.',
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

  @Post('delivery')
  @Roles(UserRole.SYS_ADMIN, UserRole.DOCK_MANAGER)
  @ApiOperation({
    summary: 'Confirm delivery at the store for a whole dock–store route',
    description:
      'Every expected item must already be IN_TRANSIT on this leg (scanned out of the last ' +
      'dock). No task is written; one `dock.item.handled` message is published per item and ' +
      'the consumer makes it DELIVERED there.',
  })
  @ApiCreatedResponse({ type: DockActionResponse, description: ACTION_RESULT })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description: '`routeId` is not a ULID.',
  })
  @ApiUnauthorizedResponse(UNAUTHORIZED)
  @ApiForbiddenResponse({
    type: ErrorResponseDto,
    description: 'The caller is neither a SYS_ADMIN nor a DOCK_MANAGER.',
  })
  @ApiNotFoundResponse({
    type: ErrorResponseDto,
    description: 'No such route.',
  })
  @ApiConflictResponse({
    type: ErrorResponseDto,
    description:
      'The route does not end at a store, or an expected item is not IN_TRANSIT on it yet.',
  })
  @ApiServiceUnavailableResponse(NOT_PUBLISHED)
  async confirmDelivery(
    @Body() dto: RouteActionDto,
  ): Promise<DockActionResponse> {
    return toDockActionResponse(
      await this.dockTasksService.confirmDelivery(dto),
    );
  }

  @Get()
  @Roles(UserRole.SYS_ADMIN, UserRole.DOCK_MANAGER, UserRole.DOCK_OPERATOR)
  @ApiOperation({
    summary: 'List the dock tasks of one route at one Location',
    description:
      'Non-deleted tasks with the given status (default PENDING), oldest first. Each row ' +
      'adds the route snapshot (`itemCode`, `barcode`, `description`, `itemUnit`, `weight`, ' +
      '`weightUnit`) and the shipment code. A scan task and its PHOTO task of the same ' +
      'item are two rows.',
  })
  @ApiOkResponse({ type: [DockTaskRowResponse] })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description:
      '`locationId` or `routeId` is missing or not a ULID, or `status` is unknown.',
  })
  @ApiUnauthorizedResponse(UNAUTHORIZED)
  @ApiForbiddenResponse({
    type: ErrorResponseDto,
    description:
      'The caller is not a SYS_ADMIN, a DOCK_MANAGER or a DOCK_OPERATOR.',
  })
  @ApiNotFoundResponse({
    type: ErrorResponseDto,
    description: 'No such route.',
  })
  async findTasks(
    @Query() query: ListDockTasksQueryDto,
  ): Promise<DockTaskRowResponse[]> {
    const rows = await this.dockTasksService.findTasks(query);
    return rows.map((row) => toDockTaskRowResponse(row));
  }
}
