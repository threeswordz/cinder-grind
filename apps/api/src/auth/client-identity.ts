import { createHash } from 'node:crypto';
import { ingressClientAddress } from './client-address';
import { singleCredentialHeader } from './request-credentials';

import { trustedProxyAddresses } from '../production-config';
import { AuthenticatedRequest } from './auth.types';

export function resolveClientAddress(
  request: AuthenticatedRequest,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return ingressClientAddress(request.socket?.remoteAddress, singleCredentialHeader(request, 'x-forwarded-for'), trustedProxyAddresses(env));
}

export function loginRateLimitKey(
  request: AuthenticatedRequest,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return createHash('sha256')
    .update(`login:${resolveClientAddress(request, env)}`)
    .digest('hex');
}
