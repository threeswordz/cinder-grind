import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { SyntheticLedgerService } from './synthetic-ledger.service';
import { settlementBatchCommandPin } from './settlement-batch-command';
import type { AuthenticatedUserContext } from '../auth/auth.types';
import { withXpAuthorityRead } from '../authorization/xp-authority-transaction';
import type { PrismaService } from '../prisma/prisma.service';
import type { ProjectAccessService } from '../projects/project-access.service';
import { approvedInvoicePaymentWhere, supplierPaymentEvidence, clientReceiptEvidence } from '../finance/supplier-payment-evidence';
import { receivableBasis } from '../finance/client-billing-receivable-contract';
import { verifiedBillingConfirmationIds } from '../finance/client-billing-selected-confirmation';
import { previewSyntheticSettlementDraft, verifySyntheticSettlementDraftReview, reconcileSyntheticSettlementBatchAccounts } from './settlement-draft-preview';

import {
  reconcileSyntheticSettlementJournalDraft,
  reconcileSyntheticSettlementLedgerBoundary,
  type SyntheticSettlementJournalDraft,
} from './settlement-ledger-boundary';

type Mapping=Parameters<typeof previewSyntheticSettlementDraft>[4];
type Allocation=Parameters<typeof previewSyntheticSettlementDraft>[1][number];
type Invoice=Parameters<typeof previewSyntheticSettlementDraft>[3][number];
type Fixture=Readonly<{companyId:string;projectId:string;paymentId:string;mapping:Mapping}>;
const hold=():never=>{throw Error('SYNTHETIC_SETTLEMENT_DRAFT_HOLD');};
const paymentFields={id:true,companyId:true,projectId:true,currencyCode:true,paymentDirection:true,state:true,cancelledAt:true,amount:true,paymentNumber:true,supplierId:true,customerId:true,subcontractorId:true} as const satisfies Prisma.PaymentSelect;
const selectedConfirmation={id:true,companyId:true,projectId:true,clientInvoiceId:true,confirmedByUserId:true,snapshotHash:true} as const;
const approvedTotal=(rows:readonly {allocatedAmount:Prisma.Decimal}[])=>{
 if(rows.length>1000)return hold();
 return rows.reduce((n,r)=>n.plus(r.allocatedAmount),new Prisma.Decimal(0));
};
function pinSettlementFixture(request: AuthenticatedUserContext, fixture: Fixture): Fixture {
 if(process.env.NODE_ENV!=='test'||request.companyId!==fixture.companyId||fixture.mapping.companyId!==fixture.companyId||fixture.mapping.fixtureOnly!==true)return hold();
 return Object.freeze({...fixture, mapping:Object.freeze({...fixture.mapping})});
}

/** Canonical read-only source extraction; caller must hold the current Company authority transaction.
 * This supplies evidence, not permission to post or an account mapping. */
