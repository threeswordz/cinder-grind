// DATA03/04: compose existing independent reconciliation receipts in one
// owned relational snapshot. Not a complete import or GL09 acceptance.
import {createHash} from 'node:crypto';
import {isDataIntakeFixture,requireFixtureUrl} from './data-intake-fixture-identity.mjs';
import {validatedResidualCounts,residualFailureFrom} from './data-onboarding-cutover-variance-evidence.mjs';
const ID=/^[a-f0-9]{32}$/u,SHA=/^[a-f0-9]{64}$/u,UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u,SYN=/^SYN_[A-Z0-9_]{1,46}$/u;
const valid=(v,re)=>typeof v==='string'&&re.test(v),need=v=>{if(!v)throw Error('SYNTHETIC_COMPLETE_READBACK_HOLD');};
const flags={actualImport:false,actualGrants:false,deferredWritesAuthorized:false,residualWriteProvenanceVerified:false,liveSessionVerified:false,businessAcceptance:false,productionAuthorized:false,gl09GateClosed:false};
const hold=(failureStage='INPUT_BINDING')=>({status:'HOLD',code:'SYNTHETIC_COMPLETE_READBACK_HOLD',failureStage,...flags});
const pair=x=>Array.isArray(x)&&x.length===2;
const shape=(x,keys)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const count=x=>Number.isSafeInteger(x)&&x>=0;
function bind(input){
 const args=structuredClone(input);need(shape(args,Object.hasOwn(args??{},'expectedCompleteFingerprint')?['residual','onboarding','opening','expectedCompleteFingerprint']:['residual','onboarding','opening']));
 const {residual,onboarding,opening}=args;need(shape(residual,['identity','url','scopes','expectedScopeFingerprint'])&&shape(onboarding,['authority','documents','expectedIntegratedFingerprint'])&&shape(opening,['scopes','expectedPairFingerprint']));
 const {authority,documents}=onboarding,{identity,url}=residual;
 need(valid(identity,ID)&&typeof url==='string');requireFixtureUrl(url,identity);
 need([authority,documents].every(x=>x.identity===identity&&x.url===url));
 need([residual.scopes,authority.bindings,authority.scopes,authority.source,documents.scopes,opening.scopes].every(pair));
 const pins=[residual.expectedScopeFingerprint,onboarding.expectedIntegratedFingerprint,opening.expectedPairFingerprint];need(pins.every(x=>valid(x,SHA)));
 const entries=authority.bindings.map(b=>{
  const a=authority.scopes.find(s=>s.companyCode===b.targetCompanyCode),s=authority.source.find(s=>s.companyCode===b.sourceCompanyCode),d=documents.scopes.find(s=>s.companyKey===b.companyKey),r=residual.scopes.find(s=>s.companyKey===b.companyKey),o=opening.scopes.find(s=>s.companyCode===b.targetCompanyCode);
  need(a&&s&&d&&r&&o&&valid(b.companyKey,SYN)&&valid(a.companyCode,SYN)&&valid(a.companyId,UUID));
  need(d.companyCode===a.companyCode&&r.companyCode===a.companyCode&&d.companyId===a.companyId&&r.expectedCompanyId===a.companyId&&o.mapping?.companyId===a.companyId);
  need(o.url===url&&o.identity===identity&&o.targetPinMode==='compare');
  // Full authority inventory must include the actor of the original sealed
  // stage. Opening dimensions must refer to the same logical Project census.
  need(Array.isArray(a.observations)&&a.observations.some(x=>x.userId===r.actorId));
  need(Array.isArray(o.mapping.projects)&&Array.isArray(s.projects)&&o.mapping.projects.every(p=>s.projects.some(x=>x.projectCode===p.projectCode)));
  return [b.companyKey,a.companyCode,a.companyId,b.sourceCompanyCode];
 }).sort((a,b)=>a[0]<b[0]?-1:1);
 need([0,1,2,3].every(i=>entries[0][i]!==entries[1][i]));
 const fingerprint=createHash('sha256').update(JSON.stringify(['SYNTHETIC_COMPLETE_READBACK_V1',identity,entries,pins])).digest('hex');
 return {args,identity,url,entries,fingerprint};
}
// Independent pin preparation does not open a database or issue component pins.
export function pinCompleteOnboardingReadback(input){try{return bind(input).fingerprint;}catch{return null;}}
function checked(input){const b=bind(input);need(process.env.NODE_ENV==='test'&&b.url===process.env.DATA_INTAKE_FIXTURE_DATABASE_URL&&b.args.expectedCompleteFingerprint===b.fingerprint);return b;}
// Internal transaction composition. The public consumer below uses only the
// actual prepared adapters. No operational route or writer is registered.
async function readCompleteOnboardingSnapshot(input,{prisma,readers}={}){
 let stage='INPUT_BINDING';
 try{
  const {args,identity,entries,fingerprint}=checked(input);
  stage='SNAPSHOT';
  return await prisma.$transaction(async tx=>{
   await tx.$executeRaw`SET TRANSACTION READ ONLY`;need(await isDataIntakeFixture(tx,identity));
   stage='AUTHORITY_DOCUMENTS';
   const a=await readers.onboarding(tx);
   need(a.status==='SYNTHETIC_INTEGRATED_ONBOARDING_RECONCILED'&&a.integratedFingerprint===args.onboarding.expectedIntegratedFingerprint&&a.checkedDatasetPairs===12&&count(a.documentCount)&&a.liveSessionVerified===false&&a.actualImport===false&&a.actualGrants===false);
   stage='OPENING_BALANCES';
   const o=await readers.opening(tx);
   need(o.status==='SYNTHETIC_OPENING_BALANCE_PAIR_RECONCILED'&&o.pairFingerprint===args.opening.expectedPairFingerprint&&o.writeCount===0&&pair(o.companies));
   need(entries.every(([,code])=>o.companies.some(c=>c.companyCode===code&&count(c.dimensionsMatched)&&c.dimensionsMatched>=2)));
   // Last: the journal adapter rechecks original receipt custody after its
   // relational readback. All relational observations share this snapshot.
   stage='RESIDUAL_JOURNALS';
   const r=await readers.residual(tx);
   need(r.status==='SYNTHETIC_OWNED_RESIDUAL_RECONCILED'&&r.scopeFingerprint===args.residual.expectedScopeFingerprint&&r.originalStageAuditVerified===true&&r.journalReceiptsVerified===true&&r.residualWriteProvenanceVerified===false&&r.deferredWritesAuthorized===false&&pair(r.companies));
   const residualTargets=entries.map(([key])=>{const c=r.companies.find(x=>x.companyKey===key);need(c&&count(c.remainingResidualCount)&&valid(c.targetFingerprint,SHA)&&valid(c.physicalTargetFingerprint,SHA)&&['ADMITTED_STAGE_ONLY','PARTIAL_RESIDUAL_MATCHED','FULL_SOURCE_MATCHED'].includes(c.phase)&&(c.phase==='FULL_SOURCE_MATCHED')===(c.remainingResidualCount===0));const remainingByKind=validatedResidualCounts(c.remainingByKind,c.remainingResidualCount);need(remainingByKind);return {companyKey:key,phase:c.phase,targetFingerprint:c.targetFingerprint,physicalTargetFingerprint:c.physicalTargetFingerprint,remainingResidualCount:c.remainingResidualCount,remainingByKind};});
   stage='SNAPSHOT_COMPLETION';
   return {status:'SYNTHETIC_COMPOSITE_ONBOARDING_RECONCILED',completeFingerprint:fingerprint,checkedCompanies:2,authorityDatasetPairs:a.checkedDatasetPairs,documentCount:a.documentCount,openingDimensionsMatched:o.companies.reduce((n,c)=>n+c.dimensionsMatched,0),originalStageAuditVerified:true,journalReceiptsVerified:true,residualTargets,remainingResidualRows:residualTargets.reduce((n,c)=>n+c.remainingResidualCount,0),writeCount:0,...flags};
  },{isolationLevel:'RepeatableRead',timeout:120000});
 }catch(error){const failure=stage==='RESIDUAL_JOURNALS'?residualFailureFrom(error):null;return failure?{...hold(stage),residualFailure:failure}:hold(stage);}
}
// A recording-reader fixture may exercise the same composition but can never
// emit the actual canonical-adapter success status.
export async function exerciseCompleteOnboardingSnapshot(input,{prisma,readers}={}){
 const result=await readCompleteOnboardingSnapshot(input,{prisma,readers});
 return result.status==='HOLD'?result:{...result,status:'SYNTHETIC_COMPOSITE_COMPONENT_ONLY',canonicalAdaptersUsed:false};
}
export async function reconcileCompleteOnboardingReadback(input,{prisma}={}){
 let stage='INPUT_BINDING';
 try{
  const {args}=checked(input);stage='ADAPTER_PREPARATION';
  const [{prepareIntegratedOnboardingReadback},{prepareMappedOpeningBalancePairReadback},{prepareJournaledOwnedResidualReadback}]=await Promise.all([import('./data-onboarding-integrated-readback.mjs'),import('./data-opening-balance-reconcile.mjs'),import('./data-master-journaled-residual.mjs')]);
  stage='AUTHORITY_DOCUMENTS';const onboarding=prepareIntegratedOnboardingReadback(args.onboarding);
  stage='OPENING_BALANCES';const opening=prepareMappedOpeningBalancePairReadback(args.opening);need(typeof opening.read==='function');
  stage='RESIDUAL_JOURNALS';const residual=await prepareJournaledOwnedResidualReadback(args.residual);
  const result=await readCompleteOnboardingSnapshot(args,{prisma,readers:{onboarding,opening:opening.read,residual}});
  return result.status==='HOLD'?result:{...result,canonicalAdaptersUsed:true};
 }catch{return hold(stage);}
}
