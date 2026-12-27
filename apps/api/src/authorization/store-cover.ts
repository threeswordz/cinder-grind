import type { Prisma } from '@prisma/client';

import { sessionAuthority } from '../auth/session-authority';

/**
 * SS18 temporary Store cover (DEC-047, Queue 4). A cover is an ordinary Project
 * Team row under this reserved Project Role, so every existing API scope check
 * and database guard that reads an active Project Team row applies unchanged.
 */
export const STORE_COVER_ROLE = 'Temporary Store cover';
export const STORE_COVER_AUDIT_ENTITY = 'PROJECT_STORE_COVER';

export const isStoreCoverRole = (role: string): boolean =>
  role.trim().toLowerCase() === STORE_COVER_ROLE.toLowerCase();

/** Business date in Thailand, stored the way PostgreSQL DATE columns are read. */
export function storeCoverToday(now: Date = new Date()): Date {
  const day = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
  return new Date(day + 'T00:00:00.000Z');
}

// Cover never carries approval or substitute authority to the covered site.
const DECIDING_ACTIONS = new Set([
  'approve', 'self_approve', 'decide', 'confirm', 'review', 'verify', 'check',
  'reverse', 'assign_receiver',
]);

// Since SS16 these three decide nothing by themselves: their direct routes always
// refuse, and a correction needs an independent Project Manager holding `approve`.
// Existing Store roles still carry them, so they must not block cover.
// `inventory.receipt.reverse` keeps a live route and stays refused.
const INERT_STORE_GRANTS = new Set([
  'inventory.issue.reverse', 'inventory.return.reverse', 'inventory.transfer.reverse',
]);

// These business and system roles decide by role, whatever permissions they hold.
const DECIDING_ROLES = new Set([
  'PROJECT_MANAGER', 'MANAGEMENT', 'PROCUREMENT_OFFICER', 'FINANCE_MANAGER', 'FINANCE_OFFICER',
  'SYS_ADMIN',
]);

/** Why this login may not cover a Store, or null when it may. */
export function storeCoverIneligibility(input: {
  roleCodes: readonly string[];
  permissions: readonly string[];
  hasHomeSite: boolean;
  alreadyOnProject: boolean;
}): 'NOT_STOREKEEPER' | 'HAS_WIDER_AUTHORITY' | 'ALREADY_ON_PROJECT' | 'NO_HOME_SITE' | null {
  if (!input.roleCodes.includes('STOREKEEPER')) return 'NOT_STOREKEEPER';
  if (input.roleCodes.some((code) => DECIDING_ROLES.has(code)) || input.permissions.some((code) =>
    code === 'projects.access_all' || code.startsWith('admin.') ||
    code === 'projects.team.manage' ||
    (DECIDING_ACTIONS.has(code.slice(code.lastIndexOf('.') + 1)) && !INERT_STORE_GRANTS.has(code)),
  )) return 'HAS_WIDER_AUTHORITY';
  if (input.alreadyOnProject) return 'ALREADY_ON_PROJECT';
  if (!input.hasHomeSite) return 'NO_HOME_SITE';
  return null;
}

/** Covers whose last day has passed. The end date itself is still covered. */
export const expiredStoreCoverWhere = (companyId: string, today: Date) => ({
  projectRole: STORE_COVER_ROLE,
  isActive: true,
  endDate: { lt: today },
  project: { companyId },
}) satisfies Prisma.ProjectMemberWhereInput;

export type StoreCoverAuthority = { roleCodes: string[]; permissions: string[] };
export type StoreCoverLoss = 'NOT_STOREKEEPER' | 'HAS_WIDER_AUTHORITY' | 'AUTHORITY_ADDED' | 'AUTHORITY_UNKNOWN';

/**
 * Why a running cover may not continue, or null when it may. The Project Manager
 * agreed to the roles and permissions the person held that day. Anything added
 * later was never agreed for this site, so the cover ends; the Project Manager can
 * arrange a new one after a fresh check. Losing a permission only narrows it.
 */
export function storeCoverLoss(agreed: StoreCoverAuthority | null, now: StoreCoverAuthority): StoreCoverLoss | null {
  const reason = storeCoverIneligibility({ ...now, hasHomeSite: true, alreadyOnProject: false });
  if (reason === 'NOT_STOREKEEPER' || reason === 'HAS_WIDER_AUTHORITY') return reason;
  if (!agreed) return 'AUTHORITY_UNKNOWN';
  const added = (left: string[], right: string[]) => right.some((code) => !left.includes(code));
  return added(agreed.roleCodes, now.roleCodes) || added(agreed.permissions, now.permissions) ? 'AUTHORITY_ADDED' : null;
}

