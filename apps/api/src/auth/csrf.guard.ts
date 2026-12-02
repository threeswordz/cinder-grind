import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';

import { AuthenticatedRequest } from './auth.types';
import { safeHashEquals } from './crypto.util';

@Injectable()
export class CsrfGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const auth = request.auth;
    const supplied = request.headers['x-csrf-token'];
    // An array is not a single CSRF credential. Never choose its first value.
    const token = typeof supplied === 'string' ? supplied : undefined;

    if (!auth || !token || !safeHashEquals(auth.csrfTokenHash, token)) {
      throw new ForbiddenException({
        code: 'CSRF_TOKEN_INVALID',
        detail: 'A valid CSRF token is required.',
      });
    }

    return true;
  }
}
