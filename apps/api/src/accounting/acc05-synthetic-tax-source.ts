import {createHash} from 'node:crypto';
import type {Prisma} from '@prisma/client';
import {taxPaymentAllocationPin,type TaxPaymentAllocation} from './acc05-payment-allocation-pin';
import type {AuthenticatedUserContext} from '../auth/auth.types';
import {receivableBasis} from '../finance/client-billing-receivable-contract';
import {verifiedBillingConfirmationIds} from '../finance/client-billing-selected-confirmation';
import {accountingReadActor,accountingReadTransaction,pinAccountingAuth,type AccountingReadClient,type AccountingProjectAccess} from './acc02-canonical-read-adapter';

type Kind='SUPPLIER_INVOICE'|'CLIENT_INVOICE'|'PAYMENT';
type Selection=Readonly<{fixture:'DISPOSABLE_TAX_SOURCE_ONLY';companyId:string;projectId:string;sourceKind:Kind;sourceId:string}>;
type Row={id:string;companyId:string;projectId:string;state:string;currencyCode:string;amount:string;sourceDate:string;updatedAtExact:string;approvalInstanceId:string|null;creatorId:string;approverId:string|null;approvedAtExact:string|null;direction:string|null;cancelled:boolean;supplierId:string|null;customerId:string|null;subcontractorId:string|null};
const hold=():never=>{throw Error('ACC05_SYNTHETIC_TAX_SOURCE_HOLD');};
const uuid=(s:unknown):s is string=>typeof s==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s);
const exact=(s:unknown):s is string=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(s)&&Number.isFinite(Date.parse(s.slice(0,23)+'Z'))&&new Date(s.slice(0,23)+'Z').toISOString()===s.slice(0,23)+'Z';
const day=(s:unknown):s is string=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const approvalPermission=(kind:Kind)=>kind==='SUPPLIER_INVOICE'?'finance.supplier_invoice.view':kind==='CLIENT_INVOICE'?'finance.ar.view':'finance.payment.view';
const observationLimits={
 taxPointEstablished:false,taxBaseEstablished:false,taxDocumentVerified:false,
 settlementVerified:false,postingAuthorized:false,filingAuthorized:false,
} as const;
type TaxObservation = Readonly<{companyId:string;projectId:string;sourceKind:Kind;sourceId:string;sourceRevisionId:string;
 sourceState:'APPROVED'|'ISSUED';currencyCode:'THB';recordedAmount:string;recordedDate:string;direction:string|null;
 sourceApprovalCorroborated:boolean;sourceIssuanceCorroborated?:true;
 paymentAllocationEvidence?:ReturnType<typeof taxPaymentAllocationPin>;paymentUpdatedAtExact?:string} & typeof observationLimits>;

function pinTaxSelection(input: Selection, companyId: string): Selection {
 if (!input || input.fixture !== 'DISPOSABLE_TAX_SOURCE_ONLY' ||
     !['SUPPLIER_INVOICE','CLIENT_INVOICE','PAYMENT'].includes(input.sourceKind) ||
     input.companyId !== companyId || ![input.companyId,input.projectId,input.sourceId].every(uuid)) return hold();
 return Object.freeze({ ...input });
}

// A selected source observation, not a tax invoice, tax point or settlement.
// Legacy approval and confirmed billing issuance use their own evidence.
// Cancelled and subcontract sources remain outside this disposable path.
export async function readSyntheticTaxSource(prisma:AccountingReadClient,access:AccountingProjectAccess,request:AuthenticatedUserContext,input:Selection){
 if (process.env.NODE_ENV !== 'test') return hold();
 const auth = pinAccountingAuth(request);
 const selection = pinTaxSelection(input, auth.companyId);
 return accountingReadTransaction(prisma, tx => readTaxObservation(tx, access, auth, selection));
}

/** A bounded fixture registers multiple components from one repeatable-read
 * image. A denied, missing or contradictory source withholds the whole set. */
