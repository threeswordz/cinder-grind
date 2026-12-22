import {stable} from '../hr/hr-input';
import type {XpAuthorityReadTransaction} from '../authorization/xp-authority-transaction';
import type {PrismaService} from '../prisma/prisma.service';
import {AuditService} from '../audit/audit.service';
import {SyntheticLedgerService} from './synthetic-ledger.service';
import {ProjectAccessService} from '../projects/project-access.service';
import {ProjectScopeService} from '../authorization/project-scope.service';
import {AuthorizationService} from '../authorization/authorization.service';
import {reconcileReviewedDraftCorrection,reviewedDraftProjectIds} from './reviewed-journal-draft-correction';
import {prepareReviewedJournalDraftCommands,type DraftTarget,type ReviewedLine} from './reviewed-journal-draft-command';

// Internal test-only composition. Caller must have re-read and verified all
// source evidence, including the review pin, inside the same fenced tx.
export async function saveReviewedJournalDrafts(prisma:PrismaService,scope:XpAuthorityReadTransaction,
 kind:'ASSET'|'PAYROLL',reviewPin:string,sourceKey:string,lines:readonly ReviewedLine[],targets:readonly DraftTarget[]){
 const {tx,auth}=scope;
 if(process.env.NODE_ENV!=='test'||!auth.permissions.includes('accounting.synthetic.draft'))throw Error('SYNTHETIC_REVIEWED_DRAFT_SAVE_HOLD');
 const {commands,commandPin}=prepareReviewedJournalDraftCommands(kind,auth.companyId,auth.userId,reviewPin,sourceKey,lines,targets);
 const receipts=[],corrections:ReturnType<typeof reconcileReviewedDraftCorrection>[]=[];
 for(const command of commands){
  // Only the source-reviewed aggregate project IDs are passed through; the
  // ledger independently intersects them with the current actor's live scope.
  const {previous,...write}=command;
  const old=previous?await tx.glJournalDraft.findFirst({where:{companyId:auth.companyId,id:previous.draftId,
    sourceEventKey:write.command.sourceEventKey,version:write.expectedVersion,periodId:write.command.periodId,makerUserId:auth.userId},
    select:{id:true,sourceEventKey:true,periodId:true,version:true,lines:true,journal:{select:{id:true}}}}):null;
  if(previous){
   const audits=await tx.auditLog.findMany({where:{companyId:auth.companyId,entityType:'GL_SYNTHETIC_DRAFT',entityId:previous.draftId,action:'SAVE'},
    take:2,select:{actorUserId:true,newValues:true}});
   const evidence=audits[0]?.newValues;
   if(!old||old.journal||audits.length!==1||audits[0]?.actorUserId!==auth.userId||!evidence||typeof evidence!=='object'||Array.isArray(evidence)||
     evidence.sourceEventKey!==write.command.sourceEventKey||evidence.version!==write.expectedVersion||evidence.batchCommandPin!==previous.commandPin)
    throw Error('SYNTHETIC_REVIEWED_DRAFT_PREDECESSOR_HOLD');
   // A replacement must not expose old project amounts after live scope loss.
   const priorAccess=new ProjectAccessService(prisma,new ProjectScopeService(new AuthorizationService()));
   for(const id of reviewedDraftProjectIds(old.lines))await priorAccess.assertAccess(auth,id,tx);
  }
  const projectIds=[...new Set(write.command.lines.flatMap(l=>l.projectId?[l.projectId]:[]))];
  const ledger=new SyntheticLedgerService(prisma,new AuditService(prisma),{companyId:auth.companyId,ruleRevisionId:write.command.ruleRevisionId,projectIds});
  const saved=await ledger.saveFencedDraft(scope,commandPin,write);
  const row=await tx.glJournalDraft.findFirst({where:{id:saved.id,companyId:auth.companyId},select:{id:true,sourceEventKey:true,version:true,makerUserId:true,periodId:true,lines:true,journal:{select:{id:true}}}});
  const latest=await tx.glJournalDraft.findFirst({where:{companyId:auth.companyId,sourceEventKey:saved.sourceEventKey},orderBy:{version:'desc'},select:{id:true}});
  if(!row||row.makerUserId!==auth.userId||row.version!==saved.version||row.sourceEventKey!==saved.sourceEventKey||latest?.id!==row.id)
   throw Error('SYNTHETIC_REVIEWED_DRAFT_SAVE_HOLD');
  if(previous&&old){
   if(row.journal)throw Error('SYNTHETIC_REVIEWED_DRAFT_CORRECTION_HOLD');
   corrections.push(reconcileReviewedDraftCorrection(old,row,previous.commandPin,commandPin));
  }
  receipts.push(saved);
 }
 return {state:'SYNTHETIC_REVIEWED_JOURNAL_DRAFTS_SAVED' as const,reviewPin,commandPin,receipts,...correctionSummary(corrections),postingAuthorized:false as const,journalPosted:false as const};
}

