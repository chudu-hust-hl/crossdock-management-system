import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ErrorResponseDto } from '../../common/dto/error-response.dto';
import { toUserResponse, UserResponse } from '../users/dto/user-response.dto';
import type { AuthenticatedUser } from '../users/users.service';
import { AuthGuard } from './auth.guard';
import { CurrentUser } from './current-user.decorator';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { LoginResponse, toLoginResponse } from './dto/login-response.dto';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Log in with email and password and receive a bearer token',
    description:
      'The email is compared ignoring case. The token expires after 8 hours. ' +
      'There is no registration: a SYS_ADMIN creates users.',
  })
  @ApiOkResponse({ type: LoginResponse })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description: 'Missing or empty `email` or `password`.',
  })
  @ApiUnauthorizedResponse({
    type: ErrorResponseDto,
    description:
      'Unknown email, wrong password, or a user that is INACTIVE, LOCKED or deleted. ' +
      'The message is always "Invalid email or password."',
  })
  async login(@Body() dto: LoginDto): Promise<LoginResponse> {
    const { accessToken, user } = await this.authService.login(dto);
    return toLoginResponse(accessToken, user);
  }

  @Get('me')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'The logged-in user, read fresh from the database',
    description:
      'Any logged-in user. The roles and docks may have changed since login, so a ' +
      'client calls this when it starts.',
  })
  @ApiOkResponse({ type: UserResponse })
  @ApiUnauthorizedResponse({
    type: ErrorResponseDto,
    description: 'Missing or invalid token, or the user is no longer ACTIVE.',
  })
  async me(@CurrentUser() user: AuthenticatedUser): Promise<UserResponse> {
    return toUserResponse(await this.authService.me(user.id));
  }
}
