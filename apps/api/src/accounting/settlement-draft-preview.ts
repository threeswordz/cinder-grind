// Disposable synthetic settlement-to-journal draft preview only.
// No bank confirmation, live account mapping, posting or persistence.
import {createHash} from 'node:crypto';
type Direction='INBOUND'|'OUTBOUND';
type Scope={companyId:string;projectId:string;counterpartyId:string;currencyCode:string};
type Payment=Scope&{id:string;direction:Direction;state:string;cancelledAt:Date|null;amount:string;approvalId:string;approvalActionId:string;approvalWorkflowId:string;approvalStepNo:number;approvedAt:string;approvalCompletedAt:string;makerId:string;checkerId:string};
type Allocation=Scope&{id:string;paymentId:string;invoiceId:string;kind:'AP'|'AR';amount:string};
type BasisEvidence={type:'APPROVAL_REFERENCE';approvalInstanceId:string|null}|{type:'CONFIRMED_ISSUED';issuanceId:string;confirmationId:string;confirmedByUserId:string;issuedByUserId:string;snapshotHash:string};
type Invoice=Scope&{id:string;kind:'AP'|'AR';basis:'APPROVED'|'LEGACY_APPROVED'|'CONFIRMED_ISSUED';basisEvidence:BasisEvidence;amount:string;approvedAllocated:string};
type Mapping={companyId:string;revisionId:string;fixtureOnly:true;debitAccountId:string;creditAccountId:string;direction:Direction};
const fail=():never=>{throw Error('SYNTHETIC_SETTLEMENT_DRAFT_HOLD');};
const id=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=200&&v.trim()===v;
function minor(v:string,allowZero=false){if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,15})(\.[0-9]{1,2})?$/.test(v))return fail();const [w,f='']=v.split('.');const n=BigInt(w!)*100n+BigInt(f.padEnd(2,'0'));if(n===0n&&!allowZero)return fail();return n;}
function money(n:bigint){return (n/100n).toString()+'.'+(n%100n).toString().padStart(2,'0');}
const timestamp=(v:unknown)=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
function invoiceBasisPin(i:Invoice){
 const evidence=i.basisEvidence;
 if(i.basis==='CONFIRMED_ISSUED'){
  if(evidence?.type!=='CONFIRMED_ISSUED'||![evidence.issuanceId,evidence.confirmationId,evidence.confirmedByUserId,evidence.issuedByUserId].every(id)||evidence.confirmedByUserId===evidence.issuedByUserId||!/^[a-f0-9]{64}$/.test(evidence.snapshotHash))return fail();
  return [evidence.type,evidence.issuanceId,evidence.confirmationId,evidence.confirmedByUserId,evidence.issuedByUserId,evidence.snapshotHash];
 }
 // Legacy source references may be absent; never fabricate historical approval.
 if(evidence?.type!=='APPROVAL_REFERENCE'||(evidence.approvalInstanceId!==null&&!id(evidence.approvalInstanceId)))return fail();
 return [evidence.type,evidence.approvalInstanceId];
}
const same=(a:Scope,b:Scope)=>a.companyId===b.companyId&&a.projectId===b.projectId&&a.counterpartyId===b.counterpartyId&&a.currencyCode===b.currencyCode;
/** Inputs are independently observed canonical populations, not a public request.
 * Restrict to fully allocated approved AP/AR payment cases; unapplied receipts
 * and subcontract settlement need explicit separate accounting decisions. */
