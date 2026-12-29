import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { DocumentsService } from '../documents/documents.service';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { EVIDENCE_VIEW, openableDocuments } from './finance-evidence-access';
import { stepConflict as conflict, stepDenied as denied, stepDigest, stepMissing, withinStep, type StepContext, type StepEvidence, type StepTx as Tx, type StoredEvidence } from './finance-step';
import { chequeInvalid as invalid } from './payment-cheque-contract';
import { assertTaxFits, replayTaxRecord, taxActions, taxKinds, type TaxAction, type TaxCommand, type TaxKind, type TaxRecord } from './tax-record-contract';

type Auth = AuthenticatedUserContext;
type Source = Readonly<{ id: string; projectId: string; projectCode: string; number: string; reference: string | null; date: string; amount: Prisma.Decimal; open: boolean; partyId: string; party: string; partyTaxId: string | null; partyAddress: string | null }>;
/** Holds the payer's tax number and address for the certificate, kept by an administrator. */
export const TAX_IDENTITY_SETTING = 'finance.company_tax_identity';
const LIMIT = 500;
const day = (value: Date) => value.toISOString().slice(0, 10);
const project = { select: { projectCode: true } } as const;

@Injectable()
export class TaxRecordService {
  constructor(private readonly prisma: PrismaService, private readonly access: ProjectAccessService, private readonly audit: AuditService, private readonly documents: DocumentsService) {}

  async read(auth: Auth, kind: TaxKind, id: string) {
    return withinStep(this.prisma, auth, [taxKinds[kind].view], async (tx, live) => this.view(tx, live, kind, await this.source(tx, live, kind, id), await this.record(tx, live, kind, id)));
  }

  async command(context: StepContext, kind: TaxKind, id: string, action: TaxAction, input: TaxCommand) {
    const rule = taxKinds[kind], bodyDigest = stepDigest([kind, action, id, input]);
    return withinStep(this.prisma, context.auth, [rule.view, rule.edit], async (tx, auth) => {
      await this.lock(tx, auth.companyId, kind, id);
      const source = await this.source(tx, auth, kind, id), record = await this.record(tx, auth, kind, id), prior = record.chain.steps.find(step => step.requestKey === input.requestKey);
      if (prior) {
        if (prior.actorUserId !== auth.userId || prior.bodyDigest !== bodyDigest) conflict('IDEMPOTENCY_KEY_REUSED', 'This request key was already used for a different tax record.');
        return this.view(tx, auth, kind, source, record);
      }
      // Choosing papers, or replacing the ones a record holds, needs the right to open documents.
      if (action !== 'REMOVE' && (input.evidence.length || record.chain.steps.at(-1)?.evidence.length) && !auth.permissions.includes(EVIDENCE_VIEW)) denied('EVIDENCE_ACCESS_REQUIRED', 'You need document access to choose or replace papers.');
      if (record.version !== input.expectedVersion || !(taxActions[action].from as readonly string[]).includes(record.state)) conflict('TAX_RECORD_STALE', 'This tax record has changed. Reload and review it.');
      // A record can always be taken out, even after its invoice or payment was cancelled.
      if (action !== 'REMOVE' && !source.open) conflict('TAX_SOURCE_NOT_APPROVED', 'Only an approved invoice or payment can carry a tax record.');
      if (input.details) assertTaxFits(kind, input.details, source.amount);
      if (kind === 'wht-paid' && input.details?.applies) await this.assertNumberFree(tx, auth.companyId, id, input.details.documentNumber);
      const evidence = await this.evidence(tx, auth, rule.attachedTo, source, input.evidence);
      await this.audit.record({ ...context, auth, entityType: rule.entity, entityId: id, action, newValues: { projectId: source.projectId, partyId: source.partyId, sourceAmount: source.amount.toFixed(2), version: record.version + 1, state: taxActions[action].to,
        previousEventId: record.chain.steps.at(-1)?.id ?? null, note: input.note, details: input.details, evidence, requestKey: input.requestKey, bodyDigest } }, tx);
      const saved = await this.record(tx, auth, kind, id);
      if (saved.version !== record.version + 1) conflict('TAX_RECORD_STALE', 'This tax record has changed. Reload and review it.');
      return this.view(tx, auth, kind, source, saved);
    });
  }

