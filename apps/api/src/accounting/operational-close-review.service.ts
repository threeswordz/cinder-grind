import type {AuthenticatedUserContext} from '../auth/auth.types';
import type {PrismaService} from '../prisma/prisma.service';
import type {ProjectAccessService} from '../projects/project-access.service';
import {withXpAuthorityRead} from '../authorization/xp-authority-transaction';
import {PAYMENT_POSTING_SOURCE} from './operational-gl-policy';
import {reconcileInvoiceClose,INVOICE_POSTING_SOURCE} from './operational-invoice-close';
import {closeReviewContent} from './close-review-content';
import {buildOperationalCloseReview,closeCommand,closeReviewHold as hold,OPERATIONAL_CLOSE_REVIEW} from './operational-close-review';
import {OPERATIONAL_PAYMENT_HANDOFF_VIEW,readOperationalPaymentHandoffInSnapshot} from './operational-payment-handoff.service';
const date=(d:Date)=>d.toISOString().slice(0,10);
const stamp=(d:Date|null)=>d?.toISOString()??null;

export class OperationalCloseReviewService{
 constructor(private readonly prisma:PrismaService,private readonly access:ProjectAccessService){}
 async review(auth:AuthenticatedUserContext,raw:unknown){
  const cmd=closeCommand(raw);
  if(cmd.companyId!==auth.companyId)return hold();
  return withXpAuthorityRead(this.prisma,auth,async context=>{
   const {tx,auth:a}=context;
   if(![OPERATIONAL_CLOSE_REVIEW,OPERATIONAL_PAYMENT_HANDOFF_VIEW,'projects.access_all','finance.payment.view','finance.ap.view','finance.ar.view'].every(p=>a.permissions.includes(p)))return hold();
   const period=await tx.glPeriod.findFirst({where:{companyId:a.companyId,id:cmd.periodId}});
   if(!period||await tx.glPeriod.count({where:{companyId:a.companyId,startDate:{lte:period.endDate},endDate:{gte:period.startDate}}})!==1)return hold();
   const payments=await tx.payment.findMany({where:{companyId:a.companyId,state:'APPROVED',paymentDate:{gte:period.startDate,lte:period.endDate}},orderBy:{id:'asc'},take:1001,select:{id:true,projectId:true}});
   const journals=await tx.glJournal.findMany({where:{companyId:a.companyId,periodId:period.id},orderBy:{id:'asc'},take:1001,include:{lines:{orderBy:{lineNo:'asc'},take:1001}}});
   // All versions (including a later version in another period) determine
   // whether a selected-period draft is still outstanding. Never truncate.
   const drafts=await tx.glJournalDraft.findMany({where:{companyId:a.companyId},orderBy:{id:'asc'},take:1001,include:{journal:{select:{id:true,periodId:true,sealedAt:true}}}});
   const accounts=await tx.glAccount.findMany({where:{companyId:a.companyId},orderBy:{id:'asc'},take:1001});
   if([payments,journals,drafts,accounts].some(rows=>rows.length>1000)||journals.some(j=>j.lines.length>1000))return hold();
   const accountIds=new Set(accounts.map(x=>x.id)),draftById=new Map(drafts.map(d=>[d.id,d]));
   const latest=new Map<string,typeof drafts[number]>();
   for(const d of drafts){const old=latest.get(d.sourceEventKey);if(!old||old.version<d.version)latest.set(d.sourceEventKey,d);}
   const content=closeReviewContent(a.companyId,drafts,journals,accounts);
   for(const d of drafts){
    if(!Array.isArray(d.lines)||d.lines.some(l=>!l||typeof l!=='object'||Array.isArray(l)||typeof l.accountId!=='string'||!accountIds.has(l.accountId)))return hold();
    if(d.journal&&d.periodId!==d.journal.periodId)return hold();
   }
   for(const j of journals){
    if(j.currencyCode!=='THB'||j.postingDate<period.startDate||j.postingDate>period.endDate||j.lines.some(l=>!accountIds.has(l.accountId)))return hold();
    if(j.sealedAt){
     const debit=j.lines.filter(l=>l.side==='DEBIT').reduce((n,l)=>n+l.amountSatang,0n),credit=j.lines.filter(l=>l.side==='CREDIT').reduce((n,l)=>n+l.amountSatang,0n);
     if(debit<=0n||debit!==credit||j.lines.some((l,i)=>l.lineNo!==i+1))return hold();
    }
    if(j.draftRevisionId){
     const d=draftById.get(j.draftRevisionId);
     if(!d||d.journal?.id!==j.id||d.periodId!==j.periodId||d.ruleRevisionId!==j.ruleRevisionId||d.sourceEventKey!==j.sourceEventKey||
      date(d.postingDate)!==date(j.postingDate)||latest.get(d.sourceEventKey)?.id!==d.id)return hold();
    }
    if(j.sourceType===PAYMENT_POSTING_SOURCE&&(j.draftRevisionId||j.reversesJournalId))return hold();
   }
   const facts=journals.map(j=>({id:j.id,sourceType:j.sourceType,sealed:!!j.sealedAt,projectIds:[...new Set(j.lines.map(l=>l.projectId))]}));
   // Every Project referenced by a source is explicitly checked before any
   // response. Even inactive/missing/mixed payment scopes cannot be omitted.
   const projectIds=[...new Set([...payments.map(p=>p.projectId),...facts.filter(j=>j.sourceType===PAYMENT_POSTING_SOURCE).flatMap(j=>j.projectIds)])].sort();
   if(projectIds.some(id=>id===null))return hold();
   if(projectIds.length>1000)return hold();
   const handoffs=[];
   for(const projectId of projectIds){
    if(!projectId)return hold();
    handoffs.push(await readOperationalPaymentHandoffInSnapshot(context,this.access,projectId,period.id));
   }
   const unposted=[...latest.values()].filter(d=>d.periodId===period.id&&!d.journal?.sealedAt).length;
   const proof=JSON.stringify([content,accounts.map(x=>[x.id,x.isActive]),drafts.map(d=>[d.id,d.sourceEventKey,d.version,d.periodId,d.ruleRevisionId,date(d.postingDate),d.journal?.id??null,stamp(d.journal?.sealedAt??null)]),
    journals.map(j=>[j.id,j.periodId,j.sourceEventKey,j.sourceType,j.ruleRevisionId,date(j.postingDate),j.actorUserId,j.draftRevisionId,j.reversesJournalId,stamp(j.sealedAt)])]);
   // The existing Company-close authority permits accounting aggregate
   // evidence only; no invoice item or personal document contents are exposed.
   const invoiceJournals=journals.filter(j=>j.sourceType===INVOICE_POSTING_SOURCE);
   if(journals.some(j=>j.sourceEventKey.startsWith('OPERATIONAL_INVOICE:')&&j.sourceType!==INVOICE_POSTING_SOURCE))return hold();
   const invoiceIds=invoiceJournals.map(j=>j.id);
   const [invoiceAudits,invoiceRules]=await Promise.all([
    tx.auditLog.findMany({where:{companyId:a.companyId,entityType:'GL_OPERATIONAL_INVOICE',entityId:{in:invoiceIds}},take:1001,orderBy:{id:'asc'},select:{id:true,companyId:true,entityType:true,entityId:true,action:true,actorUserId:true,newValues:true,occurredAt:true}}),
    tx.glRuleRevision.findMany({where:{companyId:a.companyId,id:{in:[...new Set(invoiceJournals.map(j=>j.ruleRevisionId))]}},take:1001,select:{id:true,companyId:true,sourceType:true,evidenceReference:true,syntheticMapping:true}}),
   ]);
   const invoiceMembers=reconcileInvoiceClose({companyId:a.companyId,periodId:period.id,from:date(period.startDate),through:date(period.endDate)},invoiceJournals,invoiceAudits,invoiceRules);
   for(const projectId of [...new Set(invoiceMembers.map(m=>m.projectId))])await this.access.assertAccess(a,projectId,tx);
   const result=buildOperationalCloseReview({companyId:a.companyId,periodId:period.id,from:date(period.startDate),through:date(period.endDate),closedAt:stamp(period.closedAt)},payments,facts,handoffs,unposted,proof,invoiceMembers);
   if(cmd.expectedReviewPin!==null&&result.reviewPin!==cmd.expectedReviewPin)throw Error('OPERATIONAL_CLOSE_REVIEW_CHANGED');
   return result;
  });
 }
}