export async function readCanonicalPaymentSettlementSource(
  tx: Prisma.TransactionClient, auth: AuthenticatedUserContext, access: ProjectAccessService,
  selection: Readonly<{companyId:string;projectId:string;paymentId:string;direction:'INBOUND'|'OUTBOUND'}>,
) {
  const {companyId,projectId,paymentId,direction}=selection;
  const permission=direction==='OUTBOUND'?'finance.ap.view':'finance.ar.view';
  if(companyId!==auth.companyId||!['OUTBOUND','INBOUND'].includes(direction)||!auth.permissions.includes('finance.payment.view')||!auth.permissions.includes(permission))return hold();
  await access.assertAccess(auth,projectId,tx);
  const company=await tx.company.findFirst({where:{id:companyId,isActive:true,baseCurrencyCode:'THB'},select:{id:true}});
  if(!company)return hold();
  const payment=await tx.payment.findFirst({where:{id:paymentId,companyId,projectId},select:{...paymentFields,paymentDate:true,approvalInstanceId:true,createdByUserId:true,approvedByUserId:true,approvedAt:true,decidedAt:true,
    approvalInstance:{select:{id:true,companyId:true,entityType:true,entityId:true,approvalWorkflowId:true,approvalState:true,currentStepNo:true,completedAt:true}},
    supplierAllocations:{take:1001,select:{id:true,paymentId:true,supplierInvoiceId:true,allocatedAmount:true}},
    clientAllocations:{take:1001,select:{id:true,paymentId:true,clientInvoiceId:true,allocatedAmount:true}},
    subcontractAllocations:{take:1,select:{id:true}}}});
  if(!payment||payment.state!=='APPROVED'||payment.cancelledAt!==null||payment.currencyCode!=='THB'||payment.paymentDirection!==direction||!payment.approvedByUserId||payment.approvedByUserId===payment.createdByUserId||!payment.approvedAt||!payment.decidedAt||payment.approvedAt.getTime()!==payment.decidedAt.getTime()||payment.subcontractorId!==null||payment.subcontractAllocations.length)return hold();
  const approval=payment.approvalInstance;
  if(!approval||approval.id!==payment.approvalInstanceId||approval.companyId!==companyId||approval.entityType!=='PAYMENT'||approval.entityId!==paymentId||approval.approvalState!=='APPROVED'||!approval.completedAt)return hold();
  const actions=await tx.approvalAction.findMany({where:{approvalInstanceId:approval.id,approvalStep:{approvalWorkflowId:approval.approvalWorkflowId,stepNo:approval.currentStepNo},action:'APPROVE',actionByUserId:payment.approvedByUserId,paymentDecisionOrder:{not:null}},take:2,select:{id:true,actionAt:true,actionByUser:{select:{id:true,companyId:true}}}});
  const decision=actions[0];
  if(actions.length!==1||!decision||decision.actionAt.getTime()!==payment.approvedAt.getTime()||decision.actionByUser.id!==payment.approvedByUserId||decision.actionByUser.companyId!==companyId)return hold();
  const kind=direction==='OUTBOUND'?'AP':'AR';
  const counterpartyId=kind==='AP'?payment.supplierId:payment.customerId;
  if(!counterpartyId||(kind==='AP'?payment.customerId!==null||payment.clientAllocations.length:payment.supplierId!==null||payment.supplierAllocations.length))return hold();
  const scope={companyId,projectId,counterpartyId,currencyCode:'THB'};
  const byPayment:Allocation[]=kind==='AP'?payment.supplierAllocations.map(a=>({...scope,kind,id:a.id,paymentId:a.paymentId,invoiceId:a.supplierInvoiceId,amount:a.allocatedAmount.toFixed()})):payment.clientAllocations.map(a=>({...scope,kind,id:a.id,paymentId:a.paymentId,invoiceId:a.clientInvoiceId,amount:a.allocatedAmount.toFixed()}));
  if(!byPayment.length||byPayment.length>1000)return hold();
  const ids=[...new Set(byPayment.map(a=>a.invoiceId))].sort(),invoices:Invoice[]=[],byInvoice:Allocation[]=[];
  for(const id of ids){
   if(kind==='AP'){
    const i=await tx.supplierInvoice.findFirst({where:{id,companyId,projectId,supplierId:counterpartyId,state:'APPROVED',currencyCode:'THB'},select:{id:true,companyId:true,projectId:true,supplierId:true,state:true,currencyCode:true,totalAmount:true,approvalInstanceId:true,paymentAllocations:{where:approvedInvoicePaymentWhere,take:1001,select:{allocatedAmount:true}}}});
    if(!i)return hold();
    const allowed=await tx.$queryRaw<{allowed:boolean}[]>`SELECT public.xp_finance_invoice_legacy_allowed(${id}::uuid,${companyId}::uuid,${projectId}::uuid,${counterpartyId}::uuid) AS allowed`;
    if(allowed.length!==1||allowed[0]?.allowed!==true)return hold();
    const rows=await tx.supplierPaymentAllocation.findMany({where:{supplierInvoiceId:id},take:1001,select:{id:true,paymentId:true,supplierInvoiceId:true,allocatedAmount:true,payment:{select:paymentFields}}});
    const evidence=supplierPaymentEvidence({...i,approvedAllocated:approvedTotal(i.paymentAllocations)},rows);
    invoices.push({...scope,id,kind,basis:'APPROVED',basisEvidence:{type:'APPROVAL_REFERENCE',approvalInstanceId:i.approvalInstanceId},amount:evidence.invoiceAmount,approvedAllocated:evidence.approvedAllocated});
    for(const a of rows){if(a.paymentId!==a.payment.id)return hold();if(a.payment.state==='APPROVED')byInvoice.push({...scope,kind,id:a.id,paymentId:a.paymentId,invoiceId:a.supplierInvoiceId,amount:a.allocatedAmount.toFixed()});}
   }else{
    const i=await tx.clientInvoice.findFirst({where:{id,companyId,projectId,customerId:counterpartyId,currencyCode:'THB'},select:{id:true,companyId:true,projectId:true,customerId:true,state:true,currencyCode:true,totalAmount:true,approvalInstanceId:true,
     billingIssuances:{take:2,select:{id:true,companyId:true,projectId:true,clientInvoiceId:true,confirmationId:true,issuedByUserId:true,snapshotHash:true,confirmation:{select:selectedConfirmation}}},
     receiptAllocations:{where:approvedInvoicePaymentWhere,take:1001,select:{allocatedAmount:true}}}});
    if(!i)return hold();
    const verified=i.state==='ISSUED'?await verifiedBillingConfirmationIds(tx,companyId,projectId,[id]):new Set<string>();
    const audits=i.state==='ISSUED'?await tx.auditLog.findMany({where:{companyId,entityType:'CLIENT_INVOICE',entityId:id,action:'BILLING_ISSUED'},take:2,select:{companyId:true,entityType:true,entityId:true,action:true,actorUserId:true,newValues:true}}):[];
    const basis=receivableBasis({...i,billingConfirmationVerified:verified.has(id),billingIssuanceAudits:audits});
    if(basis!=='LEGACY_APPROVED'&&basis!=='CONFIRMED_ISSUED')return hold();
    const rows=await tx.clientReceiptAllocation.findMany({where:{clientInvoiceId:id},take:1001,select:{id:true,paymentId:true,clientInvoiceId:true,allocatedAmount:true,payment:{select:paymentFields}}});
    const evidence=clientReceiptEvidence({...i,approvedAllocated:approvedTotal(i.receiptAllocations)},rows);
    const issued=i.billingIssuances[0];
    let basisEvidence:Invoice['basisEvidence'];
    if(basis==='CONFIRMED_ISSUED'){
     if(!issued?.confirmation)return hold();
     basisEvidence={type:'CONFIRMED_ISSUED',issuanceId:issued.id,confirmationId:issued.confirmationId,confirmedByUserId:issued.confirmation.confirmedByUserId,issuedByUserId:issued.issuedByUserId,snapshotHash:issued.snapshotHash};
    }else basisEvidence={type:'APPROVAL_REFERENCE',approvalInstanceId:i.approvalInstanceId};
    invoices.push({...scope,id,kind,basis,basisEvidence,amount:evidence.invoiceAmount,approvedAllocated:evidence.approvedAllocated});
    for(const a of rows){if(a.paymentId!==a.payment.id)return hold();if(a.payment.state==='APPROVED')byInvoice.push({...scope,kind,id:a.id,paymentId:a.paymentId,invoiceId:a.clientInvoiceId,amount:a.allocatedAmount.toFixed()});}
   }
   if(byInvoice.length>10000)return hold();
  }
  return {payment:{...scope,id:paymentId,direction,state:payment.state,cancelledAt:payment.cancelledAt,amount:payment.amount.toFixed(),approvalId:approval.id,approvalActionId:decision.id,approvalWorkflowId:approval.approvalWorkflowId,approvalStepNo:approval.currentStepNo,approvedAt:payment.approvedAt.toISOString(),approvalCompletedAt:approval.completedAt.toISOString(),makerId:payment.createdByUserId,checkerId:payment.approvedByUserId},byPayment,byInvoice,invoices,paymentDate:payment.paymentDate.toISOString().slice(0,10)};
}

