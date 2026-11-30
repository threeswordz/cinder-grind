import assert from 'node:assert/strict';
import test from 'node:test';
import {ForbiddenException} from '@nestjs/common';
import {DocumentPolicyService} from '../documents/document-policy.service';
import {normalizeXpRootUpload} from './xp-root-evidence';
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
