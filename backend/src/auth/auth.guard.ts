import {
  Injectable,
  UnauthorizedException,
  createParamDecorator,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { AuthService, type AuthenticatedContext } from './auth.service.js';

export interface AuthenticatedRequest {
  headers?: Record<string, string | string[] | undefined>;
  auth?: AuthenticatedContext;
}

@Injectable()
export class SessionAuthGuard implements CanActivate {
  constructor(private readonly authService: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const cookieHeader = Array.isArray(request.headers?.['cookie'])
      ? request.headers?.['cookie'].join('; ')
      : request.headers?.['cookie'];

    const authenticated = await this.authService.resolveSession(cookieHeader);
    if (!authenticated) {
      throw new UnauthorizedException('authentication_required');
    }

    request.auth = authenticated;
    return true;
  }
}

export const CurrentAuth = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedContext => {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!request.auth) {
      throw new UnauthorizedException('authentication_required');
    }
    return request.auth;
  },
);