/** Disposable-only composition remains fenced, even with shared evidence extraction. */
async function readFencedSettlementDraft(
  tx:Prisma.TransactionClient, auth:AuthenticatedUserContext, access:ProjectAccessService,
  fixture:Fixture, requireLedger:boolean,
) {
  if(process.env.NODE_ENV!=='test'||(requireLedger&&!auth.permissions.includes('accounting.synthetic.view')))return hold();
  const source=await readCanonicalPaymentSettlementSource(tx,auth,access,{companyId:fixture.companyId,projectId:fixture.projectId,paymentId:fixture.paymentId,direction:fixture.mapping.direction});
  return previewSyntheticSettlementDraft(source.payment,source.byPayment,source.byInvoice,source.invoices,fixture.mapping);
}

export async function readSyntheticSettlementDraft(prisma:PrismaService,access:ProjectAccessService,request:AuthenticatedUserContext,fixture:Fixture){
 const pinned = pinSettlementFixture(request, fixture);
 return withXpAuthorityRead(prisma, request, ({tx, auth}) => readFencedSettlementDraft(tx, auth, access, pinned, false));
}

type LedgerSelection = Readonly<{ periodId: string; fixturePostingDate: string }>;

/** Read the persisted fixture GL rule, period and accounts in the same snapshot as the Payment. */
async function readFencedSettlementLedger(
  tx: Prisma.TransactionClient, auth: AuthenticatedUserContext, access: ProjectAccessService,
  fixture: Fixture, selection: LedgerSelection,
) {
  const {companyId,projectId}=fixture,{periodId,fixturePostingDate}=selection;
  const revisionId=fixture.mapping.revisionId,accountIds=[fixture.mapping.debitAccountId,fixture.mapping.creditAccountId];
  const draft = await readFencedSettlementDraft(tx, auth, access, fixture, true);
  const period=await tx.glPeriod.findFirst({where:{id:periodId,companyId},select:{id:true,companyId:true,startDate:true,endDate:true,closedAt:true}});
  const rule=await tx.glRuleRevision.findFirst({where:{id:revisionId,companyId,sourceType:'SYNTHETIC_GENERAL',evidenceReference:'DISPOSABLE_NATIVE_TEST_ONLY'},select:{id:true,companyId:true,ruleCode:true,version:true,sourceType:true,evidenceReference:true,syntheticMapping:true}});
  const accounts=await tx.glAccount.findMany({where:{id:{in:accountIds},companyId,isActive:true},take:3,select:{id:true,companyId:true,code:true,accountType:true,isActive:true}});
  if(!period||!rule)return hold();
  const boundary = reconcileSyntheticSettlementLedgerBoundary(
    draft, companyId, projectId, periodId, fixturePostingDate, period, rule, accounts,
  );
  return {draft, boundary};
}

