// Read-only launch evidence intake for the existing prototype-browser operator.
// External pins are supplied by the Coordinator; a digest is not proof of origin.
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {open,lstat,realpath} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export const hash=b=>createHash('sha256').update(b).digest('hex');
const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const keys=(x,k)=>obj(x)&&Object.keys(x).length===k.length&&k.every(y=>Object.hasOwn(x,y));
const time=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x?Date.parse(x):null;
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
const roles=['BEN','NANCY','KHAIMOOK','JAI','STORE_SITE','FOREMAN','PORN','KOH','SYS_ADMIN'];
const base=['ANONYMOUS_CONTEXT','UI_LOGIN_EFFECTIVE_IDENTITY','ASSIGNED_PROJECT','SECOND_PROJECT','FOREIGN_PROJECT','COUNT_ACCESS','FOREIGN_HR','HR_EMPLOYMENT','HR_IDENTITY','HR_BANK'];
const tail=['SHELL_EN_TH_ZH_TW','NO_PRIVATE_VALUES_RENDERED','UI_LOGOUT_REVOKED'];
const optional=['POPULATED_REQUEST_READ','POPULATED_COUNT_READ','HR_WORKSPACE_ACTUAL_ROWS'];
const extras={BEN:[optional[2]],NANCY:[optional[2]],KHAIMOOK:optional.slice(0,2),JAI:[],STORE_SITE:optional.slice(0,2),FOREMAN:[optional[0]],PORN:[optional[2]],KOH:[optional[2]]};
const negative=['productionAuthorized','retainedResourcesUsed','humanUatCompleted','prototypeFrozen','fullBusinessRoleMatrixVerified','fullAuthenticatedBrowserJourneysVerified','populatedRecoveryVerified','secretsPrinted'];
const positive=['technicalAdminProbed','initialAuthenticatedBrowserVerified','businessStateUnchanged','browserSessionsRevoked'];
const cap=128*1024;
function decode(bytes,pin){
 if(!Buffer.isBuffer(bytes)||bytes.length>cap||hash(bytes)!==pin)throw Error('ARTIFACT_BYTES');
 const p=JSON.parse(bytes.toString('utf8'));
 // Producer's exclusive() writes this exact representation. Reject duplicate keys,
 // invalid UTF-8 and ambiguous encodings, even with a matching external digest.
 if(!Buffer.from(JSON.stringify(p,null,2)+'\n').equals(bytes))throw Error('ARTIFACT_ENCODING');
 return p;
}
export function inspectBrowserArtifacts(readyBytes,evidenceBytes,trust){
 const gaps=[],fail=code=>gaps.push(code);
 const result=(coverage=[])=>({status:gaps.length?'BLOCKED':trust.sourceSha===trust.candidateSha?'EXACT_SOURCE_ARTIFACTS_REVIEW_PENDING':'HISTORICAL_ARTIFACTS_ONLY',gaps,coverage:gaps.length?[]:coverage,evidenceAuthenticityVerified:false,candidateTreeVerified:false,fullBusinessRoleMatrixVerified:false,humanUatCompleted:false,prototypeFrozen:false,productionAuthorized:false,networkRequests:0});
 if(!keys(trust,['candidateSha','sourceSha','operatorMainSha','readySha256','evidenceSha256'])||![trust.candidateSha,trust.sourceSha,trust.operatorMainSha].every(sha)||![trust.readySha256,trust.evidenceSha256].every(digest)||trust.readySha256===trust.evidenceSha256){fail('EXTERNAL_PINS_INVALID');return result();}
 let ready,evidence;try{ready=decode(readyBytes,trust.readySha256);evidence=decode(evidenceBytes,trust.evidenceSha256);}catch{fail('MISSING_OR_INVALID_ARTIFACT_BYTES');return result();}
 const readyKeys=['purpose','sourceSha','status',...negative,'operatorMainSha','functionalActors','browserChecks',...positive,'observedAt','next'];
 const evidenceKeys=['observations','functionalActors','technicalAdminProbed','browserChecks','sourceSha','operatorMainSha','browserVersion','businessFingerprint'];
 if(!keys(ready,readyKeys)||!keys(evidence,evidenceKeys)||ready.purpose!=='AUTHORIZED_POPULATED_SYNTHETIC_INITIAL_BROWSER_READBACK'||ready.status!=='SYNTHETIC_BROWSER_INITIAL_READBACK_VERIFIED'||ready.next!=='COMPLETE_MATERIAL_PLAN_SUBCONTRACT_DOCUMENT_JOURNEYS_AND_POPULATED_RECOVERY'||!negative.every(k=>ready[k]===false)||!positive.every(k=>ready[k]===true)||evidence.technicalAdminProbed!==true){fail('PRODUCER_OR_BOUNDARY_INVALID');return result();}
 if([ready,evidence].some(p=>p.sourceSha!==trust.sourceSha||p.operatorMainSha!==trust.operatorMainSha||p.functionalActors!==8)||!digest(evidence.businessFingerprint)||typeof evidence.browserVersion!=='string'||! /^(Google Chrome|Chromium) \d+\.\d+\.\d+\.\d+$/.test(evidence.browserVersion)){fail('SOURCE_OPERATOR_OR_RECEIPT_INVALID');return result();}
 const rows=evidence.observations,end=time(ready.observedAt);
 if(!Array.isArray(rows)||rows.length>150||ready.browserChecks!==rows.length||evidence.browserChecks!==rows.length||end===null){fail('OBSERVATION_COUNT_OR_TIME_INVALID');return result();}
 const seen=new Set(),byRole=new Map();let previous=-Infinity,lastRole;
 for(const r of rows){
  const at=time(r?.observedAt);
  if(!keys(r,['actor','check','passed','requestId','observedAt'])||!roles.includes(r.actor)||r.passed!==true||!uuid(r.requestId)||seen.has(r.requestId)||at===null||at<previous||at>end||typeof r.check!=='string'||(lastRole!==r.actor&&byRole.has(r.actor))){fail('OBSERVATION_PROVENANCE_INVALID');return result();}
  seen.add(r.requestId);previous=at;lastRole=r.actor;
  if(!byRole.has(r.actor))byRole.set(r.actor,[]);byRole.get(r.actor).push(r.check);
 }
 const coverage=[];
 for(const role of roles){
  const got=byRole.get(role)??[];
  // Admin's non-approval inventory-view permissions are observed at runtime,
  // unlike the eight fixed synthetic actor definitions. Permit only these two
  // optional probes in producer order, never infer admin grants from them.
  const extra=role==='SYS_ADMIN'?optional.slice(0,2).filter(x=>got.includes(x)):extras[role];
  const want=[...base,...extra,...tail];
  if(got.length!==want.length||want.some((v,i)=>got[i]!==v)){fail('ROLE_PROBE_COVERAGE_'+role);continue;}
  coverage.push({role,checks:got.length});
 }
 return result(coverage);
}
// Bind both named receipts to the descriptor observations for the complete intake.
// This detects observed custody drift; the operator must still keep the directory quiescent.
const sameStat=(a,b)=>['dev','ino','size','uid','gid','mode','nlink','mtimeNs','ctimeNs'].every(k=>a[k]===b[k]);
async function readPrivate(root,name){
 const path=join(root,name),f=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{const s=await f.stat({bigint:true});if(!s.isFile()||s.size>BigInt(cap)||s.uid!==BigInt(process.getuid())||(s.mode&0o077n)||s.nlink!==1n)throw Error('UNSAFE_ARTIFACT');
  const b=Buffer.alloc(cap+1);let n=0;while(n<b.length){const {bytesRead}=await f.read(b,n,b.length-n,n);if(!bytesRead)break;n+=bytesRead;}
  if(BigInt(n)!==s.size||n>cap||!sameStat(s,await f.stat({bigint:true}))||!sameStat(s,await lstat(path,{bigint:true})))throw Error('ARTIFACT_CUSTODY_CHANGED');
  return {path,stat:s,bytes:b.subarray(0,n)};
 }finally{await f.close();}
}
async function main(args){
 if(args.length!==6)throw Error('USAGE');
 const [dir,candidateSha,sourceSha,operatorMainSha,readySha256,evidenceSha256]=args,root=resolve(dir),s=await lstat(root,{bigint:true});
 if(!s.isDirectory()||s.uid!==BigInt(process.getuid())||(s.mode&0o077n)||await realpath(root)!==root)throw Error('UNSAFE_DIRECTORY');
 const trust={candidateSha,sourceSha,operatorMainSha,readySha256,evidenceSha256};
 const ready=await readPrivate(root,'browser-ready.json'),evidence=await readPrivate(root,'browser-evidence-private.json');
 const result=inspectBrowserArtifacts(ready.bytes,evidence.bytes,trust);
 if(await realpath(root)!==root||!sameStat(ready.stat,await lstat(ready.path,{bigint:true}))||!sameStat(evidence.stat,await lstat(evidence.path,{bigint:true}))||!sameStat(s,await lstat(root,{bigint:true})))throw Error('ARTIFACT_PAIR_CUSTODY_CHANGED');
 // Historical bytes may be consistent, but must never satisfy a current-source CLI gate.
 console.log(JSON.stringify(result));if(result.status!=='EXACT_SOURCE_ARTIFACTS_REVIEW_PENDING')process.exitCode=1;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main(process.argv.slice(2)).catch(()=>{console.error('LAUNCH_R14_ARTIFACT_INTAKE_BLOCKED');process.exitCode=2;});