export async function readSyntheticTaxSourceSet(
 prisma: AccountingReadClient,
 access: AccountingProjectAccess,
 request: AuthenticatedUserContext,
 inputs: readonly Selection[],
) {
 if (process.env.NODE_ENV !== 'test' || !Array.isArray(inputs) || inputs.length === 0 || inputs.length > 32) return hold();
 const auth = pinAccountingAuth(request);
 const selections = Array.from(inputs,input => pinTaxSelection(input, auth.companyId));
 const identities = new Set(selections.map(input => `${input.sourceKind}/${input.sourceId}`));
 if (identities.size !== selections.length) return hold();

 return accountingReadTransaction(prisma, async tx => {
  const observations = [];
  for (const selection of selections) observations.push(await readTaxObservation(tx, access, auth, selection));
  return observations;
 });
}

/** Receive or recover an exact selected, authorized source set before tax
 * evidence preparation. Source revision and allocation pins are re-read in
 * one snapshot; order is presentation only. No tax basis or filing authority. */
export async function reviewSyntheticTaxSourceSet(
 prisma:AccountingReadClient,access:AccountingProjectAccess,request:AuthenticatedUserContext,
 inputs:readonly Selection[],expectedSourceSetPin?:string,
){
 if(expectedSourceSetPin!==undefined&&(typeof expectedSourceSetPin!=='string'||!/^[a-f0-9]{64}$/.test(expectedSourceSetPin)))return hold();
 const observations=await readSyntheticTaxSourceSet(prisma,access,request,inputs);
 const facts=observations.map(o=>[o.companyId,o.projectId,o.sourceKind,o.sourceId,o.sourceRevisionId,
  o.sourceState,o.currencyCode,o.recordedAmount,o.recordedDate,o.direction,o.sourceApprovalCorroborated,
  o.sourceIssuanceCorroborated??false,o.paymentAllocationEvidence?.pin??null,o.paymentUpdatedAtExact??null]);
 facts.sort((a,b)=>JSON.stringify(a)<JSON.stringify(b)?-1:JSON.stringify(a)>JSON.stringify(b)?1:0);
 const sourceSetPin=createHash('sha256').update(JSON.stringify(['ACC05_REVIEWED_TAX_SOURCE_SET_V1',facts])).digest('hex');
 if(expectedSourceSetPin!==undefined&&sourceSetPin!==expectedSourceSetPin)return hold();
 return {state:'SYNTHETIC_TAX_SOURCE_SET_REVIEWED' as const,sourceSetPin,selectedSourceCount:observations.length,
  observations,...observationLimits,writeCount:0 as const};
}

async function readTaxObservation(tx: Prisma.TransactionClient, access: AccountingProjectAccess, auth: AuthenticatedUserContext, selection: Selection) {
  if(process.env.NODE_ENV!=='test')return hold();
  const {companyId,projectId,sourceKind,sourceId}=selection;
  const actor=await accountingReadActor(tx,auth,approvalPermission(sourceKind));
  await access.assertAccess(actor,projectId,tx);
  return readAuthorizedTaxObservation(tx,actor,selection);
}