export async function readSyntheticSettlementLedgerBoundary(
  prisma: PrismaService, access: ProjectAccessService, request: AuthenticatedUserContext,
  fixture: Fixture, selection: LedgerSelection,
) {
  const pinned = pinSettlementFixture(request, fixture);
  const selectedPeriod = Object.freeze({...selection});
  return withXpAuthorityRead(prisma, request, async ({tx, auth}) =>
    (await readFencedSettlementLedger(tx, auth, access, pinned, selectedPeriod)).boundary);
}

export async function reviewCurrentSyntheticSettlementJournalDraft(
  prisma: PrismaService, access: ProjectAccessService, request: AuthenticatedUserContext,
  fixture: Fixture, selection: LedgerSelection, proposed: SyntheticSettlementJournalDraft,
  expectedReviewPin?: string,
) {
  const pinned = pinSettlementFixture(request, fixture);
  const selectedPeriod = Object.freeze({...selection});
  return withXpAuthorityRead(prisma, request, async ({tx, auth}) => {
    const {draft, boundary} = await readFencedSettlementLedger(tx, auth, access, pinned, selectedPeriod);
    return reconcileSyntheticSettlementJournalDraft(draft, boundary, proposed, expectedReviewPin);
  });
}

const persistedJournalHold = (): never => { throw Error('SYNTHETIC_PERSISTED_SETTLEMENT_JOURNAL_HOLD'); };

