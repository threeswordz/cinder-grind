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
const require=createRequire(new URL('../../apps/api/package.json',import.meta.url));
const SHA=/^[a-f0-9]{64}$/u,ID=/^[a-f0-9]{32}$/u,SYN=/^SYN_[A-Z0-9_]{1,46}$/u;
const valid=(v,re)=>typeof v==='string'&&re.test(v),need=v=>{if(!v)throw Error('SYNTHETIC_CUTOVER_SOURCE_HOLD');};
const shape=(v,k)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const pair=v=>Array.isArray(v)&&v.length===2;
const count=v=>Number.isSafeInteger(v)&&v>=0;
const flags={actualImport:false,actualGrants:false,deferredWritesAuthorized:false,residualWriteProvenanceVerified:false,cutoverAuthorized:false,businessAcceptance:false,productionAuthorized:false,gl09GateClosed:false};
const hold=()=>({status:'HOLD',code:'SYNTHETIC_CUTOVER_SOURCE_HOLD',...flags});
const residualFields=['companyKey','companyCode','expectedCompanyId','source','before','expectedStageFingerprint','actorId','correlationId'];
const authorityFields=['bindings','scopes','source','expectedMappingFingerprint','expectedSourceFingerprint','expectedPhysicalMappingFingerprint'];
const documentFields=['scopes','source','mapping','expectedSourceFingerprint','expectedMappingFingerprint','expectedScopeFingerprint'];
const openingFields=['companyCode','payload','mapping','expectedSourceFingerprint','expectedTargetFingerprint','targetPinMode','expectedMappingFingerprint'];
async function privateWorkspace(path,prefix){
 need(typeof path==='string'&&resolve(path)===path&&await realpath(path)===path&&dirname(path)===await realpath(tmpdir())&&basename(path).startsWith(prefix));
 const s=await lstat(path);need(s.isDirectory()&&s.uid===process.getuid()&&!(s.mode&0o077));return path;
}
function targets(rows,keys){
 need(pair(rows));const result=rows.map(r=>{need(shape(r,['companyKey','phase','targetFingerprint','remainingResidualCount'])&&valid(r.companyKey,SYN)&&valid(r.targetFingerprint,SHA)&&count(r.remainingResidualCount)&&['ADMITTED_STAGE_ONLY','PARTIAL_RESIDUAL_MATCHED','FULL_SOURCE_MATCHED'].includes(r.phase)&&(r.phase==='FULL_SOURCE_MATCHED')===(r.remainingResidualCount===0));return [r.companyKey,r.phase,r.targetFingerprint,r.remainingResidualCount];}).sort((a,b)=>a[0]<b[0]?-1:1);
 need(result[0][0]!==result[1][0]&&result.every(r=>keys.includes(r[0]))&&Number.isSafeInteger(result[0][3]+result[1][3]));return result;
}
export async function readCutoverSource(stream,expectedSourceEnvelopeSha256){
 const {NODE_ENV,DATA_INTAKE_CUTOVER_SOURCE_TEST:enabled,DATA_INTAKE_FIXTURE_IDENTITY:identity,DATA_INTAKE_FIXTURE_DATABASE_URL:url,DATA_INTAKE_DOCUMENT_WORKSPACE:documentPath,DATA_INTAKE_RECEIPT_WORKSPACES:receiptPaths}=process.env;
 need(NODE_ENV==='test'&&enabled==='YES'&&valid(identity,ID)&&typeof url==='string'&&valid(expectedSourceEnvelopeSha256,SHA));requireFixtureUrl(url,identity);
 const chunks=[];let bytes=0;for await(const chunk of stream){need(Buffer.isBuffer(chunk)||chunk instanceof Uint8Array);bytes+=chunk.byteLength;need(bytes<=32*1024*1024);chunks.push(chunk);}
 const raw=Buffer.concat(chunks);need(createHash('sha256').update(raw).digest('hex')===expectedSourceEnvelopeSha256);
 const manifest=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw));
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
export function compareCutoverSourceResult(prepared,result){
 try{
  need(result?.status==='SYNTHETIC_COMPOSITE_ONBOARDING_RECONCILED'&&result.canonicalAdaptersUsed===true&&result.completeFingerprint===prepared.input.expectedCompleteFingerprint&&result.checkedCompanies===2&&result.authorityDatasetPairs===12&&count(result.documentCount)&&count(result.openingDimensionsMatched)&&result.openingDimensionsMatched>=4&&result.originalStageAuditVerified===true&&result.journalReceiptsVerified===true&&result.writeCount===0);
  need(['actualImport','actualGrants','deferredWritesAuthorized','residualWriteProvenanceVerified','liveSessionVerified','businessAcceptance','productionAuthorized','gl09GateClosed'].every(k=>result[k]===false));
  const actual=targets(result.residualTargets,prepared.expected.map(r=>r[0]));need(JSON.stringify(actual)===JSON.stringify(prepared.expected));
  const remaining=actual.reduce((n,r)=>n+r[3],0);need(result.remainingResidualRows===remaining);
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
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const result=process.argv.length===4&&process.argv[2]==='--compare'?await runCutoverSource(process.stdin,process.argv[3]):hold();
 console.log(JSON.stringify(result));if(result.status==='HOLD')process.exitCode=1;
}