  /** One calendar month for the Company, limited to the projects this person may see. */
  async report(auth: Auth, kinds: readonly TaxKind[], month: string) {
    return withinStep(this.prisma, auth, kinds.map(kind => taxKinds[kind].view), async (tx, live) => {
      const scope = await this.access.scopeWhere(live, tx), [visible, all] = await Promise.all([tx.project.count({ where: scope }), tx.project.count({ where: { companyId: live.companyId } })]);
      return { month, allProjects: visible === all, sections: await this.sections(tx, live, kinds, month) };
    });
  }
  /** The papers chosen by the latest entry of each record. For a caller that holds the transaction and checks access itself. */
  async chosenPapers(tx: Tx, companyId: string, kind: TaxKind, ids: string[]) {
    const events = await tx.auditLog.findMany({ where: { companyId, entityType: taxKinds[kind].entity, entityId: { in: ids } }, select: { id: true, entityId: true, action: true, actorUserId: true, occurredAt: true, newValues: true } });
    return ids.flatMap(id => (replayTaxRecord(kind, events.filter(event => event.entityId === id)).chain.steps.at(-1)?.evidence ?? []).map(paper => ({ sourceId: id, documentId: paper.documentId, checksum: paper.checksum })));
  }
  /** For a caller that already checked the permissions and holds the transaction. */
  async sections(tx: Tx, auth: Auth, kinds: readonly TaxKind[], month: string) {
    const visible = await tx.project.findMany({ where: await this.access.scopeWhere(auth, tx), select: { id: true } }), sections = [];
    for (const kind of kinds) sections.push(await this.section(tx, auth, kind, month, visible.map(row => row.id)));
    return sections;
  }

