// Compare-only command for the existing integrated synthetic onboarding reader.
// No pin issuance, grants, imports, or operational database selection.
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {basename,dirname,resolve} from 'node:path';
import {realpath,lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {requireFixtureUrl} from './data-intake-fixture-identity.mjs';
const require=createRequire(new URL('../../apps/api/package.json',import.meta.url));
const SHA=/^[a-f0-9]{64}$/u, ID=/^[a-f0-9]{32}$/u;
const need=v=>{if(!v)throw Error('SYNTHETIC_ONBOARDING_COMMAND_HOLD');};
const shape=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const hold=()=>({status:'HOLD',code:'SYNTHETIC_ONBOARDING_COMMAND_HOLD',actualGrants:false,actualImport:false,businessAcceptance:false,productionAuthorized:false,gl09GateClosed:false});
const authorityFields=['bindings','scopes','source','expectedMappingFingerprint','expectedSourceFingerprint','expectedPhysicalMappingFingerprint'];
const documentFields=['scopes','source','mapping','expectedSourceFingerprint','expectedMappingFingerprint','expectedScopeFingerprint'];
export async function readOnboardingFixtureInput(stream){
 const {NODE_ENV,DATA_INTAKE_FIXTURE_DATABASE_URL:url,DATA_INTAKE_FIXTURE_IDENTITY:identity,DATA_INTAKE_DOCUMENT_WORKSPACE:workspace}=process.env;
 need(NODE_ENV==='test'&&typeof identity==='string'&&ID.test(identity)&&typeof url==='string');requireFixtureUrl(url,identity);
 need(typeof workspace==='string'&&resolve(workspace)===workspace&&await realpath(workspace)===workspace&&dirname(workspace)===await realpath(tmpdir())&&basename(workspace).startsWith('erp-syn-doc-tieout-'+identity+'-'));
 const dir=await lstat(workspace);need(dir.isDirectory()&&dir.uid===process.getuid()&&!(dir.mode&0o077));
 const chunks=[];let size=0;
 for await(const chunk of stream){need(Buffer.isBuffer(chunk)||chunk instanceof Uint8Array);size+=chunk.byteLength;need(size<=1024*1024);chunks.push(chunk);}
 const input=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks)));
 need(shape(input,['authority','documents','expectedIntegratedFingerprint'])&&shape(input.authority,authorityFields)&&shape(input.documents,documentFields));
 need([input.expectedIntegratedFingerprint,...authorityFields.filter(k=>k.startsWith('expected')).map(k=>input.authority[k]),...documentFields.filter(k=>k.startsWith('expected')).map(k=>input.documents[k])].every(v=>typeof v==='string'&&SHA.test(v)));
 need([input.authority.bindings,input.authority.scopes,input.authority.source,input.documents.scopes].every(v=>Array.isArray(v)&&v.length===2));
 need([input.documents.source,input.documents.mapping].every(v=>Array.isArray(v)&&v.length<=100));
 // Environment exclusively selects the fixture connection and document custody.
 return {authority:{...input.authority,url,identity},documents:{...input.documents,url,identity,workspace},expectedIntegratedFingerprint:input.expectedIntegratedFingerprint};
}
export async function runOnboardingFixtureInput(stream,{prisma}={}){
 let owned;
 try{
  const input=await readOnboardingFixtureInput(stream);
  const {pinIntegratedOnboarding,reconcileIntegratedOnboarding}=await import('./data-onboarding-integrated-readback.mjs');
  need(pinIntegratedOnboarding(input)===input.expectedIntegratedFingerprint);
  if(!prisma){const {PrismaClient}=require('@prisma/client');owned=new PrismaClient({datasourceUrl:input.authority.url,log:[]});}
  const result=await reconcileIntegratedOnboarding(input,{prisma:prisma??owned});
  return result.status==='SYNTHETIC_INTEGRATED_ONBOARDING_RECONCILED'?result:hold();
 }catch{return hold();}finally{await owned?.$disconnect().catch(()=>{});}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const result=process.argv.length===3&&process.argv[2]==='--compare'?await runOnboardingFixtureInput(process.stdin):hold();
 console.log(JSON.stringify(result));if(result.status==='HOLD')process.exitCode=1;
}
