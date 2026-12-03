// DATA04 synthetic document onboarding tie-out, not recovery or import.
import {createHash} from 'node:crypto';
import {mkdtemp,realpath,lstat,readdir,open,rm,writeFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join,dirname,basename,resolve} from 'node:path';
import {tmpdir} from 'node:os';
const ID=/^[a-f0-9]{32}$/u,UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u,KEY=/^SYN_[A-Z0-9_]{1,46}$/u,SHA=/^[a-f0-9]{64}$/u;
const valid=(r,v)=>typeof v==='string'&&r.test(v),need=v=>{if(!v)throw Error('SYNTHETIC_DOCUMENT_TIEOUT_HOLD');};
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const bytesHash=b=>createHash('sha256').update(b).digest('hex');
const hold=()=>({status:'HOLD',code:'SYNTHETIC_DOCUMENT_TIEOUT_HOLD',actualImport:false,businessAcceptance:false,productionAuthorized:false,gl09GateClosed:false});
const shape=(r,keys)=>r&&Object.getPrototypeOf(r)===Object.prototype&&Object.keys(r).length===keys.length&&keys.every(k=>Object.hasOwn(r,k));
const safe=(v,n)=>typeof v==='string'&&v.length>0&&v.length<=n&&v===v.trim()&&v.isWellFormed()&&v.normalize('NFC')===v&&!/[\u0000-\u001f\u007f]/u.test(v);
const compare=(a,b)=>a<b?-1:a>b?1:0;
const sourceFields=['companyKey','documentKey','documentTypeCode','uploaderKey','fileName','mimeType','bytes','checksum','isActive'];
const mapFields=['companyKey','documentKey','companyId','documentId','storageKey','uploaderId','uploaderKey'];
function sourceRows(source){
 need(Array.isArray(source)&&source.length<=100);let total=0;const seen=new Set();return source.map(r=>{need(shape(r,sourceFields)&&[r.companyKey,r.documentKey,r.uploaderKey].every(v=>valid(KEY,v))&&safe(r.documentTypeCode,80)&&safe(r.fileName,255)&&!/[\\/]/u.test(r.fileName)&&safe(r.mimeType,255)&&Number.isSafeInteger(r.bytes)&&r.bytes>=0&&r.bytes<=1024*1024&&valid(SHA,r.checksum)&&typeof r.isActive==='boolean');total+=r.bytes;need(total<=16*1024*1024);const key=r.companyKey+'\0'+r.documentKey;need(!seen.has(key));seen.add(key);return sourceFields.map(k=>r[k]);}).sort((a,b)=>compare(a[0]+'\0'+a[1],b[0]+'\0'+b[1]));
}
function mapRows(mapping){
 need(Array.isArray(mapping)&&mapping.length<=100);const keys=new Set(),ids=new Set(),objects=new Set(),companies=new Map(),companyIds=new Set(),users=new Map(),userKeys=new Map();return mapping.map(r=>{need(shape(r,mapFields)&&[r.companyKey,r.documentKey,r.uploaderKey].every(v=>valid(KEY,v))&&[r.companyId,r.documentId,r.storageKey,r.uploaderId].every(v=>valid(UUID,v)));const key=r.companyKey+'\0'+r.documentKey;need(!keys.has(key)&&!ids.has(r.documentId)&&!objects.has(r.storageKey));keys.add(key);ids.add(r.documentId);objects.add(r.storageKey);
 if(companies.has(r.companyKey))need(companies.get(r.companyKey)===r.companyId);else{need(!companyIds.has(r.companyId));companies.set(r.companyKey,r.companyId);companyIds.add(r.companyId);}
 const u=r.companyKey+'\0'+r.uploaderKey;need(!users.has(u)||users.get(u)===r.uploaderId);need(!userKeys.has(r.uploaderId)||userKeys.get(r.uploaderId)===u);users.set(u,r.uploaderId);userKeys.set(r.uploaderId,u);return mapFields.map(k=>r[k]);}).sort((a,b)=>compare(a[0]+'\0'+a[1],b[0]+'\0'+b[1]));
}
export function pinSyntheticDocumentOnboarding({identity,source,mapping}={}){
 try{need(valid(ID,identity));const a=sourceRows(source),b=mapRows(mapping);need(a.length===b.length&&a.every((r,i)=>r[0]===b[i][0]&&r[1]===b[i][1]&&r[3]===b[i][6]));return {status:'SYNTHETIC_DOCUMENT_TIEOUT_PINNED',sourceFingerprint:hash(['SYNTHETIC_DOCUMENT_SOURCE_V1',a]),mappingFingerprint:hash(['SYNTHETIC_DOCUMENT_MAPPING_V1',identity,b]),documentCount:a.length,productionAuthorized:false};}catch{return hold();}
}
export async function createSyntheticDocumentWorkspace(identity){
 need(valid(ID,identity));const dir=await mkdtemp(join(await realpath(tmpdir()),'erp-syn-doc-tieout-'+identity+'-'));try{await writeFile(join(dir,'fixture.identity'),identity+'\n',{mode:0o600,flag:'wx'});return dir;}catch(e){await rm(dir,{recursive:true,force:true});throw e;}
}
async function readPrivate(path,maximum){
 const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);try{const a=await fd.stat();need(a.isFile()&&a.uid===process.getuid()&&a.nlink===1&&!(a.mode&0o077)&&a.size<=maximum);const b=await fd.readFile();const c=await fd.stat();need(b.length===a.size&&a.size===c.size&&a.mtimeMs===c.mtimeMs&&a.ctimeMs===c.ctimeMs);return b;}finally{await fd.close();}
}
// Target rows are a caller's synthetic relational projection (not DB attestation).
// Require explicit type/uploader Company provenance and exact mapped identities.
export async function reconcileSyntheticDocumentOnboarding({identity,workspace,source,mapping,target,expectedSourceFingerprint,expectedMappingFingerprint}={}){
 try{
  const p=pinSyntheticDocumentOnboarding({identity,source,mapping});need(p.status==='SYNTHETIC_DOCUMENT_TIEOUT_PINNED'&&p.sourceFingerprint===expectedSourceFingerprint&&p.mappingFingerprint===expectedMappingFingerprint);
  need(typeof workspace==='string'&&resolve(workspace)===workspace&&await realpath(workspace)===workspace&&dirname(workspace)===await realpath(tmpdir())&&basename(workspace).startsWith('erp-syn-doc-tieout-'+identity+'-'));const dir=await lstat(workspace);need(dir.isDirectory()&&dir.uid===process.getuid()&&!(dir.mode&0o077));need((await readPrivate(join(workspace,'fixture.identity'),128)).toString('utf8')===identity+'\n');
  need(Array.isArray(target)&&target.length===p.documentCount);const byId=new Map();for(const r of target){need(shape(r,['documentId','companyId','documentTypeCompanyId','documentTypeCode','uploaderCompanyId','uploaderId','storageProvider','storageKey','fileName','mimeType','bytes','checksum','isActive'])&&valid(UUID,r.documentId)&&!byId.has(r.documentId));byId.set(r.documentId,r);}
  const a=sourceRows(source),b=mapRows(mapping),names=['fixture.identity',...b.map(r=>r[4])].sort(compare);need(JSON.stringify((await readdir(workspace)).sort(compare))===JSON.stringify(names));
  for(let i=0;i<a.length;i++){const [companyKey,documentKey,type,uploaderKey,fileName,mimeType,bytes,checksum,isActive]=a[i];const [,,companyId,documentId,storageKey,uploaderId]=b[i],r=byId.get(documentId);
   need(r&&r.companyId===companyId&&r.documentTypeCompanyId===companyId&&r.uploaderCompanyId===companyId&&r.uploaderId===uploaderId&&r.documentTypeCode===type&&r.storageProvider==='LOCAL'&&r.storageKey===storageKey&&r.fileName===fileName&&r.mimeType===mimeType&&r.bytes===bytes&&r.checksum===checksum&&r.isActive===isActive);
   const contents=await readPrivate(join(workspace,storageKey),bytes);need(contents.length===bytes&&bytesHash(contents)===checksum);
  }
  need(JSON.stringify((await readdir(workspace)).sort(compare))===JSON.stringify(names));return {status:'SYNTHETIC_DOCUMENT_TIEOUT_RECONCILED',documentCount:a.length,sourceFingerprint:p.sourceFingerprint,mappingFingerprint:p.mappingFingerprint,storageBytesVerified:true,targetMetadataAttested:false,actualImport:false,businessAcceptance:false,productionAuthorized:false,gl09GateClosed:false};
 }catch{return hold();}
}
