import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { AuthenticatedRequest } from '../auth/auth.types';
import { AuthorizationService } from './authorization.service';
import { permissionAdmission } from './permission-admission';
import {
  REQUIRED_PERMISSIONS_KEY,
  REQUIRED_ANY_PERMISSIONS_KEY,
} from './permissions.decorator';

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authorization: AuthorizationService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const required =
      this.reflector.getAllAndOverride<unknown>(REQUIRED_PERMISSIONS_KEY, [
        context.getHandler(),
        context.getClass(),
      ]);

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const auth = request.auth;
    const decision = permissionAdmission(auth, required, permissions =>
      auth !== undefined && this.authorization.hasEveryPermission(auth, permissions));
    if (decision === 'AUTHENTICATION_REQUIRED') {
      throw new UnauthorizedException({
        code: 'AUTHENTICATION_REQUIRED',
        detail: 'Authentication is required.',
      });
    }

    const classAny = this.reflector.get<unknown>(REQUIRED_ANY_PERMISSIONS_KEY, context.getClass());
    const methodAny = this.reflector.get<unknown>(REQUIRED_ANY_PERMISSIONS_KEY, context.getHandler());
    const alternative = permissionAdmission(auth, methodAny, permissions =>
      auth !== undefined && new Set(permissions).size === permissions.length &&
      permissions.some(code => this.authorization.hasPermission(auth, code)));

    if (decision !== 'ALLOW' || classAny !== undefined || alternative !== 'ALLOW') {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        detail: 'You do not have permission to perform this action.',
      });
    }

    return true;
  }
}