/** Stay inside the caller's authority snapshot when reconciling one saved revision. */
async function readFencedPersistedSettlementJournalDraft(
  tx: Prisma.TransactionClient, auth: AuthenticatedUserContext, access: ProjectAccessService,
  pinned: Fixture, selectedPeriod: LedgerSelection, draftId: string,
  custody?: Readonly<{makerUserId:string; version:number; commandPin:string}>,
) {
  const {companyId, paymentId} = pinned;
  const sourceEventKey = `SYNTHETIC:${paymentId}`;
  const {draft, boundary} = await readFencedSettlementLedger(tx, auth, access, pinned, selectedPeriod);
  const saved = await tx.glJournalDraft.findFirst({
    where: {companyId, sourceEventKey}, orderBy: {version: 'desc'},
    select: {id: true, version: true, periodId: true, ruleRevisionId: true, postingDate: true,
      makerUserId: true, lines: true, journal: {select: {id: true}}},
  });
  if (!saved || saved.id !== draftId || saved.periodId !== boundary.periodId ||
      saved.ruleRevisionId !== boundary.ruleRevisionId ||
      saved.postingDate.toISOString() !== `${boundary.fixturePostingDate}T00:00:00.000Z` ||
      saved.journal || !Array.isArray(saved.lines) || saved.lines.length !== draft.lines.length) {
    return persistedJournalHold();
  }
  const posted = await tx.glJournal.findUnique({
    where: {companyId_sourceEventKey: {companyId, sourceEventKey}}, select: {id: true},
  });
  const saves = await tx.auditLog.findMany({
    where: {companyId, entityType: 'GL_SYNTHETIC_DRAFT', entityId: saved.id, action: 'SAVE'},
    take: 2, select: {id: true, actorUserId: true, newValues: true},
  });
  const audit = saves[0];
  const evidence = audit?.newValues;
  if (posted || saves.length !== 1 || !audit || audit.actorUserId !== saved.makerUserId ||
      !evidence || typeof evidence !== 'object' || Array.isArray(evidence) ||
      evidence.sourceEventKey !== sourceEventKey || evidence.version !== saved.version ||
      (custody !== undefined && (saved.makerUserId !== custody.makerUserId || saved.version !== custody.version ||
        evidence.batchCommandPin !== custody.commandPin || Object.keys(evidence).length !== 3))) {
    return persistedJournalHold();
  }
  const lines = saved.lines.map<SyntheticSettlementJournalDraft['lines'][number]>((line, index) => {
    if (!line || typeof line !== 'object' || Array.isArray(line) ||
        typeof line.projectId !== 'string' || typeof line.accountId !== 'string' ||
        typeof line.amount !== 'string' || (line.side !== 'DEBIT' && line.side !== 'CREDIT')) {
      return persistedJournalHold();
    }
    return {companyId, lineId: `${saved.id}_${index + 1}`, projectId: line.projectId,
      accountId: line.accountId, side: line.side, amount: line.amount};
  });
  const review = reconcileSyntheticSettlementJournalDraft(draft, boundary, {
    ...selectedPeriod, fixture: 'DISPOSABLE_SETTLEMENT_JOURNAL_DRAFT_ONLY',
    draftId: saved.id, paymentId, ruleRevisionId: saved.ruleRevisionId,
    currencyCode: 'THB', boundaryReviewPin: boundary.reviewPin, lines,
  });
  const reviewPin = createHash('sha256').update(JSON.stringify([
    'SYNTHETIC_PERSISTED_SETTLEMENT_JOURNAL_V1', review.reviewPin, sourceEventKey,
    saved.version, saved.makerUserId, audit.id,
  ])).digest('hex');
  return {review: {...review, reviewPin, draftId: saved.id, draftVersion: saved.version}, draft};
}

/** Reconcile the selected, current saved revision to the Payment in the same authority snapshot. */
export async function reviewPersistedSyntheticSettlementJournalDraft(
  prisma: PrismaService, access: ProjectAccessService, request: AuthenticatedUserContext,
  fixture: Fixture, selection: LedgerSelection, draftId: string, expectedReviewPin?: string,
) {
  const pinned = pinSettlementFixture(request, fixture);
  const selectedPeriod = Object.freeze({...selection});
  return withXpAuthorityRead(prisma, request, async ({tx, auth}) => {
    const {review} = await readFencedPersistedSettlementJournalDraft(tx, auth, access, pinned, selectedPeriod, draftId);
    if (expectedReviewPin !== undefined && expectedReviewPin !== review.reviewPin) return persistedJournalHold();
    return review;
  });
}

type SettlementJournalEntry = Readonly<{fixture: Fixture; proposed: SyntheticSettlementJournalDraft}>;
const batchHold = (): never => { throw Error('SYNTHETIC_SETTLEMENT_JOURNAL_BATCH_HOLD'); };
const maxBatchPayments = 20;

