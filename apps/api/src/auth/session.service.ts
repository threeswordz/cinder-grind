import { ForbiddenException, Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { setTimeout as sleep } from 'node:timers/promises';
import { endExpiredStoreCovers, endUnauthorizedStoreCovers, expiredStoreCoverWhere, storeCoversOutsideAuthority, storeCoverToday } from '../authorization/store-cover';
import { withXpCompanyAuthorityWrite } from '../authorization/xp-authority-transaction';

import { PrismaService } from '../prisma/prisma.service';
import { AuthenticatedUserContext } from './auth.types';
import { randomOpaqueToken, sha256Hex } from './crypto.util';
import { effectiveSessionExpiry } from './departure-cutoff';
import { withoutCutoff } from './request-actor';
import { sessionAuthority } from './session-authority';

const DEFAULT_SESSION_TTL_HOURS = 8;
const MAX_SESSION_TTL_HOURS = 168;
const SESSION_WRITE_MAX_ATTEMPTS = 4;

// Only PostgreSQL transaction-abort conflicts are safe to retry. Never retry
// an ambiguous commit, connectivity failure, credential denial or arbitrary SQL error.
function isSessionWriteConflict(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && (
    error.code === 'P2034' ||
    (error.code === 'P2010' && ['40001', '40P01'].includes(String(error.meta?.code)))
  );
}

function sessionTtlHours(): number {
  const raw = process.env.SESSION_TTL_HOURS;
  if (!raw) return DEFAULT_SESSION_TTL_HOURS;

  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > MAX_SESSION_TTL_HOURS) {
    throw new Error(
      `SESSION_TTL_HOURS must be an integer from 1 to ${MAX_SESSION_TTL_HOURS}.`,
    );
  }
  return value;
}

@Injectable()
export class SessionService {
  constructor(private readonly prisma: PrismaService) {}

