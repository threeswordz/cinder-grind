import { createHash } from 'node:crypto';

import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuthenticatedRequest, AuthenticatedUserContext } from '../auth/auth.types';
import { withXpAuthorityRead } from '../authorization/xp-authority-transaction';
import { DocumentsService } from '../documents/documents.service';
import { openableEvidence } from './finance-evidence-access';
import { PrismaService } from '../prisma/prisma.service';
import { financeUuid } from './finance-validation';
import { chequeInvalid as invalid } from './payment-cheque-contract';

// Shared by reimbursements and instalment plans.
export type StepTx = Prisma.TransactionClient;
export type StepContext = { auth: AuthenticatedUserContext; correlationId?: string };
export type StepEvidence = Readonly<{ kind: string; documentId: string }>;
export type StoredEvidence = StepEvidence & { fileName: string; checksum: string };

export const stepDigest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const stepConflict = (code: string, detail: string): never => { throw new ConflictException({ code, detail }); };
export const stepDenied = (code: string, detail: string): never => { throw new ForbiddenException({ code, detail }); };
export const stepMissing = (code: string): never => { throw new NotFoundException({ code }); };
export const person = { select: { id: true, displayName: true } } as const;

export function stepContext(r: AuthenticatedRequest): StepContext {
  if (!r.auth) throw new Error('Authentication context is missing.');
  return { auth: r.auth, ...(r.correlationId ? { correlationId: r.correlationId } : {}) };
}
export function exactFields(input: Record<string, unknown>, allowed: readonly string[]) {
  const extra = Object.keys(input).find(key => !allowed.includes(key));
  if (extra) invalid(extra, 'Unexpected field.');
}
export function stepVersion(input: Record<string, unknown>) {
  if (!Number.isSafeInteger(input.expectedVersion) || Number(input.expectedVersion) < 1) invalid('expectedVersion', 'Must be a positive whole number.');
  return Number(input.expectedVersion);
}
/** One document of each required kind; optional kinds may be left out. */
export function stepEvidence(value: unknown, required: readonly string[], optional: readonly string[] = []): StepEvidence[] {
  const order = [...required, ...optional], fail = () => invalid('evidence', 'Attach one document for each of: ' + required.join(', ') + (optional.length ? '. Optional: ' + optional.join(', ') : '') + '.');
  if (!Array.isArray(value) || value.length > order.length) return fail();
  const rows = value.map((row: unknown) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return fail();
    const item = row as Record<string, unknown>;
    exactFields(item, ['kind', 'documentId']);
    return { kind: String(item.kind), documentId: financeUuid(item, 'documentId')! };
  }).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  const kinds = rows.map(row => row.kind);
  return new Set(kinds).size !== kinds.length || kinds.some(kind => !order.includes(kind)) || required.some(kind => !kinds.includes(kind)) ? fail() : rows;
}
/** PostgreSQL rolled back one of two simultaneous changes. Prisma reports that in more than one form. */
export function lostRace(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code === 'P2034' || error.code === 'P2010' && ['40001', '40P01'].includes(String(error.meta?.code));
  return error instanceof Prisma.PrismaClientUnknownRequestError && /code: "(40001|40P01)"/.test(error.message);
}
export async function withinStep<T>(prisma: PrismaService, auth: AuthenticatedUserContext, required: readonly string[], work: (tx: StepTx, auth: AuthenticatedUserContext) => Promise<T>) {
  try {
    return await withXpAuthorityRead(prisma, auth, async ({ tx, auth: live }) => {
      if (!required.every(code => live.permissions.includes(code))) throw new ForbiddenException({ code: 'PERMISSION_DENIED' });
      return work(tx, live);
    });
  } catch (error) {
    if (lostRace(error) || error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return stepConflict('FINANCE_STEP_RETRY', 'Another change happened at the same time. Reload and retry the same request.');
    }
    throw error;
  }
}
export async function projectEvidence(documents: DocumentsService, tx: StepTx, auth: AuthenticatedUserContext, projectId: string, rows: readonly StepEvidence[]): Promise<StoredEvidence[]> {
  const ids = [...new Set(rows.map(row => row.documentId))];
  const openable = await openableEvidence(documents, tx, auth, projectId, { entityType: 'PROJECT', entityId: projectId }, ids);
  if (openable.size !== ids.length) invalid('evidence', 'Every document must be active, accessible and belong to this project.');
  const files = await tx.document.findMany({ where: { id: { in: ids }, companyId: auth.companyId, isActive: true, links: { some: { entityType: 'PROJECT', entityId: projectId } } },
    select: { id: true, fileName: true, checksum: true } });
  if (files.length !== ids.length) invalid('evidence', 'Every document must be active and belong to this project.');
  return rows.map(row => { const file = files.find(f => f.id === row.documentId)!; return { ...row, fileName: file.fileName, checksum: file.checksum ?? invalid('evidence', 'Upload ' + file.fileName + ' again; it has no checksum.') }; });
}
