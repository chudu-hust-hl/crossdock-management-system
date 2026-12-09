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
import { Roles } from '../auth/roles.decorator';
import { UserRole } from '../users/enums/user-role.enum';
import { ListRouteCandidatesQueryDto } from './dto/list-route-candidates-query.dto';
import { ListRoutesQueryDto } from './dto/list-routes-query.dto';
import { RouteCandidateResponse } from './dto/route-candidate-response.dto';
import { RoutePageResponse } from './dto/route-summary-response.dto';
import { RouteViewResponse } from './dto/route-view-response.dto';
import { UpdateRouteDto } from './dto/update-route.dto';
import { RoutesService } from './routes.service';

@ApiTags('routes')
@Controller('routes')
export class RoutesController {
  constructor(private readonly routesService: RoutesService) {}

  @Get()
  @ApiOperation({
    summary: 'List routes',
    description:
      'Non-deleted routes, paged. Sorted by `appointment.from` ascending, then `id`. ' +
      'Filters: `status`, a case-insensitive part of `routeNumber`, and the stops: ' +
      '`stopLocationId` for the routes with a stop at a Location, `stopType` for the kind ' +
      'of that stop (`DROPOFF`: the routes that arrive at a dock, inbound; `PICKUP`: the ' +
      'routes that leave it, outbound). Each row lists its `stops` in order, with the ' +
      'status of the stop and the number of PENDING dock tasks of the route at its ' +
      'Location.',
  })
  @ApiOkResponse({ type: RoutePageResponse })
  @ApiBadRequestResponse({ type: ErrorResponseDto })
  findPage(@Query() query: ListRoutesQueryDto): Promise<RoutePageResponse> {
    return this.routesService.findPage(query);
  }

  @Get(':id/candidates')
  @ApiOperation({
    summary: 'List the legs that can be put on this route',
    description:
      'CREATED, non-deleted legs (child shipments) that are not on this route, whose ' +
      'booking has no leg on it, that have no dock task, and that are not on a route that ' +
      'has left `PLANNED`. Any two Locations are allowed. Filter with `fromLocationId` and ' +
      "`toLocationId` (the leg's first and second point). At most 200, by code. An empty " +
      'list is `200`.',
  })
  @ApiOkResponse({ type: [RouteCandidateResponse] })
  @ApiBadRequestResponse({ type: ErrorResponseDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto })
  findCandidates(
    @Param() { id }: UlidParamDto,
    @Query() query: ListRouteCandidatesQueryDto,
  ): Promise<RouteCandidateResponse[]> {
    return this.routesService.findCandidates(id, query);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get one route with its stop locations and shipments',
    description:
      'The stops in order (with their status and `statusChangeLog`), the legs on the ' +
      'route, and `warnings` about timing between the legs of a booking.',
  })
  @ApiOkResponse({ type: RouteViewResponse })
  @ApiBadRequestResponse({ type: ErrorResponseDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto })
  findOne(@Param() { id }: UlidParamDto): Promise<RouteViewResponse> {
    return this.routesService.findView(id);
  }

  @Put(':id')
  @UseGuards(AuthGuard)
  @Roles(UserRole.SYS_ADMIN, UserRole.DOCK_MANAGER)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Change a route: its legs, the order of its stops, failed stops',
    description:
      'Every field is optional and only what is sent changes; at least one is required. ' +
      '`addShipmentIds` puts CREATED legs on the route and takes each from its current ' +
      'route at once (a route left without legs is soft-deleted, a stop left without a leg ' +
      'is removed). A missing PICKUP or DROPOFF stop is added; legs with the same pick or ' +
      'drop Location share a stop. `removeShipmentIds` takes legs off; each gets a route ' +
      'of its own again. `stopOrder` is the full new order of the stops (`{ type, ' +
      'locationId }`); every leg must be picked up before it is dropped off. `failStops` ' +
      'marks stops `FAILED`; nothing else changes with it. Adding, removing and ordering ' +
      'need the route `PLANNED`, and legs with a dock task cannot move. Everything is ' +
      'checked before the first write. The answer is the route view with its `warnings`.',
  })
  @ApiOkResponse({ type: RouteViewResponse })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description:
      'Invalid `id` or body: nothing to change, an id in both lists, a repeated stop, `stopOrder` that is not exactly the final stops, or an order that drops a leg before it is picked up.',
  })
  @ApiUnauthorizedResponse({ type: ErrorResponseDto })
  @ApiForbiddenResponse({ type: ErrorResponseDto })
  @ApiNotFoundResponse({
    type: ErrorResponseDto,
    description: 'No such route, leg, or stop to fail.',
  })
  @ApiConflictResponse({
    type: ErrorResponseDto,
    description:
      'The route is not `PLANNED`, a leg is not a CREATED child, is already on the route, has a dock task, is on a route that is not `PLANNED`, would be a second leg of one booking on the route, a leg to remove is not on the route, the stops cannot be ordered so that each leg is picked up first, or a stop to fail is already `COMPLETED` or `FAILED`.',
  })
  update(
    @Param() { id }: UlidParamDto,
    @Body() body: UpdateRouteDto,
  ): Promise<RouteViewResponse> {
    return this.routesService.update(id, body);
  }
}