// Both save and no-write recovery expose the same scoped, reconciled
// comparison. Recovering a correction must not silently lose its provenance.
function correctionSummary(corrections:ReturnType<typeof reconcileReviewedDraftCorrection>[]){
 return corrections.length?{correctionEvidence:{state:'UNPOSTED_DRAFT_COMPARISON_ONLY' as const,corrections,
  previousDebitSatang:corrections.reduce((sum,c)=>sum+BigInt(c.previousDebitSatang),0n).toString(),
  replacementDebitSatang:corrections.reduce((sum,c)=>sum+BigInt(c.replacementDebitSatang),0n).toString(),
  basisDeltaSatang:corrections.reduce((sum,c)=>sum+BigInt(c.basisDeltaSatang),0n).toString(),
  postingAuthorized:false as const,journalPosted:false as const}}:{};
}

/** Recover/reconcile an exact saved command without re-executing SAVE.
 * Internal, same maker/Company/Project authority and fresh source review.
 * No posting, correction action or business approval is implied. */
export async function readReviewedJournalDrafts(prisma:PrismaService,scope:XpAuthorityReadTransaction,
 kind:'ASSET'|'PAYROLL',reviewPin:string,sourceKey:string,lines:readonly ReviewedLine[],targets:readonly DraftTarget[],expectedCommandPin:string){
 const {tx,auth}=scope,hold=()=>{throw Error('SYNTHETIC_REVIEWED_DRAFT_READBACK_HOLD');};
 if(process.env.NODE_ENV!=='test'||!auth.permissions.includes('accounting.synthetic.draft')||!auth.permissions.includes('accounting.synthetic.view'))return hold();
 const {commands,commandPin}=prepareReviewedJournalDraftCommands(kind,auth.companyId,auth.userId,reviewPin,sourceKey,lines,targets);
 if(commandPin!==expectedCommandPin)return hold();
 const access=new ProjectAccessService(prisma,new ProjectScopeService(new AuthorizationService()));
 const receipts=[],corrections:ReturnType<typeof reconcileReviewedDraftCorrection>[]=[];
 let debit=0n,credit=0n;
 for(const target of commands){
  const c=target.command;
  for(const projectId of reviewedDraftProjectIds(c.lines))await access.assertAccess(auth,projectId,tx);
  const row=await tx.glJournalDraft.findFirst({where:{companyId:auth.companyId,id:target.draftId},
   select:{id:true,sourceEventKey:true,periodId:true,ruleRevisionId:true,postingDate:true,version:true,makerUserId:true,lines:true,journal:{select:{id:true}}}});
  const latest=await tx.glJournalDraft.findFirst({where:{companyId:auth.companyId,sourceEventKey:c.sourceEventKey},orderBy:{version:'desc'},select:{id:true}});
  const audit=await tx.auditLog.findMany({where:{companyId:auth.companyId,entityType:'GL_SYNTHETIC_DRAFT',entityId:target.draftId,action:'SAVE'},
   take:2,select:{actorUserId:true,newValues:true}});
  if(!row||latest?.id!==row.id||row.journal||row.makerUserId!==auth.userId||row.version!==target.expectedVersion+1||
    row.sourceEventKey!==c.sourceEventKey||row.periodId!==c.periodId||row.ruleRevisionId!==c.ruleRevisionId||
    row.postingDate.toISOString()!==c.postingDate+'T00:00:00.000Z'||stable(row.lines)!==stable(c.lines)||
    audit.length!==1||audit[0]?.actorUserId!==auth.userId||
    stable(audit[0]?.newValues)!==stable({sourceEventKey:c.sourceEventKey,version:row.version,batchCommandPin:commandPin})||
    await tx.glJournal.count({where:{companyId:auth.companyId,sourceEventKey:c.sourceEventKey}}))return hold();
  if(target.previous){
   const old=await tx.glJournalDraft.findFirst({where:{companyId:auth.companyId,id:target.previous.draftId,sourceEventKey:c.sourceEventKey,
    periodId:c.periodId,version:target.expectedVersion,makerUserId:auth.userId},
    select:{id:true,sourceEventKey:true,periodId:true,version:true,lines:true,journal:{select:{id:true}}}});
   const priorAudit=await tx.auditLog.findMany({where:{companyId:auth.companyId,entityType:'GL_SYNTHETIC_DRAFT',entityId:target.previous.draftId,action:'SAVE'},
    take:2,select:{actorUserId:true,newValues:true}});
   if(!old||old.journal||priorAudit.length!==1||priorAudit[0]?.actorUserId!==auth.userId||
    stable(priorAudit[0]?.newValues)!==stable({sourceEventKey:c.sourceEventKey,version:target.expectedVersion,batchCommandPin:target.previous.commandPin}))return hold();
   for(const id of reviewedDraftProjectIds(old.lines))await access.assertAccess(auth,id,tx);
   corrections.push(reconcileReviewedDraftCorrection(old,row,target.previous.commandPin,commandPin));
  }
  for(const line of c.lines){const n=BigInt(line.amount.replace('.',''));if(line.side==='DEBIT')debit+=n;else credit+=n;}
  receipts.push({id:row.id,version:row.version,sourceEventKey:row.sourceEventKey});
 }
 if(debit!==credit)return hold();
 return {state:'SYNTHETIC_REVIEWED_JOURNAL_DRAFTS_RECOVERED' as const,reviewPin,commandPin,receipts,debitSatang:debit.toString(),creditSatang:credit.toString(),...correctionSummary(corrections),
  writeCount:0 as const,postingAuthorized:false as const,journalPosted:false as const};
}
