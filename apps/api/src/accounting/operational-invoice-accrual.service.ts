import {createHash} from 'node:crypto';
import type {Prisma} from '@prisma/client';
import type {AuthenticatedUserContext} from '../auth/auth.types';
import type {PrismaService} from '../prisma/prisma.service';
import type {ProjectAccessService} from '../projects/project-access.service';
import {accountingReadActor,accountingReadTransaction,pinAccountingAuth} from './acc02-canonical-read-adapter';
import {readApSourceAudit} from './accounting-source-audit-reader';
import {readApApprovalActionEvidence} from './acc02-approval-action-evidence';
import {receivableBasis} from '../finance/client-billing-receivable-contract';
import {verifiedBillingConfirmationIds} from '../finance/client-billing-selected-confirmation';
import {OPERATIONAL_GL_PREVIEW,OPERATIONAL_GL_POST,pinGlWriterCredentials,type GlWriterCredentials} from './operational-gl-policy';
import {withXpAuthorityRead} from '../authorization/xp-authority-transaction';
import {INVOICE_RULE_REVIEW,INVOICE_VALIDATE,invoiceRuleDate,pinInvoiceRuleSelection,pinInvoiceValidationCommand,type InvoiceRuleSelection,type InvoiceValidationCommand} from './operational-invoice-rule';
import {thbSatang,satangText} from './ledger-contract';
import {OPERATIONAL_TAX_REVIEW,readOperationalStatutorySources} from './acc05-synthetic-tax-source';
import {pinTaxReview,reviewTaxEvidence} from './operational-financial-review';
import {DECLARED_VAT_DISPOSITION,pinInvoiceVatEvidence,pinInvoiceVatValidation,verifyVatAllocation,type InvoiceVatEvidence,type InvoiceVatValidation,type VatAllocationReceipt} from './operational-invoice-vat';
import {readInvoiceRule} from './operational-invoice-rule.service';
import {pinInvoiceAccrualCommand,projectInvoiceAccrualReview,verifyInvoiceAccrualReview,type InvoiceAccrualCommand,type InvoiceAccrualSource} from './operational-invoice-accrual';

const hold=():never=>{throw Error('OPERATIONAL_INVOICE_ACCRUAL_HOLD');};
const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const day=(d:Date)=>d.toISOString().slice(0,10);
const select={id:true,companyId:true,projectId:true,currencyCode:true,invoiceDate:true,updatedAt:true,state:true,totalAmount:true} as const;
type InvoicePlan={companyId:string;projectId:string;invoiceId:string;kind:'AP'|'AR';revisionId:string;periodId:string;postingDate:string;amount:string;makerId:string;checkerId:string;debitAccountId:string;creditAccountId:string;ruleDigest:string;taxPolicyReference:string;periodClosed:boolean;sourcePin:string};
type VatPlan=InvoicePlan&{vatAllocation:VatAllocationReceipt;taxReviewPin:string};
const itemSelect={id:true,companyId:true,projectId:true,lineNo:true,amount:true,updatedAt:true} as const;

/** Internal review and protected Accounting validation/automatic journal workflow. Customer issuance provenance is checked
 * using the existing immutable confirmation/audit contract. Legacy AR is held
 * pending approved opening/recognition policy. Held API only; no live grants. */