export function reconcileCanonicalPaymentSettlement(payment:Payment,byPayment:readonly Allocation[],byInvoice:readonly Allocation[],invoices:readonly Invoice[]){
 if(![payment.id,payment.companyId,payment.projectId,payment.counterpartyId,payment.approvalId,payment.approvalActionId,payment.approvalWorkflowId,payment.makerId,payment.checkerId].every(id)||!Number.isSafeInteger(payment.approvalStepNo)||payment.approvalStepNo<1||!timestamp(payment.approvedAt)||!timestamp(payment.approvalCompletedAt)||payment.makerId===payment.checkerId||payment.currencyCode!=='THB'||payment.state!=='APPROVED'||payment.cancelledAt!==null||!['INBOUND','OUTBOUND'].includes(payment.direction))return fail();
 if(!Array.isArray(byPayment)||!Array.isArray(byInvoice)||!Array.isArray(invoices)||byPayment.length<1||byPayment.length>1000||byInvoice.length>10000||invoices.length>1000)return fail();
 const kind=payment.direction==='OUTBOUND'?'AP':'AR',total=minor(payment.amount);
 const targets=new Map<string,Invoice>(),readback=new Map<string,Allocation>(),sums=new Map<string,bigint>(),paymentTargets=new Set<string>();
 for(const i of invoices){if(!i||!id(i.id)||targets.has(i.id)||!same(i,payment)||i.kind!==kind||(kind==='AP'?i.basis!=='APPROVED':!['LEGACY_APPROVED','CONFIRMED_ISSUED'].includes(i.basis))||minor(i.approvedAllocated,true)>minor(i.amount))return fail();invoiceBasisPin(i);targets.set(i.id,i);}
 // Invoice-side population must be the complete approved allocation census
 // for each supplied invoice, including other approved payments.
 for(const a of byInvoice){if(!a||![a.id,a.paymentId,a.invoiceId].every(id)||readback.has(a.id)||!same(a,payment)||a.kind!==kind||!targets.has(a.invoiceId))return fail();const pair=JSON.stringify([a.paymentId,a.invoiceId]);if(paymentTargets.has(pair))return fail();paymentTargets.add(pair);readback.set(a.id,a);sums.set(a.invoiceId,(sums.get(a.invoiceId)??0n)+minor(a.amount));}
 for(const i of invoices)if((sums.get(i.id)??0n)!==minor(i.approvedAllocated,true))return fail();
 const seen=new Set<string>(),used=new Set<string>();let allocated=0n;
 const pins=[...byPayment].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0).map(a=>{
  if(!a||![a.id,a.invoiceId].every(id)||seen.has(a.id)||a.paymentId!==payment.id||!same(a,payment)||a.kind!==kind||!targets.has(a.invoiceId))return fail();
  const b=readback.get(a.id),n=minor(a.amount);
  if(!b||b.paymentId!==payment.id||b.invoiceId!==a.invoiceId||minor(b.amount)!==n)return fail();
  seen.add(a.id);used.add(a.invoiceId);allocated+=n;
  return {allocationId:a.id,invoiceId:a.invoiceId,amount:money(n)};
 });
 if(allocated!==total||used.size!==targets.size||[...readback.values()].some(a=>a.paymentId===payment.id&&!seen.has(a.id)))return fail();
 // Reconcile the selected payment with all approved allocations observed now.
 // These observations describe the invoice balance, without asserting bank settlement.
 const byInvoiceId = (left: typeof pins[number], right: typeof pins[number]) =>
  left.invoiceId < right.invoiceId ? -1 : left.invoiceId > right.invoiceId ? 1 : 0;
 const invoiceBalances = pins.slice().sort(byInvoiceId).map(pin => {
  const invoice = targets.get(pin.invoiceId)!;
  const totalAmount = minor(invoice.amount);
  const selected = minor(pin.amount);
  const approved = minor(invoice.approvedAllocated, true);
  return {
   invoiceId: invoice.id,
   invoiceAmount: money(totalAmount),
   selectedPaymentAllocated: pin.amount,
   otherApprovedAllocated: money(approved - selected),
   approvedAllocated: money(approved),
   outstandingAmount: money(totalAmount - approved),
  };
 });
 // Bind the complete reconciled source, not merely journal totals. Stable
 // ordering and exact minor-unit normalization make equivalent reads replayable.
 const ordered=<T extends {id:string}>(rows:readonly T[])=>[...rows].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
 const sourceHeader=[payment.companyId,payment.projectId,payment.counterpartyId,payment.currencyCode,payment.id,payment.direction,payment.approvalId,payment.approvalActionId,payment.approvalWorkflowId,payment.approvalStepNo,payment.approvedAt,payment.approvalCompletedAt,payment.makerId,payment.checkerId,money(total)];
 const sourceInvoices=ordered(invoices).map(i=>[i.id,i.kind,i.basis,invoiceBasisPin(i),money(minor(i.amount)),money(minor(i.approvedAllocated,true))]);
 const sourceAllocations=ordered(byInvoice).map(a=>[a.id,a.paymentId,a.invoiceId,a.kind,money(minor(a.amount))]);
 return {total:money(total),pins,invoiceBalances,sourceHeader,sourceInvoices,sourceAllocations};
}

