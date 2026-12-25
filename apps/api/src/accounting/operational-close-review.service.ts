import type {AuthenticatedUserContext} from '../auth/auth.types';
import type {PrismaService} from '../prisma/prisma.service';
import type {ProjectAccessService} from '../projects/project-access.service';
import {withXpAuthorityRead,type XpAuthorityReadTransaction} from '../authorization/xp-authority-transaction';
import {PAYMENT_POSTING_SOURCE} from './operational-gl-policy';
import {readInvoiceCensus} from './operational-invoice-census.service';
import {closeReviewContent} from './close-review-content';
import {attachOperationalLedgerMovement,reconcileLedgerCensus,type LedgerCensusGroup} from './operational-ledger-census';
import {reconcileDraftHistory,type DraftRevisionFact} from './operational-draft-census';
import {attachPaymentPeriodCoverage} from './operational-payment-period-coverage';
import {reconcileRecordedOpening,type HistoricalJournalGroup} from './operational-opening-reconciliation';
import type {GlPeriod} from '@prisma/client';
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
   if(![OPERATIONAL_CLOSE_REVIEW,OPERATIONAL_PAYMENT_HANDOFF_VIEW,'projects.access_all','finance.payment.view','finance.ap.view','finance.ar.view','finance.supplier_invoice.view','finance.client_invoice.view'].every(p=>a.permissions.includes(p)))return hold();
   const period=await tx.glPeriod.findFirst({where:{companyId:a.companyId,id:cmd.periodId}});
   if(!period||await tx.glPeriod.count({where:{companyId:a.companyId,startDate:{lte:period.endDate},endDate:{gte:period.startDate}}})!==1)return hold();
   const priorPeriods=await tx.glPeriod.findMany({where:{companyId:a.companyId,endDate:{lt:period.startDate}},orderBy:{startDate:'asc'},take:25});
   if(priorPeriods.length>24)return hold();
   // The independent historical journal census includes a pre-cutoff date
   // even if the assigned period is outside history, and *all* journals
   // assigned to a prior period, even if the recorded date is misplaced.
   const groups=await tx.$queryRaw<HistoricalJournalGroup[]>`
    SELECT j.period_id::text AS "periodId",count(*)::int AS "journalCount"
    FROM public.gl_journals j
    WHERE j.company_id=${a.companyId}::uuid AND
     (j.posting_date < ${date(period.startDate)}::date OR EXISTS (
       SELECT 1 FROM public.gl_periods p WHERE p.company_id=j.company_id AND p.id=j.period_id AND p.end_date < ${date(period.startDate)}::date))
    GROUP BY j.period_id ORDER BY j.period_id LIMIT 25
   `;
   if(groups.reduce((n,g)=>n+g.journalCount,0)>1000)return hold();
   const expectedPayments=new Map<string,readonly string[]>();
   const selected=await this.readPeriod(context,period,expectedPayments);
   const history=[];
   for(const prior of priorPeriods){
    if(await tx.glPeriod.count({where:{companyId:a.companyId,startDate:{lte:prior.endDate},endDate:{gte:prior.startDate}}})!==1)return hold();
    history.push(await this.readPeriod(context,prior,expectedPayments));
   }
   const opening=reconcileRecordedOpening(selected,history,groups);
   // Separate Company-wide census includes dates before the first period and
   // in gaps between recorded windows, not just payments already handed off.
   const census=await tx.payment.findMany({where:{companyId:a.companyId,state:'APPROVED',paymentDate:{lte:period.endDate}},orderBy:{id:'asc'},take:25001,
    select:{id:true,companyId:true,projectId:true,paymentDate:true,paymentDirection:true,currencyCode:true,amount:true,cancelledAt:true,approvedAt:true,approvedByUserId:true,createdByUserId:true}});
   if(census.length>25000)return hold();
   const knownProjects=new Set([...selected.projectReviews,...history.flatMap(r=>r.projectReviews)].map(p=>p.projectId));
   for(const projectId of new Set(census.map(p=>p.projectId))){
    if(knownProjects.has(projectId))continue;
    await this.access.assertAccess(a,projectId,tx);
    if(!await tx.project.findFirst({where:{id:projectId,companyId:a.companyId,isActive:true},select:{id:true}}))return hold();
   }
   const sources=census.map(p=>{
    if(p.cancelledAt||!p.approvedAt||!p.approvedByUserId)return hold();
    return {id:p.id,companyId:p.companyId,projectId:p.projectId,date:date(p.paymentDate),direction:p.paymentDirection,amount:p.amount.toFixed(2),currency:p.currencyCode,
     approvedAt:p.approvedAt.toISOString(),approvedBy:p.approvedByUserId,createdBy:p.createdByUserId};
   });
   const result=attachPaymentPeriodCoverage(opening,sources,expectedPayments);
   if(cmd.expectedReviewPin!==null&&result.reviewPin!==cmd.expectedReviewPin)throw Error('OPERATIONAL_CLOSE_REVIEW_CHANGED');
   return {...result,draftCoverage:selected.draftCoverage};
  });
 }
 private async readPeriod(context:XpAuthorityReadTransaction,period:GlPeriod,expectedPayments:Map<string,readonly string[]>){
   const {tx,auth:a}=context;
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
   const draftFacts=await tx.$queryRaw<DraftRevisionFact[]>`
    SELECT d.id::text AS "draftId",d.company_id::text AS "companyId",d.source_event_key AS "sourceEventKey",
     d.version,d.period_id::text AS "periodId",j.id::text AS "journalId",j.period_id::text AS "journalPeriodId",
     (j.sealed_at IS NOT NULL) AS sealed,
     NOT EXISTS (SELECT 1 FROM public.gl_journal_drafts later WHERE later.company_id=d.company_id AND later.source_event_key=d.source_event_key AND later.version>d.version) AS latest
    FROM public.gl_journal_drafts d LEFT JOIN public.gl_journals j ON j.company_id=d.company_id AND j.draft_revision_id=d.id
    WHERE d.company_id=${a.companyId}::uuid
    ORDER BY d.id LIMIT 1001
   `;
   const draftCensus=reconcileDraftHistory(a.companyId,period.id,drafts,draftFacts);
   const unposted=draftCensus.unposted;
   const proof=JSON.stringify([content,draftCensus,accounts.map(x=>[x.id,x.isActive]),drafts.map(d=>[d.id,d.sourceEventKey,d.version,d.periodId,d.ruleRevisionId,date(d.postingDate),d.journal?.id??null,stamp(d.journal?.sealedAt??null)]),
    journals.map(j=>[j.id,j.periodId,j.sourceEventKey,j.sourceType,j.ruleRevisionId,date(j.postingDate),j.actorUserId,j.draftRevisionId,j.reversesJournalId,stamp(j.sealedAt)])]);
   // Independently enumerate all candidate invoice sources, not just journals.
   // No source dates are assumed for unposted or legacy candidates.
   const {census,members}=await readInvoiceCensus(tx,a,this.access,period.id,accountIds);
   const scope={companyId:a.companyId,periodId:period.id,from:date(period.startDate),through:date(period.endDate),closedAt:stamp(period.closedAt)};
   // The independent census includes every journal assigned to this period OR
   // with a posting date within it. A wrong-period record cannot disappear.
   // Join by journal identity (not caller-supplied line Company); the existing
   // content validation independently checks physical line Company and account.
   const groups=await tx.$queryRaw<LedgerCensusGroup[]>`
    SELECT j.id::text AS "journalId",j.company_id::text AS "companyId",j.period_id::text AS "periodId",
      to_char(j.posting_date,'YYYY-MM-DD') AS "postingDate",j.source_type::text AS "sourceType",
      (j.sealed_at IS NOT NULL) AS sealed,l.account_id::text AS "accountId",l.side::text AS side,
      count(l.id)::int AS "lineCount",coalesce(sum(l.amount_satang),0)::text AS "amountSatang"
    FROM public.gl_journals j LEFT JOIN public.gl_journal_lines l ON l.journal_id=j.id
    WHERE j.company_id=${a.companyId}::uuid AND
      (j.period_id=${period.id}::uuid OR j.posting_date BETWEEN ${scope.from}::date AND ${scope.through}::date)
    GROUP BY j.id,j.company_id,j.period_id,j.posting_date,j.source_type,j.sealed_at,l.account_id,l.side
    ORDER BY j.id,l.account_id,l.side LIMIT 100001
   `;
   const ledger=reconcileLedgerCensus(scope,journals,accounts,groups);
   expectedPayments.set(period.id,payments.map(p=>p.id));
   return {...attachOperationalLedgerMovement(buildOperationalCloseReview(scope,payments,facts,handoffs,unposted,proof,members,census),ledger),draftCoverage:draftCensus};
 }
}
