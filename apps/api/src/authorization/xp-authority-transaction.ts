import { ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuthenticatedUserContext } from '../auth/auth.types';
import { safeHashEquals, sha256Hex } from '../auth/crypto.util';
import { effectiveSessionExpiry } from '../auth/departure-cutoff';
import { currentRequest } from '../auth/request-actor';
import { PrismaService } from '../prisma/prisma.service';
import { matchesOwnedMasterFixture, ownedMasterCreatePermissions, ownedMasterFixtureAddress, type OwnedMasterCreateTarget, type OwnedMasterFixtureProof } from './owned-master-create-fixture';

// XP-D01 isolated integration candidate. Do not merge/deploy until all authority
// writers, restricted DB role and direct-SQL guard admission gates are satisfied.
function denied(): never {
  throw new ForbiddenException({
    code: 'XP_AUTHORITY_DENIED',
    detail: 'Current authority does not permit this operation.',
  });
}

function intersection(original: readonly string[], current: readonly string[]): string[] {
  const allowed = new Set(current);
  return [...new Set(original.filter((value) => allowed.has(value)))].sort();
}

type RequestIdentity = Readonly<{
  sessionId: string;
  userId: string;
  companyId: string;
  roleCodes: readonly string[];
  permissions: readonly string[];
  csrfTokenHash: string;
}>;

function snapshot(auth: AuthenticatedUserContext): RequestIdentity {
  return {
    sessionId: auth.sessionId,
    userId: auth.userId,
    companyId: auth.companyId,
    roleCodes: [...auth.roleCodes],
    permissions: [...auth.permissions],
    csrfTokenHash: auth.csrfTokenHash,
  };
}

type CheckCredentials = Readonly<{ companyId: string; sessionToken: string; csrfToken: string }>;

async function resolveLive(tx: Prisma.TransactionClient, original: RequestIdentity | CheckCredentials, requireEmployee = true) {
  const credential = 'sessionToken' in original ? original : undefined;
  const snapshotIdentity = 'sessionId' in original ? original : undefined;
  const session = await tx.userSession.findUnique({
    where: credential ? { tokenHash: sha256Hex(credential.sessionToken) } : { id: snapshotIdentity!.sessionId },
    select: {
      id: true,
      csrfTokenHash: true,
      revokedAt: true,
      expiresAt: true,
      user: {
        select: {
          id: true,
          companyId: true,
          isActive: true,
          email: true,
          displayName: true,
          company: { select: { id: true, isActive: true } },
          employee: { select: { id: true, companyId: true, isActive: true } },
          userRoles: {
            select: {
              companyId: true,
              role: {
                select: {
                  companyId: true,
                  isActive: true,
                  roleCode: true,
                  rolePermissions: {
                    select: { permission: { select: { permissionCode: true } } },
                  },
                },
              },
            },
          },
        },
      },
    },
  });
  if (!session || session.revokedAt || session.expiresAt.getTime() <= Date.now()) denied();
  if (credential && (!session.id || !/^[0-9a-f]{64}$/.test(session.csrfTokenHash) || !safeHashEquals(session.csrfTokenHash, credential.csrfToken))) denied();
  const user = session.user;
  if (
    (snapshotIdentity && user.id !== snapshotIdentity.userId) || user.companyId !== original.companyId ||
    !user.isActive || !user.company.isActive || user.company.id !== original.companyId ||
    (requireEmployee && (!user.employee?.isActive || user.employee.companyId !== original.companyId))
  ) denied();

  // Reject malformed cross-company assignments rather than using them as grants.
  if (user.userRoles.some(({ companyId, role }) =>
    companyId !== original.companyId || role.companyId !== original.companyId,
  )) denied();
  const roles = user.userRoles.map(({ role }) => role).filter((role) => role.isActive);
  const currentRoles = roles.map((role) => role.roleCode);
  const currentPermissions = roles.flatMap((role) => role.rolePermissions.map(({ permission }) => permission.permissionCode));
  const effective: AuthenticatedUserContext = {
    sessionId: snapshotIdentity ? snapshotIdentity.sessionId : session.id,
    userId: user.id,
    companyId: user.companyId,
    email: user.email,
    displayName: user.displayName,
    roleCodes: intersection(snapshotIdentity?.roleCodes ?? currentRoles, currentRoles),
    permissions: intersection(snapshotIdentity?.permissions ?? currentPermissions, currentPermissions),
    // Ordinary calls retain the request snapshot. The isolated worker validates
    // the current CSRF token itself and never returns its authority context.
    csrfTokenHash: snapshotIdentity ? snapshotIdentity.csrfTokenHash : session.csrfTokenHash,
  };
  // Every lane, including the isolated CHECK login: the confirmed departure cutoff ends the session too.
  const expiresAt = await effectiveSessionExpiry(tx, user.companyId, user.id, effective.sessionId);
  if (!expiresAt || expiresAt.getTime() <= Date.now()) denied();
  return { effective, expiresAt };
}

