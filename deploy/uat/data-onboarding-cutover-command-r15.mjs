// DATA01/03/04: compare an independently retained synthetic cutover-source
// envelope against the existing canonical composite readback. Never import,
// retry a writer, derive a new source pin, or authorize cutover.
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {basename,dirname,resolve} from 'node:path';
import {realpath,lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {requireFixtureUrl} from './data-intake-fixture-identity.mjs';
import {pinCompleteOnboardingReadback,reconcileCompleteOnboardingReadback} from './data-onboarding-complete-readback-r14.mjs';
import {validatedResidualCounts,validatedResidualFailure} from './data-onboarding-cutover-variance-evidence.mjs';
const require=createRequire(new URL('../../apps/api/package.json',import.meta.url));
const SHA=/^[a-f0-9]{64}$/u,ID=/^[a-f0-9]{32}$/u,SYN=/^SYN_[A-Z0-9_]{1,46}$/u;
const valid=(v,re)=>typeof v==='string'&&re.test(v),need=v=>{if(!v)throw Error('SYNTHETIC_CUTOVER_SOURCE_HOLD');};
const shape=(v,k)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const pair=v=>Array.isArray(v)&&v.length===2;
const count=v=>Number.isSafeInteger(v)&&v>=0;
const flags={actualImport:false,actualGrants:false,liveSessionVerified:false,deferredWritesAuthorized:false,residualWriteProvenanceVerified:false,cutoverAuthorized:false,businessAcceptance:false,productionAuthorized:false,gl09GateClosed:false};
const hold=()=>({status:'HOLD',code:'SYNTHETIC_CUTOVER_SOURCE_HOLD',...flags});
const residualFields=['companyKey','companyCode','expectedCompanyId','source','before','expectedStageFingerprint','actorId','correlationId'];
const authorityFields=['bindings','scopes','source','expectedMappingFingerprint','expectedSourceFingerprint','expectedPhysicalMappingFingerprint'];
const documentFields=['scopes','source','mapping','expectedSourceFingerprint','expectedMappingFingerprint','expectedScopeFingerprint'];
const openingFields=['companyCode','payload','mapping','expectedSourceFingerprint','expectedTargetFingerprint','targetPinMode','expectedMappingFingerprint'];
async function privateWorkspace(path,prefix){
 need(typeof path==='string'&&resolve(path)===path&&await realpath(path)===path&&dirname(path)===await realpath(tmpdir())&&basename(path).startsWith(prefix));
 const s=await lstat(path);need(s.isDirectory()&&s.uid===process.getuid()&&!(s.mode&0o077));return path;
}
function targets(rows,keys,physical=false){
 need(pair(rows));const result=rows.map(r=>{need(shape(r,['companyKey','phase','targetFingerprint','remainingResidualCount',...(physical?['physicalTargetFingerprint','remainingByKind']:[])])&&(!physical||valid(r.physicalTargetFingerprint,SHA))&&valid(r.companyKey,SYN)&&valid(r.targetFingerprint,SHA)&&count(r.remainingResidualCount)&&['ADMITTED_STAGE_ONLY','PARTIAL_RESIDUAL_MATCHED','FULL_SOURCE_MATCHED'].includes(r.phase)&&(r.phase==='FULL_SOURCE_MATCHED')===(r.remainingResidualCount===0));const remaining=physical?validatedResidualCounts(r.remainingByKind,r.remainingResidualCount):null;need(!physical||remaining);return [r.companyKey,r.phase,r.targetFingerprint,r.remainingResidualCount,...(physical?[r.physicalTargetFingerprint,remaining]:[])];}).sort((a,b)=>a[0]<b[0]?-1:1);
 need(result[0][0]!==result[1][0]&&result.every(r=>keys.includes(r[0]))&&Number.isSafeInteger(result[0][3]+result[1][3]));return result;
}
async function readBounded(stream,limit){
 const chunks=[];let bytes=0;
 for await(const chunk of stream){need(Buffer.isBuffer(chunk)||chunk instanceof Uint8Array);bytes+=chunk.byteLength;need(bytes<=limit);chunks.push(chunk);}
 return Buffer.concat(chunks);
}
const parseBytes=raw=>JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw));
const hash=raw=>createHash('sha256').update(raw).digest('hex');
export async function readCutoverSource(stream,expectedSourceEnvelopeSha256){
 const {NODE_ENV,DATA_INTAKE_CUTOVER_SOURCE_TEST:enabled,DATA_INTAKE_FIXTURE_IDENTITY:identity,DATA_INTAKE_FIXTURE_DATABASE_URL:url,DATA_INTAKE_DOCUMENT_WORKSPACE:documentPath,DATA_INTAKE_RECEIPT_WORKSPACES:receiptPaths}=process.env;
 need(NODE_ENV==='test'&&enabled==='YES'&&valid(identity,ID)&&typeof url==='string'&&valid(expectedSourceEnvelopeSha256,SHA));requireFixtureUrl(url,identity);
 const raw=await readBounded(stream,32*1024*1024);need(hash(raw)===expectedSourceEnvelopeSha256);
 const manifest=parseBytes(raw);
 need(shape(manifest,['residual','onboarding','opening','expectedCompleteFingerprint','expectedResidualTargets']));
 const {residual,onboarding,opening}=manifest;
 need(shape(residual,['scopes','expectedScopeFingerprint'])&&shape(onboarding,['authority','documents','expectedIntegratedFingerprint'])&&shape(opening,['scopes','expectedPairFingerprint']));
 need(pair(residual.scopes)&&residual.scopes.every(s=>shape(s,residualFields))&&shape(onboarding.authority,authorityFields)&&shape(onboarding.documents,documentFields)&&pair(opening.scopes)&&opening.scopes.every(s=>shape(s,openingFields)));
 const keys=residual.scopes.map(s=>s.companyKey);need(keys.every(k=>valid(k,SYN))&&new Set(keys).size===2);
 const expected=targets(manifest.expectedResidualTargets,keys);
 need(typeof receiptPaths==='string'&&receiptPaths.length<=8192);const paths=JSON.parse(receiptPaths);need(shape(paths,keys)&&new Set(Object.values(paths)).size===2);
 const workspace=await privateWorkspace(documentPath,'erp-syn-doc-tieout-'+identity+'-');
 for(const key of keys)await privateWorkspace(paths[key],'erp-synthetic-import-journal-'+identity+'-');
 const input={residual:{...residual,identity,url,scopes:residual.scopes.map(s=>({...s,workspace:paths[s.companyKey]}))},onboarding:{...onboarding,authority:{...onboarding.authority,identity,url},documents:{...onboarding.documents,identity,url,workspace}},opening:{...opening,scopes:opening.scopes.map(s=>({...s,identity,url}))},expectedCompleteFingerprint:manifest.expectedCompleteFingerprint};
 need(valid(input.expectedCompleteFingerprint,SHA)&&pinCompleteOnboardingReadback(input)===input.expectedCompleteFingerprint);
 return {input,expected,expectedSourceEnvelopeSha256};
}
// The operator's expected target state is independent of the present DB.
// Even a valid later residual progression cannot reuse this exact receipt.
function validatedCutoverResult(prepared,result){
  need(result?.status==='SYNTHETIC_COMPOSITE_ONBOARDING_RECONCILED'&&result.canonicalAdaptersUsed===true&&result.completeFingerprint===prepared.input.expectedCompleteFingerprint&&result.checkedCompanies===2&&result.authorityDatasetPairs===12&&count(result.documentCount)&&count(result.openingDimensionsMatched)&&result.openingDimensionsMatched>=4&&result.originalStageAuditVerified===true&&result.journalReceiptsVerified===true&&result.writeCount===0);
  need(['actualImport','actualGrants','deferredWritesAuthorized','residualWriteProvenanceVerified','liveSessionVerified','businessAcceptance','productionAuthorized','gl09GateClosed'].every(k=>result[k]===false));
  const actual=targets(result.residualTargets,prepared.expected.map(r=>r[0]),true);
  const remaining=actual.reduce((n,r)=>n+r[3],0);need(result.remainingResidualRows===remaining);
  return {actual,remaining};
}
export function compareCutoverSourceResult(prepared,result){
 try{
  const {actual,remaining}=validatedCutoverResult(prepared,result);
  need(JSON.stringify(actual.map(r=>r.slice(0,4)))===JSON.stringify(prepared.expected));
  return {status:'SYNTHETIC_CUTOVER_SOURCE_COMPONENT_ONLY',canonicalAdaptersUsed:false,sourceEnvelopeSha256:prepared.expectedSourceEnvelopeSha256,completeFingerprint:result.completeFingerprint,checkedCompanies:2,authorityDatasetPairs:12,documentCount:result.documentCount,openingDimensionsMatched:result.openingDimensionsMatched,remainingResidualRows:remaining,residualRecoveryRequired:remaining>0,originalStageAuditVerified:true,journalReceiptsVerified:true,writeCount:0,...flags};
 }catch{return hold();}
}
export async function runCutoverSource(stream,expectedSourceEnvelopeSha256,{prisma}={}){
 let owned;try{
  const prepared=await readCutoverSource(stream,expectedSourceEnvelopeSha256);
  if(!prisma){const {PrismaClient}=require('@prisma/client');owned=new PrismaClient({datasourceUrl:prepared.input.residual.url,log:[]});}
  const result=compareCutoverSourceResult(prepared,await reconcileCompleteOnboardingReadback(prepared.input,{prisma:prisma??owned}));
  return result.status==='HOLD'?result:{...result,status:'SYNTHETIC_CUTOVER_SOURCE_RECONCILED',canonicalAdaptersUsed:true};
 }catch{return hold();}finally{await owned?.$disconnect().catch(()=>{});}
}
// V2 operator protocol: stdin is one JSON object containing canonical base64
// encodings of the original raw R15 source envelope and a separately retained
// physical target receipt. Both byte digests are passed independently. Never
// generate a receipt from the current target, rewrite either pin, or retry a write.
const version='SYNTHETIC_MASTER_OWNED_TARGET_V2';
const stages=new Set(['INPUT_BINDING','ADAPTER_PREPARATION','SNAPSHOT','AUTHORITY_DOCUMENTS','OPENING_BALANCES','RESIDUAL_JOURNALS','SNAPSHOT_COMPLETION']);
const actions={
 SOURCE_EVIDENCE_INVALID:'RESTORE_ORIGINAL_SOURCE_ENVELOPE_AND_PIN',
 PHYSICAL_TARGET_EVIDENCE_INVALID:'RESTORE_INDEPENDENT_V2_TARGET_RECEIPT_AND_PIN',
 INPUT_BINDING:'REVIEW_ORIGINAL_SCOPE_AND_COMPONENT_PINS',
 ADAPTER_PREPARATION:'REVIEW_CANONICAL_ADAPTER_AVAILABILITY',
 SNAPSHOT:'VERIFY_OWNED_DISPOSABLE_FIXTURE_AND_RETRY_SAME_PINS',
 AUTHORITY_DOCUMENTS:'REVIEW_AUTHORITY_AND_DOCUMENT_CUSTODY',
 OPENING_BALANCES:'REVIEW_INDEPENDENT_OPENING_BALANCE_EVIDENCE',
 RESIDUAL_JOURNALS:'REVIEW_SEALED_STAGE_JOURNALS_AND_RESIDUAL_SCOPE',
 SNAPSHOT_COMPLETION:'RETRY_READ_ONLY_WITH_ORIGINAL_PINS',
 CANONICAL_READBACK_INVALID:'REVIEW_CANONICAL_READBACK_BEFORE_RETRY',
 TARGET_VARIANCE:'INVESTIGATE_VARIANCE_RETAIN_ORIGINAL_PINS',
 RESIDUAL_INCOMPLETE:'REVIEW_DEFERRED_RESIDUAL_WITH_COORDINATOR',
 MATCHED_HELD:'RETAIN_EVIDENCE_AWAIT_SEPARATE_ACCEPTANCE',
};
function varianceHold(reason){return {...hold(),varianceCode:reason,nextAction:actions[reason],writeCount:0,automaticRepin:false,automaticRetry:false,cutoverState:'HOLD'};}
function decodeFramePart(value,max){
 need(typeof value==='string'&&value.length<=Math.ceil(max/3)*4&&value.length%4===0&&/^[A-Za-z0-9+/]*={0,2}$/u.test(value));
 const raw=Buffer.from(value,'base64');need(raw.length>0&&raw.length<=max&&raw.toString('base64')===value);return raw;
}
export async function readCutoverVarianceSource(stream,sourceSha,targetSha){
 let sourceRaw,frame;
 try{
  frame=parseBytes(await readBounded(stream,45*1024*1024));
  need(shape(frame,['sourceEnvelopeBase64','physicalTargetReceiptBase64']));
  sourceRaw=decodeFramePart(frame.sourceEnvelopeBase64,32*1024*1024);
 }catch{return varianceHold('SOURCE_EVIDENCE_INVALID');}
 let prepared;
 try{prepared=await readCutoverSource([sourceRaw],sourceSha);}catch{return varianceHold('SOURCE_EVIDENCE_INVALID');}
 try{
  const targetRaw=decodeFramePart(frame.physicalTargetReceiptBase64,8192);
  need(valid(targetSha,SHA)&&hash(targetRaw)===targetSha);
  const receipt=parseBytes(targetRaw);
  need(shape(receipt,['version','sourceEnvelopeSha256','targets'])&&receipt.version===version&&receipt.sourceEnvelopeSha256===sourceSha&&pair(receipt.targets));
  const keys=prepared.expected.map(r=>r[0]);
  const pins=receipt.targets.map(r=>{need(shape(r,['companyKey','targetFingerprint'])&&keys.includes(r.companyKey)&&valid(r.targetFingerprint,SHA));return [r.companyKey,r.targetFingerprint];}).sort((a,b)=>a[0]<b[0]?-1:1);
  need(pins.every((r,i)=>r[0]===keys[i]));
  return {...prepared,physicalTargetReceiptSha256:targetSha,physicalPins:pins};
 }catch{return varianceHold('PHYSICAL_TARGET_EVIDENCE_INVALID');}
}
// This pure comparison is component-only. Never disclose Company keys, target
// hashes, UUIDs, rows, balances or credentials in variance output. Slots refer
// to lexically ordered synthetic Company keys in the operator's private envelope.
export function compareCutoverVarianceResult(prepared,result){
 if(result?.status==='HOLD'){
  const reason=stages.has(result.failureStage)?result.failureStage:'CANONICAL_READBACK_INVALID';
  const failure=reason==='RESIDUAL_JOURNALS'?validatedResidualFailure(result.residualFailure):null;
  if(!failure)return varianceHold(reason);
  const nextAction={
   TARGET_READ_FAILED:'VERIFY_DISPOSABLE_TARGET_READ_AND_RETRY_SAME_PINS',
   TARGET_SCOPE_OR_PROJECTION_INVALID:'INVESTIGATE_COMPANY_SCOPE_AND_RELATIONSHIP_VARIANCE',
   RESIDUAL_TIEOUT_INVALID:'INVESTIGATE_COMPANY_SOURCE_TO_TARGET_VARIANCE',
   PHYSICAL_FINGERPRINT_INVALID:'REVIEW_COMPANY_PHYSICAL_TARGET_PROJECTION',
   ORIGINAL_AUDIT_VERIFICATION_FAILED:'REVIEW_COMPANY_ORIGINAL_STAGE_AUDIT_AND_RECEIPTS',
  }[failure.code];
  return {...varianceHold(reason),residualFailure:failure,nextAction};
 }
 try{
  const {actual,remaining}=validatedCutoverResult(prepared,result);
  need(valid(prepared.physicalTargetReceiptSha256,SHA)&&pair(prepared.physicalPins));
  const companies=actual.map((r,i)=>{
   const expected=prepared.expected[i],physical=prepared.physicalPins[i];
   need(physical[0]===r[0]&&valid(physical[1],SHA)&&r[0]===expected[0]);
   const phaseMatched=r[1]===expected[1],logicalTargetMatched=r[2]===expected[2],physicalTargetMatched=r[4]===physical[1],residualCountMatched=r[3]===expected[3];
   return {companySlot:i+1,phaseMatched,logicalTargetMatched,physicalTargetMatched,residualCountMatched,expectedResidualCount:expected[3],observedResidualCount:r[3],phase:r[1],remainingByKind:r[5],
    variance:!(phaseMatched&&logicalTargetMatched&&physicalTargetMatched&&residualCountMatched)};
  });
  const divergent=companies.some(c=>c.variance);
  const reason=divergent?'TARGET_VARIANCE':remaining?'RESIDUAL_INCOMPLETE':'MATCHED_HELD';
  return {status:divergent?'HOLD':'SYNTHETIC_CUTOVER_VARIANCE_COMPONENT_ONLY',canonicalAdaptersUsed:false,varianceCode:reason,nextAction:actions[reason],
   targetPinVersion:version,independentPhysicalTargetEvidenceMatched:companies.every(c=>c.physicalTargetMatched),
   sourceEnvelopeSha256:prepared.expectedSourceEnvelopeSha256,physicalTargetReceiptSha256:prepared.physicalTargetReceiptSha256,
   companies,remainingResidualRows:remaining,residualRecoveryRequired:divergent||remaining>0,cutoverState:divergent?'HOLD':remaining?'INCOMPLETE_RESIDUAL_RECOVERY_REQUIRED':'MATCHED_NOT_AUTHORIZED',
   originalStageAuditVerified:true,journalReceiptsVerified:true,writeCount:0,automaticRepin:false,automaticRetry:false,...flags};
 }catch{return varianceHold('CANONICAL_READBACK_INVALID');}
}
export async function runCutoverVariance(stream,sourceSha,targetSha,{prisma}={}){
 let owned;
 try{
  const prepared=await readCutoverVarianceSource(stream,sourceSha,targetSha);
  if(prepared.status==='HOLD')return prepared;
  if(!prisma){const {PrismaClient}=require('@prisma/client');owned=new PrismaClient({datasourceUrl:prepared.input.residual.url,log:[]});}
  const result=await reconcileCompleteOnboardingReadback(prepared.input,{prisma:prisma??owned});
  const variance=compareCutoverVarianceResult(prepared,result);
  if(result.status==='HOLD'||!variance.companies)return variance;
  return {...variance,status:variance.status==='HOLD'?'HOLD':'SYNTHETIC_CUTOVER_VARIANCE_RECONCILED',canonicalAdaptersUsed:true};
 }catch{return varianceHold('SNAPSHOT');}finally{await owned?.$disconnect().catch(()=>{});}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const result=process.argv.length===5&&process.argv[2]==='--compare-v2'?await runCutoverVariance(process.stdin,process.argv[3],process.argv[4]):process.argv.length===4&&process.argv[2]==='--compare'?await runCutoverSource(process.stdin,process.argv[3]):hold();
 console.log(JSON.stringify(result));if(result.status==='HOLD')process.exitCode=1;
}