// Internal only: linked invoices use the already rehydrated payment actor's
// AP/AR view, same Company/Project and repeatable-read image. They are never
// returned as independent invoice observations to a payment-only caller.
async function readAuthorizedTaxObservation(tx:Prisma.TransactionClient,actor:AuthenticatedUserContext,selection:Selection,
 historicalPaymentRevision?:string,requireConfirmedAr=false):Promise<TaxObservation>{
  // A historical approval reconstruction is private to the cancellation
  // reader. It must never enter the ordinary current-source review path.
  const historical=historicalPaymentRevision!==undefined;
  if(historical&&(selection.sourceKind!=='PAYMENT'||!exact(historicalPaymentRevision)))return hold();
  const {companyId,projectId,sourceKind,sourceId}=selection;
  const rows=await readRows(tx,selection);
  const row=rows[0];
  if(rows.length!==1||!row||row.id!==sourceId||row.companyId!==companyId||row.projectId!==projectId||row.currencyCode!=='THB'||row.cancelled!==historical||!uuid(row.creatorId)||!exact(row.updatedAtExact)||!day(row.sourceDate)||typeof row.amount!=='string'||!/^(0|[1-9]\d{0,15})\.\d{2}$/.test(row.amount)||row.amount==='0.00')return hold();
  if(sourceKind==='CLIENT_INVOICE'&&row.state==='ISSUED')return readIssuedBillingObservation(tx,row);
  if(requireConfirmedAr&&sourceKind==='CLIENT_INVOICE')return hold();
  if(row.state!==(historical?'CANCELLED':'APPROVED')||!uuid(row.approvalInstanceId)||!uuid(row.approverId)||row.creatorId===row.approverId||!exact(row.approvedAtExact))return hold();
  if(sourceKind==='SUPPLIER_INVOICE'){
   if(!uuid(row.supplierId)||row.customerId!==null||row.subcontractorId!==null||row.direction!==null)return hold();
   const allowed=await tx.$queryRaw<{allowed:boolean}[]>`SELECT public.xp_finance_invoice_legacy_allowed(${sourceId}::uuid,${companyId}::uuid,${projectId}::uuid,${row.supplierId}::uuid) AS allowed`;
   if(allowed.length!==1||allowed[0]?.allowed!==true)return hold();
  }else if(sourceKind==='CLIENT_INVOICE'){
   if(!uuid(row.customerId)||row.supplierId!==null||row.subcontractorId!==null||row.direction!==null)return hold();
  }else{
   const outbound=row.direction==='OUTBOUND',inbound=row.direction==='INBOUND';
   if((!outbound&&!inbound)||row.subcontractorId!==null||(outbound?(!uuid(row.supplierId)||row.customerId!==null||!actor.permissions.includes('finance.ap.view')):(!uuid(row.customerId)||row.supplierId!==null||!actor.permissions.includes('finance.ar.view'))))return hold();
  }
  const approval=await tx.approvalInstance.findFirst({where:{id:row.approvalInstanceId,companyId,entityType:sourceKind,entityId:sourceId,approvalState:'APPROVED'},select:{id:true,companyId:true,entityType:true,entityId:true,approvalState:true,completedAt:true,approvalWorkflowId:true,currentStepNo:true,workflow:{select:{id:true,companyId:true,entityType:true}}}});
  if(!approval||approval.id!==row.approvalInstanceId||approval.companyId!==companyId||approval.entityType!==sourceKind||approval.entityId!==sourceId||approval.approvalState!=='APPROVED'||!approval.completedAt||!uuid(approval.approvalWorkflowId)||!Number.isSafeInteger(approval.currentStepNo)||approval.currentStepNo<1||approval.workflow.id!==approval.approvalWorkflowId||approval.workflow.companyId!==companyId||approval.workflow.entityType!==sourceKind)return hold();
  const actions=await tx.approvalAction.findMany({where:{approvalInstanceId:approval.id,action:'APPROVE',actionByUserId:row.approverId,approvalStep:{approvalWorkflowId:approval.approvalWorkflowId,stepNo:approval.currentStepNo}},select:{id:true,approvalInstanceId:true,actionByUserId:true,actionAt:true,actionByUser:{select:{id:true,companyId:true}}},take:2});
  const action=actions[0];
  if(actions.length!==1||!action||!uuid(action.id)||action.approvalInstanceId!==approval.id||action.actionByUserId!==row.approverId||action.actionByUser.id!==row.approverId||action.actionByUser.companyId!==companyId||action.actionAt.toISOString()!==row.approvedAtExact.slice(0,23)+'Z')return hold();
  const allocationEvidence=sourceKind==='PAYMENT'?await readPaymentAllocationEvidence(tx,row,actor,historical,requireConfirmedAr):null;
  const sourceRevisionId=createHash('sha256').update(JSON.stringify([allocationEvidence?'ACC05_PAYMENT_SOURCE_V3':'ACC05_SOURCE_V1',companyId,projectId,sourceKind,sourceId,historicalPaymentRevision??row.updatedAtExact,row.approvedAtExact,row.amount,row.sourceDate,row.direction,row.supplierId,row.customerId,approval.id,approval.approvalWorkflowId,approval.currentStepNo,approval.completedAt.toISOString(),action.id,...(allocationEvidence?[allocationEvidence.pin]:[])])).digest('hex');
  return {companyId,projectId,sourceKind,sourceId,sourceRevisionId,sourceState:'APPROVED' as const,currencyCode:'THB' as const,recordedAmount:row.amount,recordedDate:row.sourceDate,direction:row.direction,sourceApprovalCorroborated:true as const,...(allocationEvidence?{paymentAllocationEvidence:allocationEvidence,paymentUpdatedAtExact:historicalPaymentRevision??row.updatedAtExact}:{}),...observationLimits};
}

