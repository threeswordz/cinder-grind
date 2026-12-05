import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {writeFile,rm,open,stat,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {createSyntheticDocumentWorkspace,pinSyntheticDocumentOnboarding as pin,reconcileSyntheticDocumentOnboarding as reconcile} from './data-onboarding-document-tieout.mjs';
const sha=body=>createHash('sha256').update(body).digest('hex');
async function fixture(fn){
 const identity=randomBytes(16).toString('hex'),workspace=await createSyntheticDocumentWorkspace(identity),source=[],mapping=[],target=[];
 try{
  for(const tag of ['A','B']){const body=Buffer.from('synthetic fixture '+tag),companyKey='SYN_'+tag,documentKey='SYN_DOC',uploaderKey='SYN_UPLOADER',companyId=randomUUID(),documentId=randomUUID(),storageKey=randomUUID(),uploaderId=randomUUID(),documentTypeCode='EVIDENCE',fileName='fixture.txt',mimeType='text/plain',bytes=body.length,checksum=sha(body),isActive=tag==='A';source.push({companyKey,documentKey,documentTypeCode,uploaderKey,fileName,mimeType,bytes,checksum,isActive});mapping.push({companyKey,documentKey,companyId,documentId,storageKey,uploaderId,uploaderKey});target.push({documentId,companyId,documentTypeCompanyId:companyId,documentTypeCode,uploaderCompanyId:companyId,uploaderId,storageProvider:'LOCAL',storageKey,fileName,mimeType,bytes,checksum,isActive});await writeFile(join(workspace,storageKey),body,{mode:0o600});}
  const p=pin({identity,source,mapping});assert.equal(p.status,'SYNTHETIC_DOCUMENT_TIEOUT_PINNED');await fn({identity,workspace,source,mapping,target,expectedSourceFingerprint:p.sourceFingerprint,expectedMappingFingerprint:p.mappingFingerprint});
 }finally{await rm(workspace,{recursive:true,force:true});}
}
// Scheduling seam only: every read, stat and mutation uses real files. Intercept
// the actual FileHandle methods to mutate exactly between two custody checks.
async function withReads(f,hook,run){
 const sample=await open(join(f.workspace,'fixture.identity'),'r'),proto=Object.getPrototypeOf(sample);await sample.close();const originals={read:proto.read,readFile:proto.readFile};
 try{for(const method of Object.keys(originals))proto[method]=async function(...args){const result=await originals[method].apply(this,args);await hook({method,args,result,stat:await this.stat({bigint:true})});return result;};return await run();}
 finally{Object.assign(proto,originals);}
}
const success='SYNTHETIC_DOCUMENT_TIEOUT_RECONCILED';
test('R13 stable exact fixture reads are bounded and preserve existing evidence pins',()=>fixture(async f=>{
 const sizes=new Map();for(const name of ['fixture.identity',...f.mapping.map(m=>m.storageKey)]){const s=await stat(join(f.workspace,name),{bigint:true});sizes.set(s.ino,s.size);}
 let bounded=0,unbounded=0;const r=await withReads(f,({method,args,stat:s})=>{if(method==='readFile'){unbounded++;return;}assert.ok(sizes.has(s.ino));assert.ok(args[0].byteLength<=Number(sizes.get(s.ino))+1);bounded++;},()=>reconcile(f));
 assert.equal(r.status,success);assert.equal(r.sourceFingerprint,f.expectedSourceFingerprint);assert.equal(r.mappingFingerprint,f.expectedMappingFingerprint);assert.equal(unbounded,0);assert.ok(bounded>=3);
}));
test('R13 earlier object same-length mutation during later file read cannot pass',()=>fixture(async f=>{
 const a=join(f.workspace,f.mapping[0].storageKey),b=join(f.workspace,f.mapping[1].storageKey),last=(await stat(b,{bigint:true})).ino;let changed=false;
 const r=await withReads(f,async({stat:s})=>{if(s.ino===last&&!changed){changed=true;await writeFile(a,'synthetic fixture Z');}},()=>reconcile(f));assert.equal(changed,true);assert.equal(r.status,'HOLD');assert.equal(r.documentCount,undefined);
}));
test('R13 earlier object replaced by identical bytes during later read cannot pass',()=>fixture(async f=>{
 const a=join(f.workspace,f.mapping[0].storageKey),b=join(f.workspace,f.mapping[1].storageKey),last=(await stat(b,{bigint:true})).ino;let changed=false;
 const r=await withReads(f,async({stat:s})=>{if(s.ino===last&&!changed){changed=true;const replacement=join(f.workspace,'replacement');await writeFile(replacement,'synthetic fixture A',{mode:0o600});await rename(replacement,a);}},()=>reconcile(f));assert.equal(changed,true);assert.equal(r.status,'HOLD');
}));
test('R13 mutable caller metadata cannot substitute a new checksum under an old pin',()=>fixture(async f=>{
 const corrupt=Buffer.from('synthetic fixture Z');await writeFile(join(f.workspace,f.mapping[0].storageKey),corrupt);
 const pending=reconcile(f);f.source[0].checksum=sha(corrupt);f.target[0].checksum=sha(corrupt);assert.equal((await pending).status,'HOLD');
 // The next invocation sees altered caller data, never silently repins.
 assert.equal((await reconcile(f)).status,'HOLD');
}));
test('R13 a growing object is rejected without unbounded readFile',()=>fixture(async f=>{
 const a=join(f.workspace,f.mapping[0].storageKey),first=(await stat(a,{bigint:true})).ino;let changed=false,max=0;
 const r=await withReads(f,async({method,args,stat:s})=>{if(s.ino===first&&!changed){changed=true;if(method==='read')max=args[0].byteLength;await writeFile(a,Buffer.alloc(2*1024*1024));}},()=>reconcile(f));assert.equal(changed,true);assert.equal(r.status,'HOLD');assert.ok(max>0&&max<=f.source[0].bytes+1);
}));
