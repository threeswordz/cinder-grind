import { Prisma } from '@prisma/client';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { DocumentsService } from '../documents/documents.service';
import { type StepTx as Tx } from './finance-step';

// Tax and receipt papers follow the same rules as the documents screen.
export const EVIDENCE_VIEW = 'documents.document.view';

/** Which of these papers this person may open now: document access, and every source each paper is linked to. */
export async function openableDocuments(documents: DocumentsService, tx: Tx, auth: AuthenticatedUserContext, projectId: string, ids: readonly string[]): Promise<Set<string>> {
  if (!ids.length || !auth.permissions.includes(EVIDENCE_VIEW)) return new Set();
  const rows = await tx.document.findMany({ where: { id: { in: [...new Set(ids)] }, companyId: auth.companyId }, select: { id: true, links: { select: { entityType: true, entityId: true } } } });
  return new Set((await documents.filterSourceDocuments(auth, projectId, rows, tx)).map(row => row.id));
}

export type KeptPaper = Readonly<{ documentId: string; checksum: string; entityType: string; entityId: string }>;
/** Whether a saved paper is still what was accepted: active, attached to that record, and the same file. It does not depend on who asks. */
export async function currentPapers(tx: Tx, companyId: string, wanted: readonly KeptPaper[]) {
  const files = wanted.length ? await tx.document.findMany({ where: { id: { in: [...new Set(wanted.map(row => row.documentId))] }, companyId, isActive: true }, select: { id: true, checksum: true, links: { select: { entityType: true, entityId: true } } } }) : [];
  const byId = new Map(files.map(file => [file.id, file]));
  return (paper: KeptPaper) => {
    const file = byId.get(paper.documentId);
    return Boolean(file && file.checksum === paper.checksum && file.links.some(link => link.entityType === paper.entityType && link.entityId === paper.entityId));
  };
}

// Ordinary evidence must retain its owning association as well as canonical Documents authority.
// A private petty-cash receipt cannot be repurposed by adding a generic alias.
export type EvidenceOwner = { entityType: 'PROJECT' | 'PAYMENT'; entityId: string };
export async function openableEvidence(documents: DocumentsService, tx: Tx, auth: AuthenticatedUserContext, projectId: string, owner: EvidenceOwner, ids: readonly string[]) {
  if (!ids.length || !auth.permissions.includes(EVIDENCE_VIEW)) return new Set<string>();
  const rows = await tx.document.findMany({ where: { companyId: auth.companyId, id: { in: [...new Set(ids)] },
    pettyCashFile: { is: null }, links: { some: owner } }, select: { id: true, links: { select: { entityType: true, entityId: true } } } });
  return new Set((await documents.filterSourceDocuments(auth, projectId, rows, tx)).map(row => row.id));
}

export function evidenceId(value: unknown): string | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || !('documentId' in value)) return null;
  const id = value.documentId;
  return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : null;
}
export function evidenceIds(events: readonly { evidence: unknown }[]) {
  return events.flatMap(event => Array.isArray(event.evidence) ? event.evidence.flatMap(paper => evidenceId(paper) ?? []) : []);
}
export function redactEvidenceEvents<E extends { evidence: Prisma.JsonValue }>(events: readonly E[], openable: ReadonlySet<string>) {
  return events.map(event => ({ ...event, evidence: Array.isArray(event.evidence)
    ? event.evidence.filter(paper => openable.has(evidenceId(paper) ?? '')) : [] }));
}
export async function visibleEvidenceEvents<E extends { evidence: Prisma.JsonValue }>(documents: DocumentsService, tx: Tx, auth: AuthenticatedUserContext, projectId: string, owner: EvidenceOwner, events: readonly E[]) {
  return redactEvidenceEvents(events, await openableEvidence(documents, tx, auth, projectId, owner, evidenceIds(events)));
}