// Read both possible allocation tables in the same authorized transaction as
// the selected Payment. Do not filter out a wrong Company/Project/party row;
// the complete selected set must agree with the parent, or the whole read holds.
async function readPaymentAllocationEvidence(tx:Prisma.TransactionClient,row:Row,actor:AuthenticatedUserContext,historical=false,requireConfirmedAr=false){
 const {companyId,projectId,id:paymentId,direction,amount}=row;
 const counterpartyId=direction==='OUTBOUND'?row.supplierId:row.customerId;
 if((direction!=='OUTBOUND'&&direction!=='INBOUND')||!uuid(counterpartyId))return hold();
 const payment=await tx.payment.findFirst({where:{companyId,projectId,id:paymentId,state:historical?'CANCELLED':'APPROVED',cancelledAt:historical?{not:null}:null},select:{
  id:true,supplierAllocations:{take:1001,select:{id:true,paymentId:true,allocatedAmount:true,supplierInvoice:{select:{id:true,companyId:true,projectId:true,supplierId:true,currencyCode:true,totalAmount:true,state:true}}}},
  clientAllocations:{take:1001,select:{id:true,paymentId:true,allocatedAmount:true,clientInvoice:{select:{id:true,companyId:true,projectId:true,customerId:true,currencyCode:true,totalAmount:true,state:true}}}},
  subcontractAllocations:{take:1,select:{id:true}},
 }});
 if(!payment||payment.subcontractAllocations.length||payment.supplierAllocations.length+payment.clientAllocations.length>1000)return hold();
 const rawRows=[
  ...payment.supplierAllocations.map(a=>({id:a.id,paymentId:a.paymentId,kind:'SUPPLIER' as const,invoiceId:a.supplierInvoice.id,companyId:a.supplierInvoice.companyId,projectId:a.supplierInvoice.projectId,counterpartyId:a.supplierInvoice.supplierId,currencyCode:a.supplierInvoice.currencyCode,amount:a.allocatedAmount.toFixed(2),invoiceAmount:a.supplierInvoice.totalAmount.toFixed(2),invoiceState:a.supplierInvoice.state})),
  ...payment.clientAllocations.map(a=>({id:a.id,paymentId:a.paymentId,kind:'CLIENT' as const,invoiceId:a.clientInvoice.id,companyId:a.clientInvoice.companyId,projectId:a.clientInvoice.projectId,counterpartyId:a.clientInvoice.customerId,currencyCode:a.clientInvoice.currencyCode,amount:a.allocatedAmount.toFixed(2),invoiceAmount:a.clientInvoice.totalAmount.toFixed(2),invoiceState:a.clientInvoice.state})),
 ];
 const rows:TaxPaymentAllocation[]=[];
 for(const allocation of rawRows){
  // Revalidate exact reciprocal approval or issued billing evidence before
  // the allocation becomes a reviewed tax-source observation. Same total,
  // state, and invoice ID are insufficient when the underlying revision changed.
  if(allocation.companyId!==companyId||allocation.projectId!==projectId||allocation.counterpartyId!==counterpartyId||
     allocation.kind!==(direction==='OUTBOUND'?'SUPPLIER':'CLIENT')||
     !actor.permissions.includes(direction==='OUTBOUND'?'finance.ap.view':'finance.ar.view')||
     (requireConfirmedAr&&!actor.permissions.includes(direction==='OUTBOUND'?'finance.supplier_invoice.view':'finance.client_invoice.view')))return hold();
  const verified=await readAuthorizedTaxObservation(tx,actor,{fixture:'DISPOSABLE_TAX_SOURCE_ONLY',companyId,projectId,
    sourceKind:allocation.kind==='SUPPLIER'?'SUPPLIER_INVOICE':'CLIENT_INVOICE',sourceId:allocation.invoiceId},undefined,requireConfirmedAr);
  if(verified.recordedAmount!==allocation.invoiceAmount||verified.sourceState!==allocation.invoiceState)return hold();
  rows.push({...allocation,invoiceSourceRevision:verified.sourceRevisionId});
 }
 return taxPaymentAllocationPin({companyId,projectId,paymentId,direction,counterpartyId,amount},rows);
}