const codes = (value: unknown): string[] | null =>
  Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : null;
function agreedAuthority(newValues: unknown): StoreCoverAuthority | null {
  const row = (newValues as { authority?: { roleCodes?: unknown; permissions?: unknown } } | null)?.authority;
  const roleCodes = codes(row?.roleCodes);
  const permissions = codes(row?.permissions);
  return roleCodes && permissions ? { roleCodes, permissions } : null;
}

/** Running covers in the Company whose person's roles no longer fit what was agreed. */
export async function storeCoversOutsideAuthority(
  db: Pick<Prisma.TransactionClient, 'projectMember' | 'auditLog'>, companyId: string,
) {
  const rows = await db.projectMember.findMany({
    where: { projectRole: STORE_COVER_ROLE, isActive: true, project: { companyId } },
    orderBy: { id: 'asc' },
    select: {
      id: true, projectId: true, employeeId: true, startDate: true, endDate: true,
      employee: { select: { user: { select: { userRoles: { select: {
        companyId: true,
        role: { select: {
          companyId: true, isActive: true, roleCode: true,
          rolePermissions: { select: { permission: { select: { permissionCode: true } } } },
        } },
      } } } } } },
    },
  });
  if (!rows.length) return [];
  const agreed = new Map<string, StoreCoverAuthority | null>();
  for (const event of await db.auditLog.findMany({
    where: { companyId, entityType: STORE_COVER_AUDIT_ENTITY, action: 'ASSIGN', entityId: { in: rows.map((row) => row.id) } },
    orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
    select: { entityId: true, newValues: true },
  })) if (!agreed.has(event.entityId)) agreed.set(event.entityId, agreedAuthority(event.newValues));
  return rows.flatMap(({ employee, ...row }) => {
    const rule = storeCoverLoss(agreed.get(row.id) ?? null, sessionAuthority(companyId, employee.user?.userRoles ?? []));
    return rule ? [{ ...row, rule }] : [];
  });
}

/**
 * End every running cover whose person gained authority or is no longer a
 * Storekeeper. Role changes call this in their own transaction; the session check
 * repeats it for any other writer. The caller must hold the Company authority fence.
 */
export async function endUnauthorizedStoreCovers(
  tx: Prisma.TransactionClient, companyId: string, requestUserId: string,
): Promise<number> {
  const rows = await storeCoversOutsideAuthority(tx, companyId);
  for (const { rule, ...row } of rows) await endCover(tx, companyId, requestUserId, row, 'REVOKE', rule);
  return rows.length;
}

/**
 * End every expired cover in the Company. The caller must hold the Company
 * authority fence. Safe to repeat: rows already ended are not selected again.
 */
export async function endExpiredStoreCovers(
  tx: Prisma.TransactionClient,
  companyId: string,
  requestUserId: string,
  today: Date,
): Promise<number> {
  const rows = await tx.projectMember.findMany({
    where: expiredStoreCoverWhere(companyId, today),
    orderBy: { id: 'asc' },
    select: { id: true, projectId: true, employeeId: true, startDate: true, endDate: true },
  });
  for (const row of rows) await endCover(tx, companyId, requestUserId, row, 'EXPIRE', 'END_DATE_PASSED');
  return rows.length;
}

async function endCover(
  tx: Prisma.TransactionClient, companyId: string, requestUserId: string,
  row: { id: string; projectId: string; employeeId: string; startDate: Date | null; endDate: Date | null },
  action: 'EXPIRE' | 'REVOKE', rule: 'END_DATE_PASSED' | StoreCoverLoss,
): Promise<void> {
  await tx.projectMember.update({ where: { id: row.id }, data: { isActive: false } });
  const values = {
    projectId: row.projectId,
    employeeId: row.employeeId,
    startDate: row.startDate?.toISOString().slice(0, 10) ?? null,
    endDate: row.endDate?.toISOString().slice(0, 10) ?? null,
  };
  await tx.auditLog.create({
    data: {
      companyId,
      entityType: STORE_COVER_AUDIT_ENTITY,
      entityId: row.id,
      action,
      // The column needs a user. This login's request only triggered the
      // rule; it did not decide to end the cover.
      actorUserId: requestUserId,
      oldValues: { ...values, isActive: true },
      newValues: { ...values, isActive: false, automatic: true, rule },
    },
  });
}
