import {join} from 'node:path';
import type {PrismaService} from '../prisma/prisma.service';
import type {AuthenticatedUserContext} from '../auth/auth.types';
import type {ProjectAccessService} from '../projects/project-access.service';
import {withXpAuthorityRead} from '../authorization/xp-authority-transaction';
import {readFencedSyntheticAssetPeriodSources} from './acc06-canonical-read-adapter';
import {saveReviewedJournalDrafts} from './reviewed-journal-draft-save';
import {assertReviewedAssetPostingDates,type DraftTarget,type ReviewedLine} from './reviewed-journal-draft-command';

type Prepared={reviewPin:string;lines:{periodId:string;mappingRevisionId:string;accountId:string;side:'DEBIT'|'CREDIT';amountTHB:string}[];journalPosted:false};
// Fixed internal entry. Persist only a source-reviewed synthetic proposal;
// no inferred asset life, depreciation method, project assignment or posting.
export async function saveCurrentSyntheticAssetDraftSeries(prisma:PrismaService,access:ProjectAccessService,
 request:AuthenticatedUserContext,cutoff:string,targets:readonly DraftTarget[],decisions:unknown,fixture:unknown,expectedReviewPin:string){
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
  const lines:ReviewedLine[]=draft.lines.map(l=>({periodId:l.periodId,ruleId:l.mappingRevisionId,
   accountId:l.accountId,projectId:null,side:l.side,amountTHB:l.amountTHB}));
  return saveReviewedJournalDrafts(prisma,scope,'ASSET',draft.reviewPin,'REGISTER',lines,pinned.targets);
 });
}
