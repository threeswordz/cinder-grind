// DATA01/02: private disposable receipt journal. No data, URLs or credentials.
// Never recovers uncertain commits by guessing success or automatically retrying.
import {createHash,randomBytes} from 'node:crypto';
import {lstat,realpath,open,link,unlink,mkdtemp,rm} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join,dirname,basename,resolve} from 'node:path';
import {tmpdir} from 'node:os';
const SHA=/^[a-f0-9]{64}$/u,ID=/^[a-f0-9]{32}$/u,UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const need=v=>{if(!v)throw Error('SYNTHETIC_RECEIPT_JOURNAL_HOLD');};
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const hold=()=>({status:'HOLD',code:'SYNTHETIC_RECEIPT_JOURNAL_HOLD',actualImport:false,productionAuthorized:false});
const fields=['identity','companyId','actorId','correlationId','ownedPlanFingerprint','planFingerprint','sourceFingerprint','beforeFingerprint','afterFingerprint','expectedCount'];
function binding(value){
 const hasStage=Object.hasOwn(value??{},'stageFingerprint');
 need(value&&Object.keys(value).length===fields.length+(hasStage?1:0)&&fields.every(k=>Object.hasOwn(value,k)));
 const v=Object.fromEntries(fields.map(k=>[k,value[k]]));
 if(hasStage){need(typeof value.stageFingerprint==='string'&&SHA.test(value.stageFingerprint));v.stageFingerprint=value.stageFingerprint;}
 need(typeof v.identity==='string'&&ID.test(v.identity)&&['companyId','actorId','correlationId'].every(k=>typeof v[k]==='string'&&UUID.test(v[k]))&&fields.slice(4,9).every(k=>typeof v[k]==='string'&&SHA.test(v[k]))&&Number.isSafeInteger(v.expectedCount)&&v.expectedCount>0&&v.expectedCount<=20000);
 return v;
}
export function syntheticReceiptBinding(input,context,stageFingerprint){
 try{return binding({identity:input.identity,companyId:input.expectedCompanyId,actorId:context.auth.userId,correlationId:context.correlationId,ownedPlanFingerprint:input.expectedOwnedPlanFingerprint,planFingerprint:input.expectedPlanFingerprint,sourceFingerprint:input.receipt.rawSourceFingerprint,beforeFingerprint:input.receipt.beforeFingerprint,afterFingerprint:input.receipt.afterFingerprint,expectedCount:Object.values(input.receipt.inserted).reduce((a,b)=>a+b,0),...(stageFingerprint===undefined?{}:{stageFingerprint})});}catch{return null;}
}
async function syncDir(path){const fd=await open(path,'r');try{await fd.sync();}finally{await fd.close();}}
async function publish(path,name,value){
 const temp=join(path,'.pending-'+randomBytes(16).toString('hex')),dest=join(path,name);let fd;
 try{fd=await open(temp,'wx',0o600);await fd.writeFile(JSON.stringify(value)+'\n','utf8');await fd.sync();await fd.close();fd=undefined;
  // Atomic no-clobber publication; even a competing invocation cannot replace it.
  await link(temp,dest);await unlink(temp);await syncDir(path);
 }finally{await fd?.close();await unlink(temp).catch(()=>{});}
}
export async function createSyntheticReceiptWorkspace(identity){
 need(typeof identity==='string'&&ID.test(identity));const path=await mkdtemp(join(await realpath(tmpdir()),'erp-synthetic-import-journal-'+identity+'-'));
 try{await publish(path,'fixture.identity',{identity});return path;}catch(e){await rm(path,{recursive:true,force:true});throw e;}
}
const sameStat=(a,b)=>['dev','ino','size','uid','gid','mode','nlink','mtimeNs','ctimeNs'].every(k=>a[k]===b[k]);
async function checkedWorkspace(path,identity,observations){
 need(typeof path==='string'&&resolve(path)===path&&await realpath(path)===path&&dirname(path)===await realpath(tmpdir())&&basename(path).startsWith('erp-synthetic-import-journal-'+identity+'-'));
 const d=await lstat(path,{bigint:true});need(d.isDirectory()&&d.uid===BigInt(process.getuid())&&!(d.mode&0o077n));
 const m=await readRecord(path,'fixture.identity',observations);need(m?.identity===identity&&Object.keys(m).length===1);return d;
}
async function readRecord(path,name,observations){
 const file=join(path,name);let fd;try{fd=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}catch(e){if(e.code==='ENOENT')return null;throw e;}
 try{
  const s=await fd.stat({bigint:true});need(s.isFile()&&s.uid===BigInt(process.getuid())&&s.nlink===1n&&!(s.mode&0o077n)&&s.size>0n&&s.size<=8192n);
  // Read at most one byte beyond the admitted length. A growing file must
  // not turn a bounded receipt into an unbounded read or a valid prefix.
  const bytes=Buffer.alloc(Number(s.size)+1);let length=0;
  while(length<bytes.length){const {bytesRead}=await fd.read(bytes,length,bytes.length-length,length);if(bytesRead===0)break;length+=bytesRead;}
  const after=await fd.stat({bigint:true}),named=await lstat(file,{bigint:true});
  need(length===Number(s.size)&&sameStat(s,after)&&sameStat(s,named));
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,length)),record=JSON.parse(text);
  // Only ENOENT denotes absence. All present records must be canonical
  // objects emitted by publish, including the single terminal newline.
  need(record!==null&&Object.getPrototypeOf(record)===Object.prototype&&JSON.stringify(record)+'\n'===text);
  observations?.push({file,stat:s});return record;
 }finally{await fd.close();}
}
function validateResult(result,v,replay){
 need(result?.status===(replay?'SYNTHETIC_TRANSACTION_REPLAY_NOOP':'SYNTHETIC_TRANSACTION_RECONCILED')&&result.actualImport===false&&result.productionAuthorized===false&&result.planFingerprint===v.planFingerprint&&result.afterFingerprint===v.afterFingerprint&&result.simulatedInsertCount===(replay?0:v.expectedCount)&&result.auditCount===v.expectedCount&&typeof result.auditFingerprint==='string'&&SHA.test(result.auditFingerprint));
}
// execute is the caller's existing owned canonical audited service adapter.
// The journal is evidence transport, not authorization or a transaction manager.
export async function runSyntheticReceiptJournal({workspace,binding:raw,execute}){
 try{
  const v=binding(structuredClone(raw)),bindingFingerprint=hash(['SYNTHETIC_IMPORT_JOURNAL_V1',v]);need(typeof execute==='function');await checkedWorkspace(workspace,v.identity);
  const prefix=v.correlationId,attemptName=prefix+'.attempt.json',commitName=prefix+'.commit.json';
  const attempt=await readRecord(workspace,attemptName),commit=await readRecord(workspace,commitName);
  if(attempt!==null||commit!==null){
   need(attempt?.bindingFingerprint===bindingFingerprint&&commit?.bindingFingerprint===bindingFingerprint&&Object.keys(attempt).length===1&&Object.keys(commit).length===2&&typeof commit.auditFingerprint==='string'&&SHA.test(commit.auditFingerprint));
   const replay=await execute(commit.auditFingerprint);validateResult(replay,v,true);need(replay.auditFingerprint===commit.auditFingerprint);
   return {...replay,journalStatus:'SEALED_REPLAY_VERIFIED',bindingFingerprint};
  }
  // Publish attempt *before* calling the writer. A crash or HOLD leaves an
  // unresolved attempt; a new invocation cannot call the writer for this key.
  await publish(workspace,attemptName,{bindingFingerprint});
  const first=await execute(undefined);validateResult(first,v,false);
  await publish(workspace,commitName,{bindingFingerprint,auditFingerprint:first.auditFingerprint});
  return {...first,journalStatus:'SEALED_COMMIT_RECORDED',bindingFingerprint};
 }catch{return hold();}
}

