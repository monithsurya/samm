import {
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthService, type AuthenticatedContext, type AuthStatusResponse } from './auth.service.js';
import { CurrentAuth, SessionAuthGuard } from './auth.guard.js';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Get('status')
  @Header('Cache-Control', 'no-store')
  getStatus(): AuthStatusResponse {
    return this.authService.getStatus();
  }

  @Get('google')
  @Header('Cache-Control', 'no-store')
  async startGoogle(
    @Query('returnTo') returnTo: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    try {
      const result = await this.authService.startGoogleAuth(returnTo);
      res.setHeader('Set-Cookie', result.setCookies);
      res.redirect(302, result.authorizationUrl);
    } catch (error) {
      res.redirect(302, this.authService.buildSignInErrorRedirect(error));
    }
  }

  @Get('google/callback')
  @Header('Cache-Control', 'no-store')
  async googleCallback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    try {
      const result = await this.authService.handleGoogleCallback({
        code,
        state,
        error,
        cookieHeader: req.headers.cookie,
        userAgent: req.headers['user-agent'],
        ipAddress: req.ip ?? req.socket?.remoteAddress,
      });
      res.setHeader('Set-Cookie', result.setCookies);
      res.redirect(302, result.redirectUrl);
    } catch (callbackError) {
      res.setHeader('Set-Cookie', [this.authService.buildClearOAuthStateCookie()]);
      res.redirect(302, this.authService.buildSignInErrorRedirect(callbackError));
    }
  }

  @Get('me')
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  getMe(@CurrentAuth() auth: AuthenticatedContext): {
    user: {
      id: string;
      email: string;
      emailVerified: boolean;
      name: string | null;
      avatarUrl: string | null;
      provider: string;
      lastLoginAt: string | null;
      createdAt: string;
    };
    session: {
      expiresAt: string;
    };
  } {
    return {
      user: {
        id: auth.user.id,
        email: auth.user.email,
        emailVerified: auth.user.emailVerified,
        name: auth.user.name,
        avatarUrl: auth.user.avatarUrl,
        provider: auth.user.provider,
        lastLoginAt: auth.user.lastLoginAt ? auth.user.lastLoginAt.toISOString() : null,
        createdAt: auth.user.createdAt.toISOString(),
      },
      session: {
        expiresAt: auth.session.expiresAt.toISOString(),
      },
    };
  }

  @Post('logout')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<{ ok: true }> {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    const referer = typeof req.headers.referer === 'string' ? req.headers.referer : undefined;
    if (!this.authService.verifyCsrfOrigin(origin, referer)) {
      throw new ForbiddenException('csrf_rejected');
    }

    const result = await this.authService.logout(req.headers.cookie);
    res.setHeader('Set-Cookie', result.setCookies);
    return { ok: true };
  }
}