type BindDeadline = (tx: Prisma.TransactionClient, sessionId: string, expiresAt: Date) => Promise<void>;

/** DEC-047: the database itself aborts a transaction that has not committed by the end of the actor's authority.
 * `expiresAt` was read under the Company fence, which no confirmation or relink can pass while this transaction
 * holds it. It needs no privilege beyond that read, and a shorter limit already in force is kept. An HTTP request
 * transaction for this same session binds the cutoff itself; every other caller, including the isolated CHECK
 * worker, is bound here. */
async function withinAuthority<T>(run: (bind: BindDeadline) => Promise<T>): Promise<T> {
  let deadline = Infinity;
  try {
    return await run(async (tx, sessionId, expiresAt) => {
      const request = currentRequest();
      if (request && !request.exempt && request.actor?.sessionId === sessionId) return;
      const started = performance.now();
      const [clock] = await tx.$queryRaw<{ left_ms: string; armed_ms: string; elapsed_ms: string }[]>`
        SELECT (${expiresAt.getTime()}::bigint - floor(extract(epoch FROM clock_timestamp())*1000))::bigint::text AS left_ms,
          (SELECT setting FROM pg_settings WHERE name='transaction_timeout') AS armed_ms,
          floor(extract(epoch FROM clock_timestamp()-transaction_timestamp())*1000)::bigint::text AS elapsed_ms`;
      const left = Number(clock?.left_ms), armed = Number(clock?.armed_ms);
      if (!(left >= 1) || !(armed >= 0)) denied();
      const wanted = Math.max(1, Math.min(left, armed > 0 ? armed - Number(clock!.elapsed_ms) : left, 2_147_483_647));
      // A running timer is only re-armed after it has been cleared.
      if (armed > 0) await tx.$queryRaw`SELECT set_config('transaction_timeout', '0', true)`;
      await tx.$queryRaw`SELECT set_config('transaction_timeout', ${String(wanted)}, true)`;
      deadline = started + left;
    });
  } catch (error) {
    // At the deadline PostgreSQL ends the transaction or the connection, which surfaces in several shapes.
    if (performance.now() >= deadline - 5) denied();
    throw error;
  }
}

export type XpAuthorityReadTransaction = Readonly<{
  tx: Prisma.TransactionClient;
  auth: AuthenticatedUserContext;
  epoch: bigint;
}>;

/**
 * Internal transaction boundary for future scope-sensitive XP operations.
 * Work MUST use only this tx and effective auth, enforce its action permissions
 * and all affected Project scopes before lookup/response, and perform no
 * external side effects. Return only a detached authorized result, not tx/auth.
 * No route admission until the complete writer/role/guard contract is proven.
 * Serialization errors propagate: callers must not resume the failed tx.
 */
export async function withXpAuthorityRead<T>(
  prisma: PrismaService,
  request: AuthenticatedUserContext,
  work: (context: XpAuthorityReadTransaction) => Promise<T>,
): Promise<T> {
  const original = snapshot(request);
  return withinAuthority(bind => prisma.$transaction(async (tx) => {
    // First application SQL statement; do not perform a pre-fence authority read.
    const rows = await tx.$queryRaw<{ epoch: bigint }[]>`
      SELECT public.xp_authority_epoch_shared(${original.companyId}::uuid) AS epoch
    `;
    if (rows.length !== 1 || typeof rows[0]?.epoch !== 'bigint' || rows[0].epoch < 0n) denied();
    const { effective, expiresAt } = await resolveLive(tx, original);
    const result = await work({ tx, auth: effective, epoch: rows[0].epoch });
    // PostgreSQL transaction time is fixed; use wall clock before returning
    // from the callback so a late expiry rolls back DB effects too.
    if (expiresAt.getTime() <= Date.now()) denied();
    await bind(tx, effective.sessionId, expiresAt);
    return result;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }));
}