/** Review one explicit Project and period selection atomically, with one proposed draft per Payment. */
export async function reviewCurrentSyntheticSettlementJournalBatch(
  prisma: PrismaService, access: ProjectAccessService, request: AuthenticatedUserContext,
  projectId: string, selection: LedgerSelection, entries: readonly SettlementJournalEntry[],
  expectedReviewPin?: string,
) {
  if (process.env.NODE_ENV !== 'test' || !Array.isArray(entries) ||
      entries.length < 1 || entries.length > maxBatchPayments) return batchHold();
  const selectedPeriod = Object.freeze({...selection});
  const paymentIds = new Set<string>();
  const draftIds = new Set<string>();
  const selected = entries.map(({fixture, proposed}: SettlementJournalEntry) => {
    const pinned = pinSettlementFixture(request, fixture);
    if (pinned.projectId !== projectId || proposed?.paymentId !== pinned.paymentId ||
        paymentIds.has(pinned.paymentId) || draftIds.has(proposed.draftId) ||
        !Array.isArray(proposed.lines) || proposed.lines.length !== 2) return batchHold();
    paymentIds.add(pinned.paymentId);
    draftIds.add(proposed.draftId);
    return {pinned, proposed: {...proposed, lines: proposed.lines.map(line => ({...line}))}};
  });
  selected.sort((left, right) => left.pinned.paymentId < right.pinned.paymentId ? -1 : 1);

  return withXpAuthorityRead(prisma, request, async ({tx, auth}) => {
    const pins: string[] = [];
    const drafts: ReturnType<typeof previewSyntheticSettlementDraft>[] = [];
    for (const {pinned, proposed} of selected) {
      const {draft, boundary} = await readFencedSettlementLedger(tx, auth, access, pinned, selectedPeriod);
      const review = reconcileSyntheticSettlementJournalDraft(draft, boundary, proposed);
      pins.push(review.reviewPin);
      drafts.push(draft);
    }
    const summary = reconcileSyntheticSettlementBatchAccounts(drafts);
    const reviewPin = createHash('sha256').update(JSON.stringify([
      'SYNTHETIC_SETTLEMENT_JOURNAL_BATCH_V3', auth.companyId, projectId,
      selectedPeriod.periodId, selectedPeriod.fixturePostingDate, pins, summary,
    ])).digest('hex');
    if (expectedReviewPin !== undefined && expectedReviewPin !== reviewPin) return batchHold();
    return {
      state: 'SYNTHETIC_SETTLEMENT_JOURNAL_BATCH_RECONCILED' as const,
      reviewPin, draftCount: pins.length, ...summary,
      bankSettlementVerified: false as const, postingAuthorized: false as const, journalPosted: false as const,
    };
  });
}

type SavedSettlementJournalEntry = Readonly<{fixture: Fixture; draftId: string}>;
const savedBatchHold = (): never => { throw Error('SYNTHETIC_PERSISTED_SETTLEMENT_JOURNAL_BATCH_HOLD'); };

/** Tie the selected saved drafts to current AP/AR and GL evidence in one disposable snapshot. */
export async function reviewPersistedSyntheticSettlementJournalBatch(
  prisma: PrismaService, access: ProjectAccessService, request: AuthenticatedUserContext,
  projectId: string, selection: LedgerSelection, entries: readonly SavedSettlementJournalEntry[],
  expectedReviewPin?: string,
) {
  if (process.env.NODE_ENV !== 'test' || !Array.isArray(entries) ||
      entries.length < 1 || entries.length > maxBatchPayments) return savedBatchHold();

  const selectedPeriod = Object.freeze({...selection});
  const paymentIds = new Set<string>();
  const draftIds = new Set<string>();
  const selected = entries.map(({fixture, draftId}: SavedSettlementJournalEntry) => {
    const pinned = pinSettlementFixture(request, fixture);
    if (pinned.projectId !== projectId || paymentIds.has(pinned.paymentId) || draftIds.has(draftId)) {
      return savedBatchHold();
    }
    paymentIds.add(pinned.paymentId);
    draftIds.add(draftId);
    return {pinned, draftId};
  }).sort((left, right) => left.pinned.paymentId.localeCompare(right.pinned.paymentId));

  return withXpAuthorityRead(prisma, request, async ({tx, auth}) => {
    const pins: string[] = [];
    const drafts: ReturnType<typeof previewSyntheticSettlementDraft>[] = [];
    for (const {pinned, draftId} of selected) {
      const {review, draft} = await readFencedPersistedSettlementJournalDraft(tx, auth, access, pinned, selectedPeriod, draftId);
      pins.push(review.reviewPin);
      drafts.push(draft);
    }
    const summary = reconcileSyntheticSettlementBatchAccounts(drafts);
    const reviewPin = createHash('sha256').update(JSON.stringify([
      'SYNTHETIC_PERSISTED_SETTLEMENT_JOURNAL_BATCH_V3', auth.companyId, projectId,
      selectedPeriod.periodId, selectedPeriod.fixturePostingDate, pins, summary,
    ])).digest('hex');
    if (expectedReviewPin !== undefined && expectedReviewPin !== reviewPin) return savedBatchHold();
    return {
      state: 'SYNTHETIC_PERSISTED_SETTLEMENT_JOURNAL_BATCH_RECONCILED' as const,
      reviewPin, draftCount: pins.length, ...summary,
      bankSettlementVerified: false as const, postingAuthorized: false as const, journalPosted: false as const,
    };
  });
}

