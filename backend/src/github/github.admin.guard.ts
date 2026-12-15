import {
  ServiceUnavailableException,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export class GitHubAdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const configuredToken = process.env['Y_GITHUB_ADMIN_TOKEN']?.trim();
    if (!configuredToken || Buffer.byteLength(configuredToken, 'utf8') < 32) {
      throw new ServiceUnavailableException('github_admin_auth_unconfigured');
    }

    const request = context.switchToHttp().getRequest<{ headers?: Record<string, unknown> }>();
    const authorization = request.headers?.['authorization'];
    if (typeof authorization !== 'string' || authorization.length > 8_192) {
      throw new UnauthorizedException('unauthorized');
    }

    const match = /^Bearer ([^\s]+)$/i.exec(authorization);
    if (!match || !timingSafeEqual(digest(match[1]), digest(configuredToken))) {
      throw new UnauthorizedException('unauthorized');
    }
    return true;
  }
}