// Read an independently retained sealed receipt without invoking the writer,
// creating a new attempt, or treating an unresolved attempt as committed.
// Same private-workspace trust boundary as the existing journal; the caller
// must independently pin the returned audit fingerprint before DB readback.
export async function readSealedSyntheticReceipt({workspace,binding:raw}={}){
 try{
  const v=binding(structuredClone(raw)),bindingFingerprint=hash(['SYNTHETIC_IMPORT_JOURNAL_V1',v]);
  const observations=[],directory=await checkedWorkspace(workspace,v.identity,observations);
  const attempt=await readRecord(workspace,v.correlationId+'.attempt.json',observations),commit=await readRecord(workspace,v.correlationId+'.commit.json',observations);
  need(attempt?.bindingFingerprint===bindingFingerprint&&commit?.bindingFingerprint===bindingFingerprint&&Object.keys(attempt).length===1&&Object.keys(commit).length===2&&typeof commit.auditFingerprint==='string'&&SHA.test(commit.auditFingerprint));
  // Validate the complete pair, not merely each file at its own read time.
  // A recovery workspace must remain quiescent; this detects observed drift
  // without claiming an atomic filesystem snapshot or creating any receipt.
  need(observations.length===3);for(const {file,stat} of observations)need(sameStat(stat,await lstat(file,{bigint:true})));
  need(sameStat(directory,await lstat(workspace,{bigint:true}))&&await realpath(workspace)===workspace);
  return {status:'SYNTHETIC_SEALED_RECEIPT_READ',bindingFingerprint,auditFingerprint:commit.auditFingerprint,auditCount:v.expectedCount,actualImport:false,productionAuthorized:false};
 }catch{return hold();}
}