type SettlementDraftSave = Readonly<{
  fixture: Fixture;
  draftId: string;
  expectedVersion: number;
  expectedBoundaryReviewPin: string;
}>;

const saveBatchHold = (): never => { throw Error('SYNTHETIC_SETTLEMENT_BATCH_SAVE_HOLD'); };
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Actual atomic, append-only GL draft preparation from persisted approved
 * AP/AR source evidence. No caller-supplied journal amounts, no posting and
 * no bank clearance assertion. A stale source, scope, period or revision
 * aborts the entire batch including SAVE audit rows. Test-only composition. */
async function currentSyntheticSettlementJournalBatch(
  prisma: PrismaService, access: ProjectAccessService, request: AuthenticatedUserContext,
  projectId: string, selection: LedgerSelection, entries: readonly SettlementDraftSave[],
  expectedSaveReceiptPin?: string,
) {
  if (process.env.NODE_ENV !== 'test' || !uuid.test(projectId) ||
      !Array.isArray(entries) || entries.length < 1 || entries.length > maxBatchPayments) return saveBatchHold();
  const selectedPeriod = Object.freeze({...selection});
  const paymentIds = new Set<string>(), draftIds = new Set<string>();
  const selected = entries.map(e => {
    if (!e || !uuid.test(e.draftId) || !Number.isSafeInteger(e.expectedVersion) ||
        e.expectedVersion < 0 || e.expectedVersion >= 2147483647 ||
        !/^[0-9a-f]{64}$/.test(e.expectedBoundaryReviewPin)) return saveBatchHold();
    const pinned = pinSettlementFixture(request,e.fixture);
    if (!uuid.test(pinned.paymentId) || pinned.projectId !== projectId ||
        paymentIds.has(pinned.paymentId) || draftIds.has(e.draftId)) return saveBatchHold();
    paymentIds.add(pinned.paymentId); draftIds.add(e.draftId);
    return {...e,pinned};
  }).sort((a,b)=>a.pinned.paymentId.localeCompare(b.pinned.paymentId));
  return withXpAuthorityRead(prisma,request,async scope => {
    const {tx,auth}=scope;
    if (!auth.permissions.includes('accounting.synthetic.draft') ||
        (expectedSaveReceiptPin !== undefined && !auth.permissions.includes('accounting.synthetic.view'))) return saveBatchHold();
    const commandPin=settlementBatchCommandPin(auth.companyId,auth.userId,projectId,selectedPeriod.periodId,selectedPeriod.fixturePostingDate,
      selected.map(({pinned,draftId,expectedVersion,expectedBoundaryReviewPin})=>({paymentId:pinned.paymentId,draftId,expectedVersion,expectedBoundaryReviewPin})));
    const sources=[];
    // Resolve the complete selected batch before the first write.
    for (const entry of selected) {
      const {draft,boundary}=await readFencedSettlementLedger(tx,auth,access,entry.pinned,selectedPeriod);
      if (boundary.reviewPin !== entry.expectedBoundaryReviewPin) return saveBatchHold();
      sources.push({entry,draft,boundary});
    }
    const receipts=[];
    for (const {entry,draft,boundary} of sources) {
      if (expectedSaveReceiptPin === undefined) {
        const ledger = new SyntheticLedgerService(prisma,new AuditService(prisma),{
          companyId:auth.companyId,ruleRevisionId:boundary.ruleRevisionId,projectIds:[projectId],
        });
        await ledger.saveFencedDraft(scope,commandPin,{
          draftId:entry.draftId,expectedVersion:entry.expectedVersion,
          command:{sourceEventKey:'SYNTHETIC:'+entry.pinned.paymentId,
            periodId:boundary.periodId,ruleRevisionId:boundary.ruleRevisionId,postingDate:boundary.fixturePostingDate,
            lines:draft.lines.map(({accountId,projectId,side,amount})=>({accountId,projectId,side,amount}))},
        });
      }
      // Recover only this exact batch's latest immutable member and SAVE
      // audit. A single superseded/mismatched member withholds all receipts.
      const readback=await readFencedPersistedSettlementJournalDraft(tx,auth,access,entry.pinned,selectedPeriod,entry.draftId,
        {makerUserId:auth.userId,version:entry.expectedVersion+1,commandPin});
      if (readback.draft.source.reviewPin!==draft.source.reviewPin) return saveBatchHold();
      receipts.push({paymentId:entry.pinned.paymentId,draftId:entry.draftId,draftVersion:readback.review.draftVersion,reviewPin:readback.review.reviewPin});
    }
    const summary=reconcileSyntheticSettlementBatchAccounts(sources.map(s=>s.draft));
    const batchPin=createHash('sha256').update(JSON.stringify([
      'SYNTHETIC_SETTLEMENT_BATCH_SAVE_V2',commandPin,receipts,summary,
    ])).digest('hex');
    if (expectedSaveReceiptPin !== undefined && batchPin !== expectedSaveReceiptPin) return saveBatchHold();
    return {reviewPin:batchPin,receipts,...summary,
      bankSettlementVerified:false as const,postingAuthorized:false as const,journalPosted:false as const};
  });
}

