import {join} from 'node:path';
import type {PrismaService} from '../prisma/prisma.service';
import type {AuthenticatedUserContext} from '../auth/auth.types';
import type {ProjectAccessService} from '../projects/project-access.service';
import {withXpAuthorityRead} from '../authorization/xp-authority-transaction';
import {readFencedSyntheticAssetPeriodSources} from './acc06-canonical-read-adapter';
import {saveReviewedJournalDrafts,readReviewedJournalDrafts} from './reviewed-journal-draft-save';
import {assertReviewedAssetPostingDates,reviewedAssetRegisterEventKey,type DraftTarget,type ReviewedLine} from './reviewed-journal-draft-command';

type Prepared={reviewPin:string;lines:{periodId:string;mappingRevisionId:string;accountId:string;side:'DEBIT'|'CREDIT';amountTHB:string}[];journalPosted:false};
// Fixed internal entry. Persist only a source-reviewed synthetic proposal;
// no inferred asset life, depreciation method, project assignment or posting.
function currentSyntheticAssetDraftSeries(prisma:PrismaService,access:ProjectAccessService,
 request:AuthenticatedUserContext,cutoff:string,targets:readonly DraftTarget[],decisions:unknown,fixture:unknown,expectedReviewPin:string):ReturnType<typeof saveReviewedJournalDrafts>;
function currentSyntheticAssetDraftSeries(prisma:PrismaService,access:ProjectAccessService,
 request:AuthenticatedUserContext,cutoff:string,targets:readonly DraftTarget[],decisions:unknown,fixture:unknown,expectedReviewPin:string,expectedCommandPin:string):ReturnType<typeof readReviewedJournalDrafts>;
async function currentSyntheticAssetDraftSeries(prisma:PrismaService,access:ProjectAccessService,
 request:AuthenticatedUserContext,cutoff:string,targets:readonly DraftTarget[],decisions:unknown,fixture:unknown,expectedReviewPin:string,expectedCommandPin?:string){
 if(process.env.NODE_ENV!=='test'||!/^[a-f0-9]{64}$/.test(expectedReviewPin)||!Array.isArray(targets)||!targets.length||targets.length>100)
  throw Error('ACC06_SYNTHETIC_ASSET_DRAFT_HOLD');
 const pinned=structuredClone({targets,decisions,fixture});
 const periodIds=[...new Set(pinned.targets.map(t=>t.periodId))].sort();
 const ruleIds=[...new Set(pinned.targets.map(t=>t.ruleId))].sort();
 return withXpAuthorityRead(prisma,request,async scope=>{
  const evidence=await readFencedSyntheticAssetPeriodSources(scope,access,cutoff,periodIds,ruleIds);
  // Existing independently tested canonical asset projection (test-only).
  const {prepareCanonicalSyntheticDepreciationJournalDraft}=require(join(__dirname,'../../../../deploy/uat/asset-period-reconciliation.mjs')) as {
   prepareCanonicalSyntheticDepreciationJournalDraft:(e:unknown,d:unknown,f:unknown)=>Prepared;
  };
  const draft=prepareCanonicalSyntheticDepreciationJournalDraft(evidence,pinned.decisions,pinned.fixture);
  if(draft.reviewPin!==expectedReviewPin||!('periods' in evidence)||!Array.isArray(evidence.periods))throw Error('ACC06_SYNTHETIC_ASSET_DRAFT_HOLD');
  assertReviewedAssetPostingDates(evidence.periods,pinned.targets);
  // The reviewed series conserves cost less residual over the complete
  // submitted selection. A new disjoint period must not consume that same
  // basis again outside the existing persisted register custody.
  const companyPeriods=await scope.tx.glPeriod.findMany({where:{companyId:scope.auth.companyId},
   select:{id:true},take:1001});
  if(companyPeriods.length>1000)throw Error('ACC06_SYNTHETIC_ASSET_SERIES_CUSTODY_HOLD');
  const sourceKeys=new Map(companyPeriods.map(p=>[reviewedAssetRegisterEventKey(scope.auth.companyId,p.id),p.id]));
  const existing=await scope.tx.glJournalDraft.findMany({where:{companyId:scope.auth.companyId,sourceEventKey:{in:[...sourceKeys.keys()]}},
   distinct:['sourceEventKey','periodId'],select:{sourceEventKey:true,periodId:true},take:101});
  if(existing.length>100||existing.some(row=>sourceKeys.get(row.sourceEventKey)!==row.periodId||!periodIds.includes(row.periodId)))
   throw Error('ACC06_SYNTHETIC_ASSET_SERIES_CUSTODY_HOLD');

  const lines:ReviewedLine[]=draft.lines.map(l=>({periodId:l.periodId,ruleId:l.mappingRevisionId,
   accountId:l.accountId,projectId:null,side:l.side,amountTHB:l.amountTHB}));
  return expectedCommandPin===undefined?
   saveReviewedJournalDrafts(prisma,scope,'ASSET',draft.reviewPin,'REGISTER',lines,pinned.targets):
   readReviewedJournalDrafts(prisma,scope,'ASSET',draft.reviewPin,'REGISTER',lines,pinned.targets,expectedCommandPin);
 });
}

export function saveCurrentSyntheticAssetDraftSeries(prisma:PrismaService,access:ProjectAccessService,
 request:AuthenticatedUserContext,cutoff:string,targets:readonly DraftTarget[],decisions:unknown,fixture:unknown,expectedReviewPin:string){
 return currentSyntheticAssetDraftSeries(prisma,access,request,cutoff,targets,decisions,fixture,expectedReviewPin);
}
export function recoverCurrentSyntheticAssetDraftSeries(prisma:PrismaService,access:ProjectAccessService,
 request:AuthenticatedUserContext,cutoff:string,targets:readonly DraftTarget[],decisions:unknown,fixture:unknown,expectedReviewPin:string,expectedCommandPin:string){
 if(typeof expectedCommandPin!=='string'||!/^[a-f0-9]{64}$/.test(expectedCommandPin))return Promise.reject(Error('SYNTHETIC_REVIEWED_DRAFT_READBACK_HOLD'));
 return currentSyntheticAssetDraftSeries(prisma,access,request,cutoff,targets,decisions,fixture,expectedReviewPin,expectedCommandPin);
}