  private async writeWithRetry<T>(companyId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        // Each retry starts a NEW transaction and reacquires the Company fence.
        // All credential/session reads and token generation remain inside work.
        return await withXpCompanyAuthorityWrite(this.prisma, companyId, work);
      } catch (error) {
        if (!isSessionWriteConflict(error)) throw error;
        if (attempt >= SESSION_WRITE_MAX_ATTEMPTS) {
          throw new ServiceUnavailableException({ code: 'SESSION_WRITE_BUSY', detail: 'Session operation is temporarily unavailable. Retry the request.' });
        }
        await sleep(10 * 2 ** (attempt - 1));
      }
    }
  }

  // The caller must have verified this exact credential before entry.
  // Re-read under exclusive fence before issuing a session. A credential reset
  // winning before the fence cannot be bypassed using the old password result.
  async create(verified: { id: string; companyId: string; email: string; passwordHash: string }) {
    const identity = { ...verified };
    return withoutCutoff(() => this.writeWithRetry(identity.companyId, async (tx) => {
      const user = await tx.user.findFirst({
        where: {
          id: identity.id, companyId: identity.companyId, email: identity.email,
          isActive: true, company: { isActive: true },
        },
        select: { id: true, companyId: true, email: true, displayName: true, passwordHash: true },
      });
      if (!user || user.passwordHash !== identity.passwordHash) {
        throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS', detail: 'Email or password is invalid.' });
      }
      const sessionToken = randomOpaqueToken();
      const csrfToken = randomOpaqueToken();
      const expiresAt = new Date(Date.now() + sessionTtlHours() * 60 * 60 * 1000);
      const session = await tx.userSession.create({
        data: { userId: user.id, tokenHash: sha256Hex(sessionToken),
          csrfTokenHash: sha256Hex(csrfToken), expiresAt },
        select: { id: true },
      });
      await tx.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
      return {
        sessionId: session.id, sessionToken, csrfToken, expiresAt,
        user: { id: user.id, companyId: user.companyId, email: user.email, displayName: user.displayName },
      };
    }));
  }

  async resolve(sessionToken: string): Promise<AuthenticatedUserContext | null> {
    const session = await this.prisma.userSession.findUnique({
      where: { tokenHash: sha256Hex(sessionToken) },
      include: {
        user: {
          include: {
            company: true,
            userRoles: {
              include: {
                role: {
                  include: {
                    rolePermissions: {
                      include: { permission: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (
      !session ||
      session.revokedAt ||
      session.expiresAt.getTime() <= Date.now() ||
      !session.user.isActive ||
      !session.user.company.isActive
    ) {
      return null;
    }

    // A session written while a departure was closing access can miss the stored limit, so the cutoff is checked here too.
    const { companyId: ownCompany, employeeId } = session.user;
    if (employeeId && await this.prisma.hrDeparture.count({ where: { companyId: ownCompany, employeeId, accessAt: { not: null }, state: { not: 'CANCELLED' }, endsAt: { lte: new Date() } } })) return null;

    // Settlement is the system's own change, made for whoever happens to ask first.
    await withoutCutoff(() => this.settleStoreCovers(session.user.companyId, session.user.id));

    const { roleCodes, permissions } = sessionAuthority(session.user.companyId, session.user.userRoles);

    return {
      sessionId: session.id,
      userId: session.user.id,
      companyId: session.user.companyId,
      email: session.user.email,
      displayName: session.user.displayName,
      roleCodes,
      permissions,
      csrfTokenHash: session.csrfTokenHash,
    };
  }

  // SS18: end cover whose last day has passed, or whose person's roles changed
  // beyond what the Project Manager agreed, before any Project scope is read.
  // Checks and database guards across the ERP read is_active, not the dates.
  // Any user's request settles the whole Company, so nobody else can still act
  // on, or select, a person whose cover is over. A failure denies the request.
  private async settleStoreCovers(companyId: string, userId: string): Promise<void> {
    const today = storeCoverToday();
    const due = async () => Boolean(await this.prisma.projectMember.findFirst({
      where: expiredStoreCoverWhere(companyId, today), select: { id: true },
    })) || (await storeCoversOutsideAuthority(this.prisma, companyId)).length > 0;
    if (!await due()) return;
    try {
      await this.writeWithRetry(companyId, async (tx) => {
        await endExpiredStoreCovers(tx, companyId, userId, today);
        await endUnauthorizedStoreCovers(tx, companyId, userId);
      });
    } catch (error) {
      // Requests arriving together compete to end the same cover. Losing is fine once it has ended.
      if (!(error instanceof ServiceUnavailableException) || await due()) throw error;
    }
  }

  async rotateCsrfToken(auth: AuthenticatedUserContext): Promise<string> {
    const { companyId, userId, sessionId } = auth;
    return this.writeWithRetry(companyId, async (tx) => {
      const session = await tx.userSession.findFirst({
        where: { id: sessionId, userId, revokedAt: null,
          user: { companyId, isActive: true, company: { isActive: true } } },
        select: { id: true },
      });
      const expiresAt = session && await effectiveSessionExpiry(tx, companyId, userId, sessionId);
      if (!expiresAt || expiresAt.getTime() <= Date.now()) {
        throw new UnauthorizedException({ code: 'INVALID_SESSION', detail: 'The session is invalid or has expired.' });
      }
      const csrfToken = randomOpaqueToken();
      await tx.userSession.update({
        where: { id: sessionId }, data: { csrfTokenHash: sha256Hex(csrfToken) },
      });
      if (expiresAt.getTime() <= Date.now()) {
        throw new UnauthorizedException({ code: 'INVALID_SESSION', detail: 'The session is invalid or has expired.' });
      }
      return csrfToken;
    });
  }

  async revoke(auth: AuthenticatedUserContext): Promise<void> {
    const { companyId, userId, sessionId, csrfTokenHash } = auth;
    // Signing out stays possible after the cutoff.
    await withoutCutoff(() => this.writeWithRetry(companyId, async (tx) => {
      const session = await tx.userSession.findFirst({
        where: { id: sessionId, userId, user: { companyId } },
        select: { revokedAt: true, csrfTokenHash: true },
      });
      // An already absent/revoked session is safe to treat as logged out.
      if (!session || session.revokedAt) return;
      // Guard validated the supplied token against the request snapshot.
      // Reject a token rotated since that guard read.
      if (session.csrfTokenHash !== csrfTokenHash) {
        throw new ForbiddenException({ code: 'CSRF_TOKEN_INVALID', detail: 'A valid CSRF token is required.' });
      }
      await tx.userSession.updateMany({
        where: { id: sessionId, userId, revokedAt: null }, data: { revokedAt: new Date() },
      });
      // Ordinary logout never writes security-triggered check invalidation.
    }));
  }
}