/** Synthetic wrapper remains disposable-only; shared source reconciliation grants no posting authority. */
export function previewSyntheticSettlementDraft(payment:Payment,byPayment:readonly Allocation[],byInvoice:readonly Allocation[],invoices:readonly Invoice[],mapping:Mapping){
 if(process.env.NODE_ENV!=='test'||![mapping.revisionId,mapping.debitAccountId,mapping.creditAccountId].every(id)||mapping.fixtureOnly!==true||mapping.companyId!==payment.companyId||mapping.direction!==payment.direction||mapping.debitAccountId===mapping.creditAccountId)return fail();
 const {total,pins,invoiceBalances,sourceHeader,sourceInvoices,sourceAllocations}=reconcileCanonicalPaymentSettlement(payment,byPayment,byInvoice,invoices);
 const reviewPin=createHash('sha256').update(JSON.stringify([
  'SYNTHETIC_SETTLEMENT_DRAFT_V3',...sourceHeader,
  mapping.revisionId,mapping.debitAccountId,mapping.creditAccountId,sourceInvoices,sourceAllocations,pins,
 ])).digest('hex');
 const lines=[{companyId:payment.companyId,projectId:payment.projectId,accountId:mapping.debitAccountId,side:'DEBIT' as const,amount:total},{companyId:payment.companyId,projectId:payment.projectId,accountId:mapping.creditAccountId,side:'CREDIT' as const,amount:total}];
 return {state:'SYNTHETIC_SETTLEMENT_DRAFT_ONLY' as const,source:{paymentId:payment.id,approvalId:payment.approvalId,approvalActionId:payment.approvalActionId,direction:payment.direction,ruleRevisionId:mapping.revisionId,allocationPins:pins,reviewPin},currencyCode:'THB' as const,invoiceBalances,lines,totalDebit:total,totalCredit:total,bankSettlementVerified:false as const,postingAuthorized:false as const,journalPosted:false as const};
}

/** Test-only review fence for a freshly re-read preview. No posting operation. */
export function verifySyntheticSettlementDraftReview(expectedReviewPin:string, fresh:ReturnType<typeof previewSyntheticSettlementDraft>){
 if(process.env.NODE_ENV!=='test'||typeof expectedReviewPin!=='string'||!/^[a-f0-9]{64}$/.test(expectedReviewPin)||fresh.state!=='SYNTHETIC_SETTLEMENT_DRAFT_ONLY'||fresh.source.reviewPin!==expectedReviewPin||fresh.postingAuthorized!==false||fresh.journalPosted!==false||fresh.bankSettlementVerified!==false)return fail();
 return {state:'SYNTHETIC_SETTLEMENT_REVIEW_VERIFIED' as const,reviewPin:expectedReviewPin,postingAuthorized:false as const,journalPosted:false as const};
}

/** Reconcile distinct invoice balances across a selected disposable payment batch.
 * Each input is a freshly resolved preview from the same authority snapshot.
 * Invoice amounts and approved totals are counted once, not once per payment. */