/** The original selected approval and its unchanged allocation membership
 * remain historical evidence after ERP cancellation. This is not a tax
 * credit note, refund, tax-base adjustment or proof of bank reversal.
 * Only the separately scoped, corroborated cancellation receipt is returned.
 */
export async function readSyntheticCancelledPaymentEvidence(prisma:AccountingReadClient,access:AccountingProjectAccess,
 request:AuthenticatedUserContext,input:Selection,previous:TaxObservation){
 if(process.env.NODE_ENV!=='test'||!previous||previous.sourceKind!=='PAYMENT'||previous.sourceState!=='APPROVED'||
  !exact(previous.paymentUpdatedAtExact)||!previous.paymentAllocationEvidence)return hold();
 const auth=pinAccountingAuth(request),selected=pinTaxSelection(input,auth.companyId),prior=structuredClone(previous);
 if(selected.sourceKind!=='PAYMENT'||prior.sourceId!==selected.sourceId||prior.companyId!==selected.companyId||
  prior.projectId!==selected.projectId||!Object.keys(observationLimits).every(k=>prior[k as keyof typeof observationLimits]===false))return hold();
 return accountingReadTransaction(prisma,async tx=>{
  const actor=await accountingReadActor(tx,auth,'finance.payment.view');
  await access.assertAccess(actor,selected.projectId,tx);
  const cancelled=await tx.payment.findFirst({where:{id:selected.sourceId,companyId:selected.companyId,projectId:selected.projectId,state:'CANCELLED'},
   select:{id:true,cancelledByUserId:true,cancelledAt:true,cancellationReason:true,approvedAt:true}});
  if(!cancelled||!uuid(cancelled.cancelledByUserId)||!cancelled.cancelledAt||!cancelled.approvedAt||
   cancelled.cancelledAt<cancelled.approvedAt||Date.parse(prior.paymentUpdatedAtExact!.slice(0,23)+'Z')>cancelled.cancelledAt.getTime()||
   !cancelled.cancellationReason)return hold();
  const audits=await tx.auditLog.findMany({where:{companyId:selected.companyId,entityType:'PAYMENT',entityId:selected.sourceId,action:'CANCEL'},
   take:2,select:{id:true,actorUserId:true,oldValues:true,newValues:true,occurredAt:true}});
  const audit=audits[0],values=audit?.newValues,old=audit?.oldValues;
  if(audits.length!==1||!audit||!uuid(audit.id)||audit.actorUserId!==cancelled.cancelledByUserId||
   !values||typeof values!=='object'||Array.isArray(values)||values.reason!==cancelled.cancellationReason||
   !old||typeof old!=='object'||Array.isArray(old)||old.state!=='APPROVED'||
   old.updatedAtExact!==prior.paymentUpdatedAtExact)return hold();
  const historical=await readAuthorizedTaxObservation(tx,actor,selected,old.updatedAtExact);
  if(historical.sourceRevisionId!==prior.sourceRevisionId||historical.recordedAmount!==prior.recordedAmount||
   historical.recordedDate!==prior.recordedDate||historical.direction!==prior.direction||
   JSON.stringify(historical.paymentAllocationEvidence)!==JSON.stringify(prior.paymentAllocationEvidence))return hold();
  const allocation=historical.paymentAllocationEvidence!;
  const cancellationPin=createHash('sha256').update(JSON.stringify(['ACC05_CANCELLED_PAYMENT_EVIDENCE_V1',selected.companyId,
   selected.projectId,selected.sourceId,prior.sourceRevisionId,allocation.pin,cancelled.cancelledAt.toISOString(),
   cancelled.cancelledByUserId,audit.id,audit.occurredAt.toISOString()])).digest('hex');
  return {state:'SYNTHETIC_PAYMENT_CANCELLATION_EVIDENCE_ONLY' as const,cancellationPin,originalSourceRevisionId:prior.sourceRevisionId,
   allocationPin:allocation.pin,retainedRecordedAllocatedAmount:allocation.recordedAllocatedAmount,recordedActiveAllocationAmount:'0.00',
   taxAdjustmentAuthorized:false as const,bankReversalVerified:false as const,...observationLimits};
 });
}

