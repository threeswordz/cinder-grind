// Synthetic-only orchestration of existing INF01/04/05 components.
// Caller supplies the expectation hash out of band. No real host admission,
// restore, service restart, grant, key access or external monitoring.
import {createHash} from 'node:crypto';
import {lstatSync,realpathSync,openSync,closeSync,fstatSync,readSync,constants} from 'node:fs';
import {dirname,basename,join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {verifyMountObservation,verifyRestoreReceiptJoin} from './r7-preflight.mjs';
import {probeLocalHealth} from '../monitoring/local-health-probe.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/u.test(v);
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const flags={productionAuthorized:false,hostExecutionVerified:false,rtoVerified:false,fullSecurityAdmission:false};
const hold=(stage,code)=>({status:'HOLD',stage,code,...flags});
const limits={'expectation.json':128*1024,'mountinfo.txt':1024*1024,'manifest.json':128*1024,'restore-drill-evidence.json':128*1024,'restored-runtime.json':128*1024};
const sameStat=(a,b)=>['dev','ino','size','mtimeNs','ctimeNs','mode','uid','nlink'].every(k=>a[k]===b[k]);
const text=b=>new TextDecoder('utf-8',{fatal:true}).decode(b);
function workspaceStat(root){
 if(typeof root!=='string'||resolve(root)!==root||realpathSync(root)!==root||dirname(root)!==realpathSync(tmpdir())||!/^erp-infra-r8-synthetic-[A-Za-z0-9_-]{6,80}$/u.test(basename(root)))throw Error('WORKSPACE_INVALID');
 const s=lstatSync(root,{bigint:true});
 if(!s.isDirectory()||s.uid!==BigInt(process.getuid())||(s.mode&0o077n)!==0n)throw Error('WORKSPACE_INVALID');
 return s;
}
function readBounded(root,name){
 const path=join(root,name),before=lstatSync(path,{bigint:true}),limit=limits[name];
 if(!before.isFile()||before.nlink!==1n||before.uid!==BigInt(process.getuid())||(before.mode&0o077n)!==0n||before.size<1n||before.size>BigInt(limit)||typeof constants.O_NOFOLLOW!=='number')throw Error('FIXTURE_FILE_INVALID');
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  if(!sameStat(before,fstatSync(fd,{bigint:true})))throw Error('FIXTURE_CHANGED');
  const bytes=Buffer.alloc(Number(before.size));let offset=0;
  while(offset<bytes.length){const n=readSync(fd,bytes,offset,bytes.length-offset,null);if(!n)throw Error('FIXTURE_CHANGED');offset+=n;}
  if(readSync(fd,Buffer.alloc(1),0,1,null)!==0||!sameStat(before,fstatSync(fd,{bigint:true}))||!sameStat(before,lstatSync(path,{bigint:true})))throw Error('FIXTURE_CHANGED');
  return {bytes,stat:before};
 }finally{closeSync(fd);}
}
export async function runSyntheticReadiness(root,expectationSha256){
 let stage='fixture';
 try{
  if(!hex(expectationSha256))return hold(stage,'EXPECTATION_PIN_INVALID');
  const dir=workspaceStat(root),snapshot=new Map();
  const read=name=>{const v=readBounded(root,name);snapshot.set(name,v);return v.bytes;};
  const raw=read('expectation.json');
  if(hash(raw)!==expectationSha256)return hold(stage,'EXPECTATION_PIN_MISMATCH');
  const cfg=JSON.parse(text(raw));
  if(!exact(cfg,['version','purpose','mount','mountSha256','restore','origin','timeoutMs'])||cfg.version!==1||cfg.purpose!=='synthetic-infra-readiness'||!hex(cfg.mountSha256)||typeof cfg.origin!=='string'||!Number.isInteger(cfg.timeoutMs)||cfg.timeoutMs<50||cfg.timeoutMs>10000)return hold(stage,'EXPECTATION_INVALID');
  const u=new URL(cfg.origin);
  if(u.protocol!=='http:'||u.hostname!=='127.0.0.1'||!u.port||cfg.origin!==u.origin)return hold(stage,'NON_LOOPBACK_TARGET');
  stage='mount';
  const mount=read('mountinfo.txt');
  if(hash(mount)!==cfg.mountSha256)return hold(stage,'MOUNT_PIN_MISMATCH');
  const m=verifyMountObservation(cfg.mount,text(mount));
  if(m.status!=='MOUNT_OBSERVATION_MATCH')return hold(stage,m.code);
  stage='restore';
  const r=verifyRestoreReceiptJoin(cfg.restore,{manifest:read('manifest.json'),physical:read('restore-drill-evidence.json'),runtime:read('restored-runtime.json')});
  if(r.status!=='RESTORE_RECEIPTS_LINKED_ONLY')return hold(stage,r.code);
  stage='health';
  const health=await probeLocalHealth({origin:cfg.origin,timeoutMs:cfg.timeoutMs});
  if(health.status!=='LOCAL_HEALTH_PASS')return hold(stage,'LOCAL_HEALTH_HOLD');
  stage='readback';
  if(!sameStat(dir,workspaceStat(root)))return hold(stage,'WORKSPACE_CHANGED');
  for(const [name,old] of snapshot){const current=readBounded(root,name);if(!sameStat(old.stat,current.stat)||!old.bytes.equals(current.bytes))return hold(stage,'FIXTURE_CHANGED');}
  return {status:'SYNTHETIC_READINESS_COMPOSED_PASS',mount:m.status,restore:r.status,health:health.status,expectationSha256,...flags};
 }catch{return hold(stage,'INPUT_OR_READ_FAILED');}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const args=process.argv.slice(2);
 const result=args.length===2?await runSyntheticReadiness(...args):hold('fixture','USAGE_WORKSPACE_EXPECTATION_SHA256');
 console.log(JSON.stringify(result));
 if(result.status!=='SYNTHETIC_READINESS_COMPOSED_PASS')process.exitCode=1;
}
