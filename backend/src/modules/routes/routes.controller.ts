import {
  Body,
  Controller,
  Get,
  Param,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ErrorResponseDto } from '../../common/dto/error-response.dto';
import { UlidParamDto } from '../../common/dto/ulid-param.dto';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { Roles } from '../auth/roles.decorator';
import { UserRole } from '../users/enums/user-role.enum';
import { ListRoutesQueryDto } from './dto/list-routes-query.dto';
import { RoutePageResponse } from './dto/route-summary-response.dto';
import { RouteViewResponse } from './dto/route-view-response.dto';
import { UpdateRouteDto } from './dto/update-route.dto';
import type { AuthenticatedUser } from '../users/users.service';
import { RoutesService } from './routes.service';

@ApiTags('routes')
@Controller('routes')
export class RoutesController {
  constructor(private readonly routesService: RoutesService) {}

  @Get()
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'List routes',
    description:
      'Non-deleted routes, paged. Sorted by `appointment.from` ascending, then `id`. ' +
      'Filters: `status`, a case-insensitive part of `routeNumber`, and the stops: ' +
      '`stopLocationId` for the routes with a stop at a Location, `stopType` for the kind ' +
      'of that stop (`DROPOFF`: the routes that arrive at a dock, inbound; `PICKUP`: the ' +
      'routes that leave it, outbound). Each row lists its `stops` in order, with the ' +
      'status of the stop and the number of PENDING dock tasks of the route at its ' +
      'Location. A user who is not a SYS_ADMIN or ADMIN sees only the routes with a stop at ' +
      'one of their docks.',
  })
  @ApiOkResponse({ type: RoutePageResponse })
  @ApiUnauthorizedResponse({ type: ErrorResponseDto })
  @ApiBadRequestResponse({ type: ErrorResponseDto })
  findPage(
    @Query() query: ListRoutesQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<RoutePageResponse> {
    return this.routesService.findPage(query, user);
  }

  @Get(':id')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get one route with its stop locations and shipments',
    description:
      'The stops in order (with their status and `statusChangeLog`), the legs on the ' +
      'route, and `warnings` about timing between the legs of a booking.',
  })
  @ApiOkResponse({ type: RouteViewResponse })
  @ApiBadRequestResponse({ type: ErrorResponseDto })
  @ApiUnauthorizedResponse({ type: ErrorResponseDto })
  @ApiForbiddenResponse({
    type: ErrorResponseDto,
    description:
      'The caller is not a SYS_ADMIN or ADMIN and the route has no stop at one of their docks.',
  })
  @ApiNotFoundResponse({ type: ErrorResponseDto })
  findOne(
    @Param() { id }: UlidParamDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<RouteViewResponse> {
    return this.routesService.findView(id, user);
  }

  @Put(':id')
  @UseGuards(AuthGuard)
  @Roles(UserRole.SYS_ADMIN, UserRole.ADMIN, UserRole.DOCK_MANAGER)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Change a route: its legs, the order of its stops, failed stops',
    description:
      'Every field is optional and only what is sent changes; at least one is required. ' +
      '`addShipmentCodes` puts legs on the route by shipment code, checking only the state of each shipment (it exists, is a leg, is CREATED, has no dock task, no other leg of its booking is on the route), never its addresses; each leaves its current ' +
      'route at once (a route left without legs is soft-deleted, a stop left without a leg ' +
      'is removed). A missing PICKUP or DROPOFF stop is added; legs with the same pick or ' +
      'drop Location share a stop. `removeShipmentIds` takes legs off; each gets a route ' +
      'of its own again, but the route must keep at least one leg (to move its only leg, add it ' +
      'to another route instead). `stopOrder` is the full new order of the stops (`{ type, ' +
      'locationId }`); every leg must be picked up before it is dropped off. `failStops` ' +
      'marks stops `FAILED`; nothing else changes with it. Adding, removing and ordering ' +
      'need the route `PLANNED`, and legs with a dock task cannot move. Everything is ' +
      'checked before the first write. The answer is the route view with its `warnings`.',
  })
  @ApiOkResponse({ type: RouteViewResponse })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description:
      'Invalid `id` or body: nothing to change, a shipment both added and removed, a repeated stop, `stopOrder` that is not exactly the final stops, or an order that drops a leg before it is picked up.',
  })
  @ApiUnauthorizedResponse({ type: ErrorResponseDto })
  @ApiForbiddenResponse({
    type: ErrorResponseDto,
    description:
      'The caller is neither a SYS_ADMIN, an ADMIN nor a DOCK_MANAGER, or a DOCK_MANAGER whose docks are not a stop of the route.',
  })
  @ApiNotFoundResponse({
    type: ErrorResponseDto,
    description: 'No such route, shipment code, or stop to fail.',
  })
  @ApiConflictResponse({
    type: ErrorResponseDto,
    description:
      'The route is not `PLANNED`, a shipment to add is a booking or is not CREATED, is already on the route, has another leg of its booking on the route (or added with it), has a dock task or is on a route that is not `PLANNED`, a leg to remove is not on the route, the stops cannot be ordered so that each leg is picked up first, or a stop to fail is already `COMPLETED` or `FAILED`.',
  })
  update(
    @Param() { id }: UlidParamDto,
    @Body() body: UpdateRouteDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<RouteViewResponse> {
    return this.routesService.update(id, body, user);
  }
}