export class OperationalInvoiceAccrualService{
 constructor(private readonly prisma:PrismaService,private readonly access:ProjectAccessService){}
 private async source(tx:Prisma.TransactionClient,cmd:Pick<InvoiceAccrualCommand,'companyId'|'projectId'|'invoiceId'|'kind'>):Promise<InvoiceAccrualSource>{
  const {companyId,projectId,invoiceId,kind}=cmd;
  const where={companyId,projectId,id:invoiceId};
  if(kind==='AP'){
   const h=await tx.supplierInvoice.findFirst({where,select:{...select,supplierId:true}});
   if(!h||h.state!=='APPROVED'||h.currencyCode!=='THB')return hold();
   const allowed=await tx.$queryRaw<{allowed:boolean}[]>`SELECT public.xp_finance_invoice_legacy_allowed(${invoiceId}::uuid,${companyId}::uuid,${projectId}::uuid,${h.supplierId}::uuid) AS allowed`;
   if(allowed.length!==1||allowed[0]?.allowed!==true)return hold();
   const audit=await readApSourceAudit(tx,h);
   const actions=await readApApprovalActionEvidence(tx,companyId,audit);
   if(audit.status!=='SOURCE_RECORDED'||actions.status!=='TERMINAL_STEP_ACTOR_CORROBORATED'||!audit.approvalInstanceId||!audit.approvedAt||
     !audit.approvedByUserId||!actions.terminalStepActorActionId)return hold();
   const items=await tx.supplierInvoiceItem.findMany({where:{companyId,projectId,supplierInvoiceId:invoiceId},select:{...itemSelect,supplierInvoiceId:true,purchaseOrderLineId:true,goodsReceiptItemId:true,wbsId:true,costCodeId:true},orderBy:{lineNo:'asc'},take:1001});
   return {companyId:h.companyId,projectId:h.projectId,invoiceId:h.id,counterpartyId:h.supplierId,kind,currencyCode:'THB',invoiceDate:day(h.invoiceDate),updatedAt:h.updatedAt.toISOString(),amount:h.totalAmount.toFixed(),
    authorization:{type:'AP_APPROVAL',sourceId:audit.approvalInstanceId,actionId:actions.terminalStepActorActionId,makerId:audit.creatorUserId,checkerId:audit.approvedByUserId,observedAt:audit.approvedAt,sourceDigest:digest([audit,actions,items.map(i=>[i.id,i.purchaseOrderLineId,i.goodsReceiptItemId,i.wbsId,i.costCodeId])])},
    items:items.map(i=>({...i,invoiceId:i.supplierInvoiceId,amount:i.amount.toFixed(),updatedAt:i.updatedAt.toISOString()}))};
  }
  const h=await tx.clientInvoice.findFirst({where,select:{...select,customerId:true,approvalInstanceId:true,billingIssuances:{take:2,select:{id:true,companyId:true,projectId:true,clientInvoiceId:true,confirmationId:true,issuedByUserId:true,snapshotHash:true,issuedAt:true,confirmation:{select:{id:true,companyId:true,projectId:true,clientInvoiceId:true,confirmedByUserId:true,snapshotHash:true}}}}}});
  if(!h||h.state!=='ISSUED'||h.currencyCode!=='THB')return hold();
  const verified=await verifiedBillingConfirmationIds(tx,companyId,projectId,[invoiceId]);
  const audits=await tx.auditLog.findMany({where:{companyId,entityType:'CLIENT_INVOICE',entityId:invoiceId,action:'BILLING_ISSUED'},take:2,select:{companyId:true,entityType:true,entityId:true,action:true,actorUserId:true,newValues:true}});
  const issuance=h.billingIssuances[0];
  if(receivableBasis({...h,billingConfirmationVerified:verified.has(invoiceId),billingIssuanceAudits:audits})!=='CONFIRMED_ISSUED'||!issuance?.confirmation)return hold();
  const items=await tx.clientInvoiceItem.findMany({where:{companyId,projectId,clientInvoiceId:invoiceId},select:{...itemSelect,clientInvoiceId:true},orderBy:{lineNo:'asc'},take:1001});
  return {companyId:h.companyId,projectId:h.projectId,invoiceId:h.id,counterpartyId:h.customerId,kind,currencyCode:'THB',invoiceDate:day(h.invoiceDate),updatedAt:h.updatedAt.toISOString(),amount:h.totalAmount.toFixed(),
   authorization:{type:'AR_CONFIRMED_ISSUANCE',sourceId:issuance.confirmationId,actionId:issuance.id,makerId:issuance.confirmation.confirmedByUserId,checkerId:issuance.issuedByUserId,observedAt:issuance.issuedAt.toISOString(),sourceDigest:digest([issuance.snapshotHash,issuance.id,issuance.confirmationId])},
   items:items.map(i=>({...i,invoiceId:i.clientInvoiceId,amount:i.amount.toFixed(),updatedAt:i.updatedAt.toISOString()}))};
 }
 async preview(request:AuthenticatedUserContext,raw:InvoiceAccrualCommand){
  const cmd=pinInvoiceAccrualCommand(raw),pinned=pinAccountingAuth(request);
  if(cmd.companyId!==pinned.companyId)return hold();
  return accountingReadTransaction(this.prisma,async tx=>{
   const actor=await accountingReadActor(tx,pinned,OPERATIONAL_GL_PREVIEW);
   return this.reviewInside(tx,actor,cmd);
  });
 }
 private async assertScope(tx:Prisma.TransactionClient,actor:AuthenticatedUserContext,cmd:Pick<InvoiceAccrualCommand,'companyId'|'projectId'|'kind'>){
   const required=cmd.kind==='AP'?['finance.ap.view','finance.supplier_invoice.view']:['finance.ar.view','finance.client_invoice.view'];
   if(actor.companyId!==cmd.companyId||!actor.permissions.includes(OPERATIONAL_GL_PREVIEW)||!required.every(p=>actor.permissions.includes(p)))return hold();
   await this.access.assertAccess(actor,cmd.projectId,tx);
   const company=await tx.company.findFirst({where:{id:cmd.companyId,isActive:true,baseCurrencyCode:'THB'},select:{id:true}});
   if(!company)return hold();
 }
 private async reviewInside(tx:Prisma.TransactionClient,actor:AuthenticatedUserContext,cmd:InvoiceAccrualCommand,source?:InvoiceAccrualSource){
   await this.assertScope(tx,actor,cmd);
   const date=new Date(cmd.proposedPostingDate+'T00:00:00.000Z');
   const periods=await tx.glPeriod.findMany({where:{companyId:cmd.companyId,startDate:{lte:date},endDate:{gte:date}},take:2,select:{id:true,companyId:true,startDate:true,endDate:true,closedAt:true}});
   const p=periods[0];
   if(periods.length!==1||!p||p.id!==cmd.periodId||p.closedAt!==null)return hold();
   const accounts=await tx.glAccount.findMany({where:{companyId:cmd.companyId,id:{in:[cmd.debitAccountId,cmd.creditAccountId]}},select:{id:true,companyId:true,isActive:true,code:true,name:true,accountType:true}});
   const existing=await tx.glJournal.findUnique({where:{companyId_sourceEventKey:{companyId:cmd.companyId,sourceEventKey:'OPERATIONAL_INVOICE:'+cmd.kind+':'+cmd.invoiceId}},select:{id:true}});
   if(existing)return hold();
   return projectInvoiceAccrualReview(cmd,source??await this.source(tx,cmd),{period:{id:p.id,companyId:p.companyId,startDate:day(p.startDate),endDate:day(p.endDate),closed:false},accounts,existingEvent:false});
 }
 /** Apply an independently approved mapping/date revision to canonical invoice
  * evidence. Accounting tax verification and protected posting remain held. */
 async mappedPreview(request:AuthenticatedUserContext,raw:InvoiceRuleSelection,rawCredentials:GlWriterCredentials){
   const selection=pinInvoiceRuleSelection(raw),c=pinGlWriterCredentials(rawCredentials);
   if(selection.companyId!==request.companyId)return hold();
   return withXpAuthorityRead(this.prisma,request,async({tx,auth:a})=>{
     return this.mappedInside(tx,a,selection,c);
   });
 }
 private async mappedInside(tx:Prisma.TransactionClient,a:AuthenticatedUserContext,selection:InvoiceRuleSelection,c:GlWriterCredentials){
     await this.assertScope(tx,a,selection);
     if(!a.permissions.includes(INVOICE_RULE_REVIEW))return hold();
     const rule=await readInvoiceRule(tx,a,c,selection.projectId,selection.revisionId);
     const source=await this.source(tx,selection),date=invoiceRuleDate(rule,source);
     const revision=await tx.glRuleRevision.findFirst({where:{id:rule.revisionId,companyId:selection.companyId},select:{ruleCode:true,version:true,sourceType:true,evidenceReference:true,syntheticMapping:true}});
     if(!revision||revision.sourceType!=='OPERATIONAL_INVOICE_ACCRUAL'||revision.ruleCode!==rule.ruleCode||revision.version!==rule.version||
        revision.evidenceReference!=='ACC_D01_INVOICE_RULE_V1:'+rule.policyDigest||revision.syntheticMapping!==null)return hold();
     const d=new Date(date+'T00:00:00.000Z');
     const periods=await tx.glPeriod.findMany({where:{companyId:selection.companyId,startDate:{lte:d},endDate:{gte:d},closedAt:null},select:{id:true},take:2});
     if(periods.length!==1||!periods[0])return hold();
     const cmd=pinInvoiceAccrualCommand({companyId:selection.companyId,projectId:selection.projectId,invoiceId:selection.invoiceId,kind:selection.kind,
       periodId:periods[0].id,proposedPostingDate:date,debitAccountId:rule.debitAccountId,creditAccountId:rule.creditAccountId});
     const review=await this.reviewInside(tx,a,cmd,source);
     return {...review,state:'APPROVED_MAPPING_REVIEW_ONLY' as const,mappingApproved:true as const,ruleRevisionId:rule.revisionId,
       ruleDigest:rule.policyDigest,taxPolicyReference:rule.taxPolicyReference,...(rule.vatAllocation?{vatAllocation:rule.vatAllocation}:{}),reviewPin:digest(['ACC_D01_MAPPED_REVIEW_V1',review.reviewPin,rule.policyDigest])};
 }
 private async validationPlan(tx:Prisma.TransactionClient,a:AuthenticatedUserContext,c:GlWriterCredentials,s:InvoiceRuleSelection){
   await this.assertScope(tx,a,s);
   const rows=await tx.$queryRaw<{value:InvoicePlan}[]>`SELECT gl_operational_private.invoice_plan(${a.companyId}::uuid,${s.projectId}::uuid,${a.userId}::uuid,${a.sessionId}::uuid,${c.sessionToken},${c.csrfToken},${s.invoiceId}::uuid,${s.kind},${s.revisionId}::uuid) AS value`;
   const p=rows[0]?.value;
   if(rows.length!==1||!p||p.companyId!==s.companyId||p.projectId!==s.projectId||p.invoiceId!==s.invoiceId||p.kind!==s.kind||
      p.revisionId!==s.revisionId||! /^[a-f0-9]{64}$/.test(p.sourcePin))return hold();
   return p;
 }
 private async assertPlanMatchesReview(tx:Prisma.TransactionClient,a:AuthenticatedUserContext,c:GlWriterCredentials,s:InvoiceRuleSelection,p:Awaited<ReturnType<OperationalInvoiceAccrualService['validationPlan']>>){
   const review=await this.mappedInside(tx,a,s,c);
   if(p.periodClosed||p.periodId!==review.periodId||p.postingDate!==review.proposedPostingDate||p.ruleDigest!==review.ruleDigest||
      p.taxPolicyReference!==review.taxPolicyReference||thbSatang(p.amount)!==thbSatang(review.invoiceTotal)||
      p.debitAccountId!==review.lines[0]?.accountId||p.creditAccountId!==review.lines[1]?.accountId)return hold();
   return review;
 }
 async validationPreview(request:AuthenticatedUserContext,raw:InvoiceRuleSelection,rawCredentials:GlWriterCredentials){
   const s=pinInvoiceRuleSelection(raw),c=pinGlWriterCredentials(rawCredentials);
   if(s.companyId!==request.companyId)return hold();
   return withXpAuthorityRead(this.prisma,request,async({tx,auth:a})=>{
     const plan=await this.validationPlan(tx,a,c,s);
     const review=await this.assertPlanMatchesReview(tx,a,c,s,plan);
     if(review.vatAllocation)return hold();
     return {...review,sourcePin:plan.sourcePin,accountingValidated:false as const};
   });
 }
 /** One Accounting validation command automatically seals the journal, with
  * no second invoice/billing approval or independent "Post" operation.
  * Only explicitly attested gross-only treatment is admitted; other tax
  * allocations remain held. The DB independently derives and verifies all facts. */
 async validateAndPost(request:AuthenticatedUserContext,raw:InvoiceValidationCommand,rawCredentials:GlWriterCredentials){
   const v=pinInvoiceValidationCommand(raw),s=v.selection,c=pinGlWriterCredentials(rawCredentials);
   if(s.companyId!==request.companyId)return hold();
   return withXpAuthorityRead(this.prisma,request,async({tx,auth:a})=>{
     if(![INVOICE_RULE_REVIEW,INVOICE_VALIDATE,OPERATIONAL_GL_POST].every(p=>a.permissions.includes(p)))return hold();
     const p=await this.validationPlan(tx,a,c,s);
     if(p.sourcePin!==v.expectedSourcePin)throw Error('OPERATIONAL_INVOICE_ACCRUAL_REVIEW_CHANGED');
     const existing=await tx.glJournal.findUnique({where:{companyId_sourceEventKey:{companyId:s.companyId,sourceEventKey:'OPERATIONAL_INVOICE:'+s.kind+':'+s.invoiceId}},select:{id:true}});
     if(!existing){const review=await this.assertPlanMatchesReview(tx,a,c,s,p);if(review.vatAllocation)return hold();}
     const rows=await tx.$queryRaw<{value:{journalId:string;state:'POSTED'|'REPLAYED';invoiceId:string;ruleRevisionId:string;sourcePin:string;validatedByUserId:string;amountSatang:string;taxDisposition:string}}[]>`SELECT gl_operational_private.validate_and_post_invoice(${a.companyId}::uuid,${s.projectId}::uuid,${a.userId}::uuid,${a.sessionId}::uuid,${c.sessionToken},${c.csrfToken},${s.invoiceId}::uuid,${s.kind},${s.revisionId}::uuid,${v.expectedSourcePin},${v.accountingEvidenceReference},${v.taxDisposition}) AS value`;
     const receipt=rows[0]?.value;
     if(rows.length!==1||!receipt||receipt.invoiceId!==s.invoiceId||receipt.ruleRevisionId!==s.revisionId||receipt.sourcePin!==p.sourcePin||
        receipt.validatedByUserId!==a.userId||receipt.taxDisposition!==v.taxDisposition||receipt.amountSatang!==thbSatang(p.amount).toString()||
        (existing?receipt.state!=='REPLAYED'||receipt.journalId!==existing.id:receipt.state!=='POSTED'))return hold();
     return {...receipt,accountingValidated:true as const,journalPosted:true as const,statutoryTaxCalculated:false as const};
   });
 }
 /** VAT is a distinct, explicitly configured allocation on an immutable
  * invoice rule. Reuse canonical invoice and statutory source services and
  * verify SQL plan and exact declared amounts in the same transaction. */
 private async vatPlan(tx:Prisma.TransactionClient,a:AuthenticatedUserContext,c:GlWriterCredentials,s:InvoiceRuleSelection,e:InvoiceVatEvidence){
   await this.assertScope(tx,a,s);
   if(!a.permissions.includes(OPERATIONAL_TAX_REVIEW))return hold();
   const rows=await tx.$queryRaw<{value:VatPlan}[]>`SELECT gl_operational_private.invoice_vat_plan(${a.companyId}::uuid,${s.projectId}::uuid,${a.userId}::uuid,${a.sessionId}::uuid,${c.sessionToken},${c.csrfToken},${s.invoiceId}::uuid,${s.kind},${s.revisionId}::uuid,${JSON.stringify(e)}::jsonb) AS value`;
   const p=rows[0]?.value;
   if(rows.length!==1||!p||p.companyId!==s.companyId||p.projectId!==s.projectId||p.invoiceId!==s.invoiceId||p.kind!==s.kind||p.revisionId!==s.revisionId||! /^[a-f0-9]{64}$/.test(p.sourcePin)||! /^[a-f0-9]{64}$/.test(p.taxReviewPin))return hold();
   const rule=await readInvoiceRule(tx,a,c,s.projectId,s.revisionId);
   if(rule.state!=='APPROVED'||rule.kind!==s.kind||!rule.vatAllocation||rule.policyDigest!==p.ruleDigest||rule.taxPolicyReference!==p.taxPolicyReference||rule.debitAccountId!==p.debitAccountId||rule.creditAccountId!==p.creditAccountId)return hold();
   const allocation=verifyVatAllocation(p.vatAllocation,s.kind,e,p.amount,rule.vatAllocation,p.debitAccountId,p.creditAccountId);
   return {...p,vatAllocation:allocation};
 }
 private async assertVatReview(tx:Prisma.TransactionClient,a:AuthenticatedUserContext,c:GlWriterCredentials,s:InvoiceRuleSelection,e:InvoiceVatEvidence,p:VatPlan){
   const mapped=await this.assertPlanMatchesReview(tx,a,c,s,p);
   if(!mapped.vatAllocation)return hold();
   const kind=s.kind==='AP'?'SUPPLIER_INVOICE':'CLIENT_INVOICE',treatment=s.kind==='AP'?'VAT_INPUT':'VAT_OUTPUT';
   const cmd=pinTaxReview({companyId:s.companyId,projectId:s.projectId,expectedReviewPin:null,rows:[{sourceKind:kind,sourceId:s.invoiceId,treatment,documentReference:e.documentReference,documentDate:e.documentDate,recordedAmount:satangText(thbSatang(p.amount)),proposedTaxBase:e.base,proposedTaxAmount:e.tax}]});
   // Existing statutory source reader independently corroborates source status,
   // approval or confirmed issuance. It does not verify external documents.
   try{const sources=await readOperationalStatutorySources(tx,this.access,a,s.projectId,cmd.rows);const tax=reviewTaxEvidence(cmd,sources);return {...mapped,canonicalTaxReviewPin:tax.reviewPin};}catch{return hold();}
 }
 async vatValidationPreview(request:AuthenticatedUserContext,raw:InvoiceRuleSelection,rawEvidence:InvoiceVatEvidence,credentials:GlWriterCredentials){
   const s=pinInvoiceRuleSelection(raw),e=pinInvoiceVatEvidence(rawEvidence),c=pinGlWriterCredentials(credentials);
   if(s.companyId!==request.companyId)return hold();
   return withXpAuthorityRead(this.prisma,request,async({tx,auth:a})=>{
     const p=await this.vatPlan(tx,a,c,s,e),review=await this.assertVatReview(tx,a,c,s,e,p);
     const gross=satangText(thbSatang(p.amount)),v=p.vatAllocation;
     const lines=[{accountId:v.debitAccountId,projectId:s.projectId,side:'DEBIT',amount:s.kind==='AP'?e.base:gross},{accountId:v.creditAccountId,projectId:s.projectId,side:'CREDIT',amount:s.kind==='AR'?e.base:gross},{accountId:v.taxAccountId,projectId:s.projectId,side:s.kind==='AP'?'DEBIT':'CREDIT',amount:e.tax}];
     return {...review,lines,sourcePin:p.sourcePin,taxReviewPin:p.taxReviewPin,vatAllocation:v,accountingValidated:false as const,statutoryTaxCalculated:false as const,taxDocumentVerified:false as const};
   });
 }
 async validateAndPostVat(request:AuthenticatedUserContext,raw:InvoiceVatValidation,credentials:GlWriterCredentials){
   const v=pinInvoiceVatValidation(raw),s=v.selection,c=pinGlWriterCredentials(credentials);
   if(s.companyId!==request.companyId)return hold();
   return withXpAuthorityRead(this.prisma,request,async({tx,auth:a})=>{
     if(![INVOICE_RULE_REVIEW,INVOICE_VALIDATE,OPERATIONAL_GL_POST,OPERATIONAL_TAX_REVIEW].every(p=>a.permissions.includes(p)))return hold();
     const p=await this.vatPlan(tx,a,c,s,v.evidence);
     if(p.taxReviewPin!==v.expectedTaxReviewPin)throw Error('OPERATIONAL_INVOICE_ACCRUAL_REVIEW_CHANGED');
     const existing=await tx.glJournal.findUnique({where:{companyId_sourceEventKey:{companyId:s.companyId,sourceEventKey:'OPERATIONAL_INVOICE:'+s.kind+':'+s.invoiceId}},select:{id:true}});
     if(!existing)await this.assertVatReview(tx,a,c,s,v.evidence,p);
     const rows=await tx.$queryRaw<{value:{journalId:string;state:'POSTED'|'REPLAYED';invoiceId:string;ruleRevisionId:string;sourcePin:string;validatedByUserId:string;amountSatang:string;taxDisposition:string;taxReviewPin:string;vatAllocation:VatAllocationReceipt;accountingEvidenceReference:string;periodId:string;postingDate:string;projectId:string;kind:string;ruleDigest:string;sourceEventKey:string;taxPolicyReference:string}}[]>`SELECT gl_operational_private.validate_and_post_invoice_vat(${a.companyId}::uuid,${s.projectId}::uuid,${a.userId}::uuid,${a.sessionId}::uuid,${c.sessionToken},${c.csrfToken},${s.invoiceId}::uuid,${s.kind},${s.revisionId}::uuid,${JSON.stringify(v.evidence)}::jsonb,${v.expectedTaxReviewPin},${v.accountingEvidenceReference}) AS value`;
     const receipt=rows[0]?.value;
     if(rows.length!==1||!receipt||receipt.invoiceId!==s.invoiceId||receipt.ruleRevisionId!==s.revisionId||receipt.sourcePin!==p.sourcePin||receipt.taxReviewPin!==p.taxReviewPin||receipt.validatedByUserId!==a.userId||receipt.taxDisposition!==DECLARED_VAT_DISPOSITION||receipt.amountSatang!==thbSatang(p.amount).toString()||receipt.accountingEvidenceReference!==v.accountingEvidenceReference||receipt.projectId!==s.projectId||receipt.kind!==s.kind||receipt.periodId!==p.periodId||receipt.postingDate!==p.postingDate||receipt.ruleDigest!==p.ruleDigest||receipt.taxPolicyReference!==p.taxPolicyReference||receipt.sourceEventKey!=='OPERATIONAL_INVOICE:'+s.kind+':'+s.invoiceId||
        (existing?receipt.state!=='REPLAYED'||receipt.journalId!==existing.id:receipt.state!=='POSTED'))return hold();
     verifyVatAllocation(receipt.vatAllocation,s.kind,v.evidence,p.amount,{treatment:p.vatAllocation.treatment,accountId:p.vatAllocation.taxAccountId},p.debitAccountId,p.creditAccountId);
     return {...receipt,accountingValidated:true as const,journalPosted:true as const,statutoryTaxCalculated:false as const,taxDocumentVerified:false as const};
   });
 }
 async mappedRecheck(request:AuthenticatedUserContext,raw:InvoiceRuleSelection,expectedReviewPin:string,credentials:GlWriterCredentials){
   const fresh=await this.mappedPreview(request,raw,credentials);
   if(typeof expectedReviewPin!=='string'||!/^[a-f0-9]{64}$/.test(expectedReviewPin)||fresh.reviewPin!==expectedReviewPin)
     throw Error('OPERATIONAL_INVOICE_ACCRUAL_REVIEW_CHANGED');
   return fresh;
 }
 async recheck(request:AuthenticatedUserContext,raw:InvoiceAccrualCommand,expectedReviewPin:string){
  const cmd=pinInvoiceAccrualCommand(raw);
  return verifyInvoiceAccrualReview(expectedReviewPin,await this.preview(request,cmd));
 }
}
