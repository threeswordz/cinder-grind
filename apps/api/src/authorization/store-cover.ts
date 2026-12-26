import type { Prisma } from '@prisma/client';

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

/** Why this login may not cover a Store, or null when it may. */
export function storeCoverIneligibility(input: {
  roleCodes: readonly string[];
  permissions: readonly string[];
  hasHomeSite: boolean;
  alreadyOnProject: boolean;
}): 'NOT_STOREKEEPER' | 'HAS_WIDER_AUTHORITY' | 'ALREADY_ON_PROJECT' | 'NO_HOME_SITE' | null {
  if (!input.roleCodes.includes('STOREKEEPER')) return 'NOT_STOREKEEPER';
  if (input.permissions.some((code) =>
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
  for (const row of rows) {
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
        action: 'EXPIRE',
        // The column needs a user. This login's request only triggered the
        // date rule; it did not decide to end the cover.
        actorUserId: requestUserId,
        oldValues: { ...values, isActive: true },
        newValues: { ...values, isActive: false, automatic: true, rule: 'END_DATE_PASSED' },
      },
    });
  }
  return rows.length;
}