async function readIssuedBillingObservation(tx:Prisma.TransactionClient,row:Row){
 const {id:sourceId,companyId,projectId,customerId}=row;
 if(!uuid(customerId)||row.approvalInstanceId!==null||row.approverId!==null||row.approvedAtExact!==null)return hold();
 const invoice=await tx.clientInvoice.findFirst({
  where:{id:sourceId,companyId,projectId,customerId,state:'ISSUED',currencyCode:'THB'},
  select:{id:true,companyId:true,projectId:true,customerId:true,state:true,currencyCode:true,approvalInstanceId:true,
   billingIssuances:{take:2,select:{id:true,companyId:true,projectId:true,clientInvoiceId:true,confirmationId:true,
    issuedByUserId:true,snapshotHash:true,confirmation:{select:{id:true,companyId:true,projectId:true,clientInvoiceId:true,confirmedByUserId:true,snapshotHash:true}}}}},
 });
 if(!invoice)return hold();
 const verified=await verifiedBillingConfirmationIds(tx,companyId,projectId,[sourceId]);
 const audits=await tx.auditLog.findMany({
  where:{companyId,entityType:'CLIENT_INVOICE',entityId:sourceId,action:'BILLING_ISSUED'},take:2,
  select:{id:true,companyId:true,entityType:true,entityId:true,action:true,actorUserId:true,newValues:true},
 });
 if(receivableBasis({...invoice,billingConfirmationVerified:verified.has(sourceId),billingIssuanceAudits:audits})!=='CONFIRMED_ISSUED')return hold();
 const issuance=invoice.billingIssuances[0], audit=audits[0];
 if(!issuance?.confirmation||!audit)return hold();
 const sourceRevisionId=createHash('sha256').update(JSON.stringify([
  'ACC05_ISSUED_BILLING_SOURCE_V1',companyId,projectId,sourceId,customerId,row.updatedAtExact,row.amount,row.sourceDate,
  issuance.id,issuance.confirmationId,issuance.issuedByUserId,issuance.confirmation.confirmedByUserId,issuance.snapshotHash,audit.id,
 ])).digest('hex');
 return {companyId,projectId,sourceKind:'CLIENT_INVOICE' as const,sourceId,sourceRevisionId,sourceState:'ISSUED' as const,
  currencyCode:'THB' as const,recordedAmount:row.amount,recordedDate:row.sourceDate,direction:null,
  sourceApprovalCorroborated:false as const,sourceIssuanceCorroborated:true as const,...observationLimits};
}