export async function saveCurrentSyntheticSettlementJournalBatch(
  prisma: PrismaService, access: ProjectAccessService, request: AuthenticatedUserContext,
  projectId: string, selection: LedgerSelection, entries: readonly SettlementDraftSave[],
) {
  const receipt=await currentSyntheticSettlementJournalBatch(prisma,access,request,projectId,selection,entries);
  return {state:'SYNTHETIC_SETTLEMENT_DRAFT_BATCH_SAVED' as const,...receipt};
}

/** Recover the exact committed batch without repeating SAVE. The original
 * source boundary, maker, command pin, current draft version and audit must
 * still match. No claim of bank settlement or authorized posting. */
export async function recoverCurrentSyntheticSettlementJournalBatch(
  prisma: PrismaService, access: ProjectAccessService, request: AuthenticatedUserContext,
  projectId: string, selection: LedgerSelection, entries: readonly SettlementDraftSave[], expectedSaveReceiptPin:string,
) {
  if(typeof expectedSaveReceiptPin!=='string'||!/^[a-f0-9]{64}$/.test(expectedSaveReceiptPin))return saveBatchHold();
  const receipt=await currentSyntheticSettlementJournalBatch(prisma,access,request,projectId,selection,entries,expectedSaveReceiptPin);
  return {state:'SYNTHETIC_SETTLEMENT_DRAFT_BATCH_RECOVERED' as const,...receipt,writeCount:0 as const};
}

/** Re-resolve current persisted sources and authorization; never accept a
 * caller-supplied preview as proof. Disposable test-only review, no posting. */
export async function verifyCurrentSyntheticSettlementDraft(prisma:PrismaService,access:ProjectAccessService,request:AuthenticatedUserContext,fixture:Fixture,expectedReviewPin:string){
 const current=await readSyntheticSettlementDraft(prisma,access,request,fixture);
 return verifySyntheticSettlementDraftReview(expectedReviewPin,current);
}

/** Re-read settlement and fixture GL facts in one current authority fence. */
export async function verifyCurrentSyntheticSettlementLedgerBoundary(prisma:PrismaService,access:ProjectAccessService,request:AuthenticatedUserContext,fixture:Fixture,selection:Readonly<{periodId:string;fixturePostingDate:string}>,expectedReviewPin:string){
 const current=await readSyntheticSettlementLedgerBoundary(prisma,access,request,fixture,selection);
 if(typeof expectedReviewPin!=='string'||!/^[a-f0-9]{64}$/.test(expectedReviewPin)||current.reviewPin!==expectedReviewPin)return hold();
 return {state:'SYNTHETIC_SETTLEMENT_LEDGER_BOUNDARY_VERIFIED' as const,reviewPin:current.reviewPin,postingAuthorized:false as const,journalPosted:false as const,bankSettlementVerified:false as const};
}
