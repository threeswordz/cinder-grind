import assert from 'node:assert/strict';
import test from 'node:test';
import {ForbiddenException} from '@nestjs/common';
import {DocumentPolicyService} from '../documents/document-policy.service';
import {downloadXpRootEvidence,normalizeXpRootUpload,validateXpRootDownload} from './xp-root-evidence';
const id=(n:string)=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const input={requestKey:id('1'),rootId:id('2'),documentTypeId:id('3'),expectedVersion:1,purpose:'DELIVERY_NOTE',signatureConfirmed:false,reason:'Synthetic evidence'};
const bytes=Buffer.from('%PDF-1.7 synthetic');
const file={originalname:'proof.pdf',mimetype:'application/pdf',size:bytes.length,buffer:bytes};
test('new upload normalizes detached bytes and hashes actual contents',()=>{
 const r=normalizeXpRootUpload(input,file,new DocumentPolicyService());
 assert.notEqual(r.bytes,bytes);assert.equal(r.input.checksum.length,64);assert.equal(r.input.fileSizeBytes,bytes.length);
});
test('reject existing document alias, false signature, wrong content and inconsistent size',()=>{
 const policy=new DocumentPolicyService();
 assert.throws(()=>normalizeXpRootUpload({...input,documentId:id('4')},file,policy),ForbiddenException);
 assert.throws(()=>normalizeXpRootUpload({...input,purpose:'RECEIVER_SIGNATURE'},file,policy),ForbiddenException);
 assert.throws(()=>normalizeXpRootUpload(input,{...file,buffer:Buffer.alloc(bytes.length)},policy),ForbiddenException);
 assert.throws(()=>normalizeXpRootUpload(input,{...file,size:1},policy),ForbiddenException);
});

test('download requires an active root-only document with exact Company and evidence identity',()=>{
 const companyId=id('a'),rootId=id('b'),evidenceId=id('c'),documentId=id('d'),checksum='e'.repeat(64);
 const document={id:documentId,companyId,isActive:true,storageProvider:'LOCAL',storageKey:'synthetic/private',
  fileName:'proof.pdf',mimeType:'application/pdf',fileSizeBytes:12,checksum,links:[{entityType:'XP_DELIVERY_ROOT',entityId:rootId}]};
 const owner={companyId,rootId,documentId,document};
 const row={id:evidenceId,companyId,rootId,documentId,checksum,owner};
 const read=(value:typeof row)=>validateXpRootDownload(value,companyId,rootId,evidenceId);
 assert.equal(read(row).fileName,'proof.pdf');
 assert.throws(()=>read({...row,rootId:id('f')}),ForbiddenException);
 assert.throws(()=>read({...row,owner:{...owner,companyId:id('f')}}),ForbiddenException);
 assert.throws(()=>read({...row,owner:{...owner,document:{...document,isActive:false}}}),ForbiddenException);
 assert.throws(()=>read({...row,owner:{...owner,document:{...document,checksum:'f'.repeat(64)}}}),ForbiddenException);
 assert.throws(()=>read({...row,owner:{...owner,document:{...document,links:[...document.links,{entityType:'PROJECT',entityId:id('f')}]}}}),ForbiddenException);
});

test('revoked request cannot read root evidence or record a download',async()=>{
 const calls:string[]=[];
 const tx={
  $queryRaw:async()=>{calls.push('fence');return [{epoch:1n}];},
  userSession:{findUnique:async()=>{calls.push('session');return null;}},
 };
 const db={$transaction:async(work:(client:typeof tx)=>Promise<unknown>)=>work(tx)};
 const auth={sessionId:id('1'),companyId:id('2'),userId:id('3'),roleCodes:['PROCUREMENT_OFFICER'],
  permissions:['inventory.receiving.view','inventory.receipt.view','inventory.receiving.check','documents.document.view'],csrfTokenHash:'synthetic'};
 const storage={read:async()=>{calls.push('storage');return bytes;}};
 const audit={record:async()=>{calls.push('audit');}};
 await assert.rejects(downloadXpRootEvidence(db as never,auth as never,{} as never,audit as never,
  storage as never,id('4'),id('5')),ForbiddenException);
 assert.deepEqual(calls,['fence','session']);
});