  private async section(tx: Tx, auth: Auth, kind: TaxKind, month: string, projectIds: string[]) {
    const latest = await tx.$queryRaw<Array<{ id: string; month: string | null; repeated: boolean }>>`
      SELECT entity_id::text AS id, v->'details'->>'reportMonth' AS month,
        v->'details'->>'applies'='true' AND count(*) OVER (PARTITION BY v->>'partyId', v->'details'->>'applies', upper(v->'details'->>'documentNumber')) > 1 AS repeated
      FROM (SELECT DISTINCT ON (entity_id) entity_id, new_values AS v FROM audit_logs WHERE company_id=${auth.companyId}::uuid AND entity_type=${taxKinds[kind].entity} ORDER BY entity_id, (new_values->>'version')::int DESC) latest
      WHERE v->>'state'='RECORDED'`;
    const chosen = latest.filter(row => row.month === month), start = new Date(month + '-01T00:00:00.000Z'), end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1)), done = new Set(latest.map(row => row.id));
    const [sources, inMonth, events] = await Promise.all([this.sources(tx, auth.companyId, kind, { id: { in: chosen.map(row => row.id) }, projectId: { in: projectIds } }, false), this.sources(tx, auth.companyId, kind, { projectId: { in: projectIds } }, true, { gte: start, lt: end }),
      tx.auditLog.findMany({ where: { companyId: auth.companyId, entityType: taxKinds[kind].entity, entityId: { in: chosen.map(row => row.id) } }, select: { id: true, entityId: true, action: true, actorUserId: true, occurredAt: true, newValues: true } })]);
    const rows = sources.flatMap(source => {
      const record = replayTaxRecord(kind, events.filter(event => event.entityId === source.id)), details = record.details;
      return details?.applies ? [{ ...this.describe(source), version: record.version, details, repeated: chosen.find(row => row.id === source.id)!.repeated, cancelled: !source.open }] : [];
    }).sort((a, b) => a.details.documentDate < b.details.documentDate ? -1 : a.details.documentDate > b.details.documentDate ? 1 : a.details.documentNumber < b.details.documentNumber ? -1 : 1);
    // A cancelled payment stays visible but is never added up.
    const counted = rows.filter(row => !row.cancelled), sum = (pick: (row: typeof rows[number]) => string | null) => counted.reduce((total, row) => total.plus(pick(row) ?? 0), new Prisma.Decimal(0)).toFixed(2);
    const missing = inMonth.filter(source => !done.has(source.id));
    return { kind, canRecord: auth.permissions.includes(taxKinds[kind].edit), rows, totals: { count: counted.length, base: sum(row => row.details.base), tax: sum(row => row.details.tax), untaxed: taxKinds[kind].vat ? sum(row => row.details.untaxed) : null },
      missing: missing.slice(0, LIMIT).map(source => this.describe(source)), missingCount: missing.length };
  }

  private describe({ amount, open: _open, ...source }: Source) { return { ...source, amount: amount.toFixed(2) }; }

  private async sources(tx: Tx, companyId: string, kind: TaxKind, where: { id?: string | { in: string[] }; projectId?: { in: string[] } }, openOnly: boolean, date?: { gte: Date; lt: Date }): Promise<Source[]> {
    const party = { select: { id: true, registrationNumber: true, address: true } } as const;
    if (kind === 'input-vat') return (await tx.supplierInvoice.findMany({ where: { ...where, companyId, ...(openOnly ? { state: 'APPROVED' } : {}), ...(date ? { invoiceDate: date } : {}) }, orderBy: [{ invoiceDate: 'asc' }, { id: 'asc' }],
      include: { project, supplier: { select: { ...party.select, supplierName: true } } } })).map(row => ({ id: row.id, projectId: row.projectId, projectCode: row.project.projectCode, number: row.supplierInvoiceNumber, reference: row.supplierReference, date: day(row.invoiceDate),
        amount: row.totalAmount, open: row.state === 'APPROVED', partyId: row.supplier.id, party: row.supplier.supplierName, partyTaxId: row.supplier.registrationNumber, partyAddress: row.supplier.address }));
    if (kind === 'output-vat') return (await tx.clientInvoice.findMany({ where: { ...where, companyId, ...(openOnly ? { state: { in: ['ISSUED', 'APPROVED'] } } : {}), ...(date ? { invoiceDate: date } : {}) }, orderBy: [{ invoiceDate: 'asc' }, { id: 'asc' }],
      include: { project, customer: { select: { ...party.select, customerName: true } } } })).map(row => ({ id: row.id, projectId: row.projectId, projectCode: row.project.projectCode, number: row.clientInvoiceNumber, reference: null, date: day(row.invoiceDate),
        amount: row.totalAmount, open: ['ISSUED', 'APPROVED'].includes(row.state), partyId: row.customer.id, party: row.customer.customerName, partyTaxId: row.customer.registrationNumber, partyAddress: row.customer.address }));
    return (await tx.payment.findMany({ where: { ...where, companyId, paymentDirection: kind === 'wht-paid' ? 'OUTBOUND' : 'INBOUND', ...(openOnly ? { state: 'APPROVED' } : {}), ...(date ? { paymentDate: date } : {}) }, orderBy: [{ paymentDate: 'asc' }, { id: 'asc' }],
      include: { project, supplier: { select: { ...party.select, supplierName: true } }, subcontractor: { select: { ...party.select, subcontractorName: true } }, customer: { select: { ...party.select, customerName: true } } } })).flatMap(row => {
      const other = row.supplier ?? row.subcontractor ?? row.customer;
      return other ? [{ id: row.id, projectId: row.projectId, projectCode: row.project.projectCode, number: row.paymentNumber, reference: row.reference, date: day(row.paymentDate), amount: row.amount, open: row.state === 'APPROVED', partyId: other.id,
        party: row.supplier?.supplierName ?? row.subcontractor?.subcontractorName ?? row.customer!.customerName, partyTaxId: other.registrationNumber, partyAddress: other.address }] : [];
    });
  }

  private async source(tx: Tx, auth: Auth, kind: TaxKind, id: string): Promise<Source> {
    const [row] = await this.sources(tx, auth.companyId, kind, { id }, false);
    if (!row) return stepMissing('TAX_SOURCE_NOT_FOUND');
    await this.access.assertAccess(auth, row.projectId, tx);
    return row;
  }

  private async record(tx: Tx, auth: Auth, kind: TaxKind, id: string) {
    return replayTaxRecord(kind, await tx.auditLog.findMany({ where: { companyId: auth.companyId, entityType: taxKinds[kind].entity, entityId: id }, select: { id: true, action: true, actorUserId: true, occurredAt: true, newValues: true } }));
  }

  // The invoice or payment row is the lock, so two people cannot write the same record at once.
  private async lock(tx: Tx, companyId: string, kind: TaxKind, id: string) {
    if (kind === 'input-vat') await tx.$queryRaw`SELECT id FROM supplier_invoices WHERE id=${id}::uuid AND company_id=${companyId}::uuid FOR UPDATE`;
    else if (kind === 'output-vat') await tx.$queryRaw`SELECT id FROM client_invoices WHERE id=${id}::uuid AND company_id=${companyId}::uuid FOR UPDATE`;
    else await tx.$queryRaw`SELECT id FROM payments WHERE id=${id}::uuid AND company_id=${companyId}::uuid FOR UPDATE`;
  }

  // Our own certificate numbers are never used twice: a number stays with the payment that carried it, also after that record was
  // corrected or removed. The Serializable transaction refuses two people taking one number together.
  private async assertNumberFree(tx: Tx, companyId: string, id: string, number: string) {
    const taken = await tx.$queryRaw<unknown[]>`
      SELECT 1 FROM audit_logs WHERE company_id=${companyId}::uuid AND entity_type=${taxKinds['wht-paid'].entity} AND entity_id<>${id}::uuid
        AND upper(new_values->'details'->>'documentNumber')=upper(${number}) LIMIT 1`;
    if (taken.length) conflict('TAX_CERTIFICATE_NUMBER_USED', 'This certificate number is already used for another payment.');
  }

  private async evidence(tx: Tx, auth: Auth, entityType: string, source: Source, rows: readonly StepEvidence[]): Promise<StoredEvidence[]> {
    if (!rows.length) return [];
    const ids = [...new Set(rows.map(row => row.documentId))], files = await tx.document.findMany({ where: { id: { in: ids }, companyId: auth.companyId, isActive: true, links: { some: { entityType, entityId: source.id } } }, select: { id: true, fileName: true, checksum: true } });
    const openable = await openableDocuments(this.documents, tx, auth, source.projectId, ids);
    // One answer for a missing paper and a restricted one, so nothing is learned about it.
    if (files.length !== ids.length || !ids.every(id => openable.has(id))) invalid('evidence', 'Every document must be active and attached to this invoice or payment.');
    return rows.map(row => { const file = files.find(f => f.id === row.documentId)!; return { ...row, fileName: file.fileName, checksum: file.checksum ?? invalid('evidence', 'Upload ' + file.fileName + ' again; it has no checksum.') }; });
  }

  private async view(tx: Tx, auth: Auth, kind: TaxKind, source: Source, record: TaxRecord) {
    const [people, company, setting] = await Promise.all([tx.user.findMany({ where: { companyId: auth.companyId, id: { in: [...new Set(record.chain.steps.map(step => step.actorUserId))] } }, select: { id: true, displayName: true } }),
      tx.company.findUniqueOrThrow({ where: { id: auth.companyId }, select: { companyName: true } }), tx.systemSetting.findUnique({ where: { companyId_settingKey: { companyId: auth.companyId, settingKey: TAX_IDENTITY_SETTING } }, select: { settingValue: true } })]);
    const identity = (setting?.settingValue && typeof setting.settingValue === 'object' && !Array.isArray(setting.settingValue) ? setting.settingValue : {}) as Record<string, unknown>, text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : null;
    const mayEdit = auth.permissions.includes(taxKinds[kind].edit);
    const openable = await openableDocuments(this.documents, tx, auth, source.projectId, record.chain.steps.flatMap(step => step.evidence.map(paper => paper.documentId)));
    return { kind, source: this.describe(source), company: { name: company.companyName, taxId: text(identity.taxId), address: text(identity.address) }, state: record.state, version: record.version, details: record.details,
      actions: !mayEdit ? [] : record.state === 'RECORDED' ? [...(source.open ? ['correct'] : []), 'remove'] : source.open ? ['record'] : [],
      events: record.chain.steps.map(step => ({ id: step.id, action: step.action, note: step.note, details: step.saved.details ?? null, recordedAt: step.occurredAt, actor: people.find(row => row.id === step.actorUserId) ?? { id: step.actorUserId, displayName: '—' },
        evidence: step.evidence.filter(paper => openable.has(paper.documentId)).map(({ kind: name, documentId, fileName }) => ({ kind: name, documentId, fileName })) })) };
  }
}
