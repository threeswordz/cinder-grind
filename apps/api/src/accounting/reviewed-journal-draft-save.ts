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
 return {state:'SYNTHETIC_REVIEWED_JOURNAL_DRAFTS_SAVED' as const,reviewPin,commandPin,receipts,...(corrections.length?{correctionEvidence:{state:'UNPOSTED_DRAFT_COMPARISON_ONLY' as const,corrections,
  previousDebitSatang:corrections.reduce((sum,c)=>sum+BigInt(c.previousDebitSatang),0n).toString(),
  replacementDebitSatang:corrections.reduce((sum,c)=>sum+BigInt(c.replacementDebitSatang),0n).toString(),
  basisDeltaSatang:corrections.reduce((sum,c)=>sum+BigInt(c.basisDeltaSatang),0n).toString(),
  postingAuthorized:false as const,journalPosted:false as const}}:{}),postingAuthorized:false as const,journalPosted:false as const};
}