async function readRows(tx:Prisma.TransactionClient,s:Selection):Promise<Row[]>{
 const {companyId,projectId,sourceId}=s;
 // Fixed SQL branches, bound IDs and exact timestamp precision. No dynamic table
 // interpolation. Source date and total are observations only.
 if(s.sourceKind==='SUPPLIER_INVOICE')return tx.$queryRaw<Row[]>`
 SELECT id,company_id AS "companyId",project_id AS "projectId",state,currency_code AS "currencyCode",total_amount::text AS amount,invoice_date::text AS "sourceDate",
 to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAtExact",approval_instance_id AS "approvalInstanceId",created_by_user_id AS "creatorId",approved_by_user_id AS "approverId",to_char(approved_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "approvedAtExact",
 NULL::text AS direction,false AS cancelled,supplier_id AS "supplierId",NULL::uuid AS "customerId",NULL::uuid AS "subcontractorId"
 FROM supplier_invoices WHERE company_id=${companyId}::uuid AND project_id=${projectId}::uuid AND id=${sourceId}::uuid
 `;
 if(s.sourceKind==='CLIENT_INVOICE')return tx.$queryRaw<Row[]>`
 SELECT id,company_id AS "companyId",project_id AS "projectId",state,currency_code AS "currencyCode",total_amount::text AS amount,invoice_date::text AS "sourceDate",
 to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAtExact",approval_instance_id AS "approvalInstanceId",created_by_user_id AS "creatorId",approved_by_user_id AS "approverId",to_char(approved_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "approvedAtExact",
 NULL::text AS direction,false AS cancelled,NULL::uuid AS "supplierId",customer_id AS "customerId",NULL::uuid AS "subcontractorId"
 FROM client_invoices WHERE company_id=${companyId}::uuid AND project_id=${projectId}::uuid AND id=${sourceId}::uuid
 `;
 if(s.sourceKind==='PAYMENT')return tx.$queryRaw<Row[]>`
 SELECT id,company_id AS "companyId",project_id AS "projectId",state,currency_code AS "currencyCode",amount::text,payment_date::text AS "sourceDate",
 to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAtExact",approval_instance_id AS "approvalInstanceId",created_by_user_id AS "creatorId",approved_by_user_id AS "approverId",to_char(approved_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "approvedAtExact",
 payment_direction AS direction,(cancelled_at IS NOT NULL) AS cancelled,supplier_id AS "supplierId",customer_id AS "customerId",subcontractor_id AS "subcontractorId"
 FROM payments WHERE company_id=${companyId}::uuid AND project_id=${projectId}::uuid AND id=${sourceId}::uuid
 `;
 return hold();
}


export const OPERATIONAL_TAX_REVIEW='accounting.operational.tax.review';
// Only the held Accounting review composition calls this current-source
// reader. The original synthetic entry points and cancellation hold remain
// test-gated. Legacy AR never qualifies for operational statutory review.
export async function readOperationalStatutorySources(tx:Prisma.TransactionClient,access:AccountingProjectAccess,
 auth:AuthenticatedUserContext,projectId:string,selections:readonly {sourceKind:Kind;sourceId:string}[]){
 const actor=await accountingReadActor(tx,auth,OPERATIONAL_TAX_REVIEW);
 if(!uuid(projectId)||!Array.isArray(selections)||selections.length<1||selections.length>32||
   new Set(selections.map(s=>s.sourceKind+'/'+s.sourceId)).size!==selections.length)return hold();
 await access.assertAccess(actor,projectId,tx);
 const company=await tx.company.findFirst({where:{id:actor.companyId,isActive:true,baseCurrencyCode:'THB'},select:{id:true}});
 if(!company)return hold();
 const observations:TaxObservation[]=[];
 for(const selected of selections){
  if(!uuid(selected.sourceId)||!['SUPPLIER_INVOICE','CLIENT_INVOICE','PAYMENT'].includes(selected.sourceKind)||
     !actor.permissions.includes(approvalPermission(selected.sourceKind))||
     (selected.sourceKind==='SUPPLIER_INVOICE'&&!actor.permissions.includes('finance.ap.view'))||
     (selected.sourceKind==='CLIENT_INVOICE'&&!actor.permissions.includes('finance.client_invoice.view')))return hold();
  observations.push(await readAuthorizedTaxObservation(tx,actor,{fixture:'DISPOSABLE_TAX_SOURCE_ONLY',companyId:actor.companyId,
   projectId,sourceKind:selected.sourceKind,sourceId:selected.sourceId},undefined,true));
 }
 return observations;
}