// Isolated CHECK executor only: accept credentials, never caller-supplied
// session/user IDs, roles, permissions or proof claims. The Company ID is an
// untrusted lock hint until the token-derived identity matches under the fence.
// Keep the bearer and CSRF token in memory, never in SQL logs or receipts.
export async function withXpCheckCredentials(
  prisma: PrismaService, supplied: CheckCredentials,
  work: (context: XpAuthorityReadTransaction) => Promise<void>,
): Promise<void> {
  const credential: CheckCredentials = {
    companyId: supplied.companyId, sessionToken: supplied.sessionToken, csrfToken: supplied.csrfToken,
  };
  if (typeof credential.companyId !== 'string' ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(credential.companyId) ||
      ![credential.sessionToken, credential.csrfToken].every(value =>
        typeof value === 'string' && value.length === 43 && /^[A-Za-z0-9_-]{43}$/.test(value))) denied();
  await withinAuthority(bind => prisma.$transaction(async tx => {
    const rows = await tx.$queryRaw<{ epoch: bigint }[]>`
      SELECT public.xp_authority_epoch_shared(${credential.companyId}::uuid) AS epoch
    `;
    if (rows.length !== 1 || typeof rows[0]?.epoch !== 'bigint' || rows[0].epoch < 0n) denied();
    const { effective, expiresAt } = await resolveLive(tx, credential);
    if (!effective.roleCodes.includes('PROCUREMENT_OFFICER') ||
      !['inventory.receiving.view','inventory.receiving.check','inventory.receipt.view','documents.document.view']
        .every(permission => effective.permissions.includes(permission))) denied();
    await work({ tx, auth: effective, epoch: rows[0].epoch });
    if (expiresAt.getTime() <= Date.now()) denied();
    await bind(tx, effective.sessionId, expiresAt);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }));
}

/** A business action that changes session authority. Takes the exclusive Company fence first, which the
 * database requires for any session write, and applies the same live identity rules as a read. */
export async function withXpAuthorityWrite<T>(
  prisma: PrismaService,
  request: AuthenticatedUserContext,
  work: (context: XpAuthorityReadTransaction) => Promise<T>,
): Promise<T> {
  const original = snapshot(request);
  return withinAuthority(bind => withXpCompanyAuthorityWrite(prisma, original.companyId, async (tx, epoch) => {
    const { effective, expiresAt } = await resolveLive(tx, original);
    const result = await work({ tx, auth: effective, epoch });
    if (expiresAt.getTime() <= Date.now()) denied();
    await bind(tx, effective.sessionId, expiresAt);
    return result;
  }));
}

/** Technical admin writer; do not add a business Employee prerequisite to
 * existing system-administration authority. No shared-to-exclusive upgrade. */
export async function withXpAuthorityAdminWrite<T>(
  prisma: PrismaService,
  request: AuthenticatedUserContext,
  permission: string,
  work: (context: XpAuthorityReadTransaction) => Promise<T>,
): Promise<T> {
  const original = snapshot(request);
  return withinAuthority(bind => withXpCompanyAuthorityWrite(prisma, original.companyId, async (tx, epoch) => {
    const { effective, expiresAt } = await resolveLive(tx, original, false);
    if (!effective.permissions.includes(permission)) denied();
    const result = await work({ tx, auth: effective, epoch });
    if (expiresAt.getTime() <= Date.now()) denied();
    await bind(tx, effective.sessionId, expiresAt);
    return result;
  }));
}


/** Internal test-only master create boundary. The first SQL statement conditionally acquires the shared fence only
 * for the exact owned database before any business/actor read. These
 * four master types do not mutate XP authority. No employee/project writer
 * or shared-to-exclusive upgrade is admitted; no epoch advance on replay. */
