import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

import { sessionAuthority } from '../auth/session-authority';

/**
 * SS18 temporary Store cover (DEC-047, Queue 4). A cover is an ordinary Project
 * Team row under this reserved Project Role, so every existing API scope check
 * and database guard that reads an active Project Team row applies unchanged.
 */
export const STORE_COVER_ROLE = 'Temporary Store cover';
export const STORE_COVER_AUDIT_ENTITY = 'PROJECT_STORE_COVER';
/** Owner decision D15: the Project Manager's own right to start and end cover; reading the Team is not enough. */
export const STORE_COVER_PERMISSION = 'projects.team.store_cover';

export const isStoreCoverRole = (role: string): boolean =>
  role.trim().toLowerCase() === STORE_COVER_ROLE.toLowerCase();

/** Business date in Thailand, stored the way PostgreSQL DATE columns are read. */
export function storeCoverToday(now: Date = new Date()): Date {
  const day = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
  return new Date(day + 'T00:00:00.000Z');
}

const actions = (prefix: string, names: string) => names.split(' ').map((name) => prefix + '.' + name);

// Cover makes the person an ordinary member of the covered site, so everything they
// already hold would work there. Only the six Store duties of DEC-047 Queue 4, material
// planning up to submission (Owner decision D16), and the reading they need, may be held.
// Any other permission, including a new one, refuses cover.
const COVER_PERMISSIONS = new Set([
  ...actions('projects', 'project.view team.view'),
  ...actions('documents.document', 'view upload link'),
  // 1. Material requests and purchase requests.
  ...actions('inventory.material_request', 'view create edit link acknowledge'),
  ...actions('procurement.pr', 'view manage submit'),
  // 2. Receipts and their evidence.
  ...actions('inventory.receiving', 'view capture edit link_po'),
  ...actions('inventory.receipt', 'view create edit submit'),
  // 3. Issues, returns and transfers. Since SS16 the three reverse permissions decide
  // nothing by themselves; existing Store roles still carry them.
  // `inventory.receipt.reverse` keeps a live route and stays refused.
  ...actions('inventory.issue', 'view create edit submit reverse'),
  'inventory.material_plan.view', 'inventory.material_plan.issue.post', 'budget.quantity.view',
  // Planning for the site: drafting and sending for approval. Never revising or approving.
  ...actions('inventory.material_plan', 'create submit'),
  ...actions('inventory.return', 'view create edit submit reverse'),
  ...actions('inventory.transfer', 'view create edit submit dispatch receipt_view receive reverse'),
  // 4. Tool loans and returns.
  ...actions('equipment', 'custody.view custody.manage equipment.view type.view assignment.view'),
  // 5. Physical counts.
  ...actions('inventory.stock_count', 'view create edit submit'),
  // 6. Draft corrections use the edit and submit permissions above. Reading only:
  ...actions('inventory', 'stock.view report.view warehouse.view'),
  ...actions('master', 'material.view uom.view'), 'hr.operational.view',
]);

// Several parts of the ERP decide by role code, whatever the permissions say, so a
// second role refuses cover too. The second code is the prototype's own Store role.
const COVER_ROLES = new Set(['STOREKEEPER', 'PROTO_STORE_SITE']);

/** Why this login may not cover a Store, or null when it may. */
export function storeCoverIneligibility(input: {
  roleCodes: readonly string[];
  permissions: readonly string[];
  hasHomeSite: boolean;
  alreadyOnProject: boolean;
}): 'NOT_STOREKEEPER' | 'HAS_WIDER_AUTHORITY' | 'ALREADY_ON_PROJECT' | 'NO_HOME_SITE' | null {
  if (!input.roleCodes.includes('STOREKEEPER')) return 'NOT_STOREKEEPER';
  if (input.roleCodes.some((code) => !COVER_ROLES.has(code)) ||
    input.permissions.some((code) => !COVER_PERMISSIONS.has(code))) return 'HAS_WIDER_AUTHORITY';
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

/** The assignment a cover row is currently in. Every new cover of the same person gets a new one. */
export async function storeCoverAssignments(
  db: Pick<Prisma.TransactionClient, 'auditLog'>, companyId: string, coverIds: string[],
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const event of await db.auditLog.findMany({
    where: { companyId, entityType: STORE_COVER_AUDIT_ENTITY, action: 'ASSIGN', entityId: { in: coverIds } },
    orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
    select: { id: true, entityId: true },
  })) if (!found.has(event.entityId)) found.set(event.entityId, event.id);
  return found;
}

/**
 * End one cover by a person's decision, from the Store cover section or the Team form.
 * The request names the assignment it means, so a late or repeated request can never end
 * a newer cover. Repeating it is safe and adds no second history entry.
 * The caller must hold the Company authority fence.
 */
export async function endStoreCoverByRequest(
  tx: Prisma.TransactionClient,
  context: { auth: { companyId: string; userId: string }; correlationId?: string },
  row: { id: string; projectId: string; employeeId: string; startDate: Date | null; endDate: Date | null; isActive: boolean },
  assignmentId: string | null, note: string | null,
): Promise<boolean> {
  const { companyId, userId } = context.auth;
  if (!assignmentId || (await storeCoverAssignments(tx, companyId, [row.id])).get(row.id) !== assignmentId) {
    throw new ConflictException({
      code: 'STORE_COVER_CHANGED',
      detail: 'This Store cover has changed. Refresh and check it before ending it.',
    });
  }
  if (!row.isActive) return false;
  await tx.projectMember.update({ where: { id: row.id }, data: { isActive: false } });
  const values = coverValues(row);
  await tx.auditLog.create({
    data: {
      companyId, entityType: STORE_COVER_AUDIT_ENTITY, entityId: row.id, action: 'END', actorUserId: userId,
      ...(context.correlationId ? { correlationId: context.correlationId } : {}),
      oldValues: { ...values, isActive: true },
      newValues: { ...values, isActive: false, note, assignmentId },
    },
  });
  return true;
}

const coverValues = (row: { projectId: string; employeeId: string; startDate: Date | null; endDate: Date | null }) => ({
  projectId: row.projectId,
  employeeId: row.employeeId,
  startDate: row.startDate?.toISOString().slice(0, 10) ?? null,
  endDate: row.endDate?.toISOString().slice(0, 10) ?? null,
});

async function endCover(
  tx: Prisma.TransactionClient, companyId: string, requestUserId: string,
  row: { id: string; projectId: string; employeeId: string; startDate: Date | null; endDate: Date | null },
  action: 'EXPIRE' | 'REVOKE', rule: 'END_DATE_PASSED' | StoreCoverLoss,
): Promise<void> {
  await tx.projectMember.update({ where: { id: row.id }, data: { isActive: false } });
  const values = coverValues(row);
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