export function reconcileSyntheticSettlementBatchInvoices(drafts: readonly ReturnType<typeof previewSyntheticSettlementDraft>[]) {
 if(process.env.NODE_ENV!=='test'||!Array.isArray(drafts as unknown)||drafts.length<1||drafts.length>20)return fail();
 const rows=new Map<string,{kind:'AP'|'AR';invoiceId:string;amount:bigint;approved:bigint;selected:bigint}>();
 const payments=new Set<string>();
 let companyId:string|undefined,projectId:string|undefined;
 for(const draft of drafts){
  if(draft.state!=='SYNTHETIC_SETTLEMENT_DRAFT_ONLY'||draft.postingAuthorized!==false||draft.journalPosted!==false||draft.bankSettlementVerified!==false||draft.currencyCode!=='THB'||payments.has(draft.source.paymentId))return fail();
  payments.add(draft.source.paymentId);
  const line=draft.lines[0];
  if(!line||!['INBOUND','OUTBOUND'].includes(draft.source.direction))return fail();
  companyId??=line.companyId;projectId??=line.projectId;
  if(draft.lines.some(l=>l.companyId!==companyId||l.projectId!==projectId))return fail();
  const kind=draft.source.direction==='OUTBOUND'?'AP':'AR';
  let selectedTotal=0n;
  const seen=new Set<string>();
  for(const balance of draft.invoiceBalances){
   const {invoiceId}=balance;
   if(!id(invoiceId)||seen.has(invoiceId))return fail();
   seen.add(invoiceId);
   const amount=minor(balance.invoiceAmount),approved=minor(balance.approvedAllocated,true),selected=minor(balance.selectedPaymentAllocated);
   if(selected>approved||approved>amount||minor(balance.otherApprovedAllocated,true)!==approved-selected||minor(balance.outstandingAmount,true)!==amount-approved)return fail();
   const key=JSON.stringify([kind,invoiceId]),prior=rows.get(key);
   if(prior&&(prior.amount!==amount||prior.approved!==approved||prior.selected+selected>approved))return fail();
   rows.set(key,{kind,invoiceId,amount,approved,selected:(prior?.selected??0n)+selected});
   selectedTotal+=selected;
  }
  if(selectedTotal!==minor(draft.totalDebit)||selectedTotal!==minor(draft.totalCredit))return fail();
 }
 return [...rows.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,row])=>({
  kind:row.kind,invoiceId:row.invoiceId,invoiceAmount:money(row.amount),
  selectedBatchAllocated:money(row.selected),otherApprovedAllocated:money(row.approved-row.selected),
  approvedAllocated:money(row.approved),outstandingAmount:money(row.amount-row.approved),
 }));
}

/** Gross debit/credit movements for the selected, reconciled disposable drafts.
 * This is not an operational trial balance, opening balance or posting command. */
export function reconcileSyntheticSettlementBatchAccounts(drafts: readonly ReturnType<typeof previewSyntheticSettlementDraft>[]) {
 const invoices = reconcileSyntheticSettlementBatchInvoices(drafts);
 const accounts = new Map<string, {debit: bigint; credit: bigint}>();
 let outbound = 0n, inbound = 0n;
 for (const draft of drafts) {
  const debit = draft.lines.find(line => line.side === 'DEBIT');
  const credit = draft.lines.find(line => line.side === 'CREDIT');
  if (draft.lines.length !== 2 || !debit || !credit || !id(debit.accountId) || !id(credit.accountId) ||
      debit.accountId === credit.accountId || minor(debit.amount) !== minor(draft.totalDebit) ||
      minor(credit.amount) !== minor(draft.totalCredit)) return fail();
  const amount = minor(draft.totalDebit);
  if (draft.source.direction === 'OUTBOUND') outbound += amount;
  else inbound += amount;
  for (const line of [debit, credit]) {
   const row = accounts.get(line.accountId) ?? {debit: 0n, credit: 0n};
   if (line.side === 'DEBIT') row.debit += amount;
   else row.credit += amount;
   accounts.set(line.accountId, row);
  }
 }
 const total = outbound + inbound;
 if (invoices.reduce((sum, row) => sum + minor(row.selectedBatchAllocated), 0n) !== total ||
     [...accounts.values()].reduce((sum, row) => sum + row.debit, 0n) !== total ||
     [...accounts.values()].reduce((sum, row) => sum + row.credit, 0n) !== total) return fail();
 const accountMovements = [...accounts.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  .map(([accountId, row]) => ({accountId, debit: money(row.debit), credit: money(row.credit)}));
 return {invoiceBalances: invoices, accountMovements, outboundTotal: money(outbound),
  inboundTotal: money(inbound), totalDebit: money(total), totalCredit: money(total)};
}
