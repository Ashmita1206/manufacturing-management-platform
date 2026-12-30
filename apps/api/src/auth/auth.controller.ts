import { Body, Controller, Get, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../common/guards/auth.guard';
import { CredentialsDto, RefreshDto } from './auth.dto';
import { AuthService } from './auth.service';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('register')
  register(@Body() b: CredentialsDto) {
    return this.auth.register(b.email, b.password);
  }

  @Post('login')
  @HttpCode(200)
  login(@Body() b: CredentialsDto) {
    return this.auth.login(b.email, b.password);
  }

  @Post('refresh')
  @HttpCode(200)
  refresh(@Body() b: RefreshDto) {
    return this.auth.refresh(b.refreshToken);
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@Body() b: RefreshDto) {
    await this.auth.logout(b.refreshToken);
  }

  @Get('me')
  @UseGuards(AuthGuard)
  me(@Req() r: any) {
    return this.auth.getMe(r.userId);
  }
}