export async function withOwnedMasterCreateAuthority<T>(
  prisma: PrismaService,
  request: AuthenticatedUserContext,
  target: OwnedMasterCreateTarget,
  work: (context: XpAuthorityReadTransaction) => Promise<T>,
): Promise<T> {
  const pinned = { ...target };
  const original = snapshot(request);
  const address = ownedMasterFixtureAddress(pinned, process.env);
  const permissions = Object.values(ownedMasterCreatePermissions);
  if (!address || original.companyId !== pinned.companyId ||
      !permissions.some(permission => original.permissions.includes(permission))) denied();
  return withinAuthority(bind => prisma.$transaction(async tx => {
    // One first statement: a bad fixture must not acquire a Company fence.
    // Do not take a separate pre-fence Serializable snapshot of business data.
    const rows = await tx.$queryRaw<(OwnedMasterFixtureProof & { epoch: bigint | null })[]>`
      SELECT current_database() AS db, host(inet_server_addr()) AS address,
             current_setting('data_intake_fixture.identity', true) AS identity,
             current_setting('data_intake_fixture.podman_address', true) AS podman_address,
             CASE WHEN current_database() = ${'data_intake_' + pinned.identity}::text
               AND current_setting('data_intake_fixture.identity', true) = ${pinned.identity}::text
               AND host(inet_server_addr()) = ${address}::text
               AND (${address}::text = '127.0.0.1' OR current_setting('data_intake_fixture.podman_address', true) = ${address}::text)
               THEN public.xp_authority_epoch_shared(${pinned.companyId}::uuid)
               ELSE NULL END AS epoch
    `;
    if (!matchesOwnedMasterFixture(pinned, address, rows) ||
        typeof rows[0]?.epoch !== 'bigint' || rows[0].epoch < 0n) denied();
    const { effective, expiresAt } = await resolveLive(tx, original, false);
    if (!permissions.some(permission => effective.permissions.includes(permission))) denied();
    const company = await tx.company.findFirst({
      where: { id: pinned.companyId, companyCode: pinned.companyCode, isActive: true, baseCurrencyCode: 'THB' },
      select: { id: true },
    });
    if (!company || company.id !== pinned.companyId) denied();
    const result = await work({ tx, auth: effective, epoch: rows[0].epoch });
    if (expiresAt.getTime() <= Date.now()) denied();
    await bind(tx, effective.sessionId, expiresAt);
    return result;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }));
}

/** Security-triggered user-wide revocation only. Existing logout/expiry
 * must never call this. Scope is derived by the trusted fenced admin caller,
 * not from request-supplied Company or user lists. Both audit and proof are
 * in the mutation transaction; no filtering origin proof by active sessions. */
export async function revokeXpSecurityUsers(
  tx: Prisma.TransactionClient,
  auth: AuthenticatedUserContext,
  userIds: readonly string[],
  reason: 'USER_DEACTIVATED' | 'PASSWORD_RESET' | 'USER_ROLES_REPLACED' |
    'ROLE_DEACTIVATED' | 'ROLE_PERMISSIONS_REPLACED',
  correlationId?: string,
): Promise<void> {
  for (const userId of [...new Set(userIds)].sort()) {
    const user = await tx.user.findFirst({
      where: { id: userId, companyId: auth.companyId },
      select: { id: true },
    });
    if (!user) denied();
    // The SQL invalidation gate requires the exact database transaction
    // timestamp and inserting transaction ID. Do not round-trip either
    // through JS Date / ORM-generated timestamps. Write only this fixed
    // security event, with bound values, on the existing fenced tx.
    const events = await tx.$queryRaw<{ id: string; sameTransaction: boolean; exactTime: boolean }[]>`
      INSERT INTO public.audit_logs
        (id, company_id, actor_user_id, entity_type, entity_id, action,
         occurred_at, new_values, correlation_id)
      VALUES (gen_random_uuid(), ${auth.companyId}::uuid, ${auth.userId}::uuid,
        'USER', ${userId}::uuid, 'XP_SECURITY_REVOCATION',
        transaction_timestamp(), jsonb_build_object('reason', ${reason}::text, 'scope', 'USER'),
        ${correlationId ?? null}::text)
      RETURNING id, (xmin = pg_current_xact_id()::xid) AS "sameTransaction",
        (occurred_at = transaction_timestamp()) AS "exactTime"
    `;
    const event = events[0];
    if (events.length !== 1 || !event || typeof event.id !== 'string' ||
        event.sameTransaction !== true || event.exactTime !== true) denied();
    await tx.userSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    const result = await tx.$queryRaw<{ count: bigint }[]>`
      SELECT public.xp_check_security_invalidate(
        ${auth.companyId}::uuid, ${userId}::uuid, NULL::uuid,
        ${event.id}::uuid, 'USER'::public.xp_check_security_scope
      ) AS count
    `;
    if (result.length !== 1 || typeof result[0]?.count !== 'bigint' || result[0].count < 0n) denied();
  }
}

/** Internal writer primitive, NOT authorization. Company is an untrusted
 * lock key until the caller validates its pinned identity under this fence.
 * No external effects, root Prisma reads or shared-lock upgrades in work. */
export async function withXpCompanyAuthorityWrite<T>(
  prisma: PrismaService,
  companyId: string,
  work: (tx: Prisma.TransactionClient, epoch: bigint) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ epoch: bigint }[]>`
      SELECT public.xp_authority_epoch_advance(${companyId}::uuid) AS epoch
    `;
    if (rows.length !== 1 || typeof rows[0]?.epoch !== 'bigint' || rows[0].epoch <= 0n) denied();
    return work(tx, rows[0].epoch);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
