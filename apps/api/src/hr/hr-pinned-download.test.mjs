import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID,randomBytes,createHash,createCipheriv,createDecipheriv} from 'node:crypto';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {withHrPinnedDownload as download} from './hr-download-custody.ts';
import {bindHrResponseCustody as bind} from './hr-response-custody.ts';
const zero=b=>assert.ok(b.every(v=>v===0));
async function fixture(fn){
 const dir=await mkdtemp(join(tmpdir(),'hr-r8-synthetic-'));
 const plain=Buffer.from('synthetic protected document'),key=randomBytes(32),nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce);
 const ciphertext=Buffer.concat([cipher.update(plain),cipher.final(),cipher.getAuthTag()]);
 const companyId=randomUUID(),documentId=randomUUID(),storageKey=randomUUID();
 const row={id:randomUUID(),companyId,employeeId:randomUUID(),documentId,version:1,encryptedMetadata:'synthetic authenticated metadata',document:{id:documentId,companyId,documentTypeId:randomUUID(),storageProvider:'LOCAL',storageKey,checksum:createHash('sha256').update(ciphertext).digest('hex'),fileSizeBytes:ciphertext.length,isActive:true,fileName:'hr-private.enc',mimeType:'application/octet-stream'}};
 const reads=[],opens=[];let audits=0;
 await writeFile(join(dir,storageKey),ciphertext);
 const read=async id=>{assert.equal(id,storageKey);const bytes=await readFile(join(dir,id));reads.push(bytes);return bytes;};
 const decode=encrypted=>{const decipher=createDecipheriv('aes-256-gcm',key,nonce);decipher.setAuthTag(encrypted.subarray(-16));const bytes=Buffer.concat([decipher.update(encrypted.subarray(0,-16)),decipher.final()]);opens.push(bytes);return {bytes};};
 const run=(current=row)=>download(row,read,async open=>{const result=open(current,decode);audits++;return result;});
 try{await fn({row,plain,read,decode,reads,opens,run,dir,ciphertext,get audits(){return audits;}});}finally{key.fill(0);await rm(dir,{recursive:true,force:true});}
}
test('actual encrypted file to authorized transaction seam to real HTTP response: exact delivered bytes and both owned buffers wiped',async()=>fixture(async f=>{
 let finished=false;
 const server=createServer(async(req,res)=>{try{const result=await f.run();zero(f.reads[0]);bind(result.bytes,res);res.once('finish',()=>{zero(result.bytes);finished=true;});res.writeHead(200,{'Content-Length':result.bytes.length});res.end(result.bytes);}catch(e){res.destroy(e);}});
 await new Promise((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r);});
 try{const res=await fetch('http://127.0.0.1:'+server.address().port);assert.deepEqual(Buffer.from(await res.arrayBuffer()),f.plain);assert.equal(finished,true);assert.equal(f.audits,1);zero(f.opens[0]);}
 finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
}));
test('changed attachment or canonical document pin between authorized reads never decrypts or audits',async()=>fixture(async f=>{
 const variants=[null,{...f.row,version:2},{...f.row,encryptedMetadata:'changed'},{...f.row,employeeId:randomUUID()},{...f.row,document:{...f.row.document,documentTypeId:randomUUID()}},{...f.row,document:{...f.row.document,fileSizeBytes:f.row.document.fileSizeBytes+1}},{...f.row,document:{...f.row.document,isActive:false}},{...f.row,document:{...f.row.document,checksum:'0'.repeat(64)}}];
 for(const row of variants)await assert.rejects(f.run(row),/HR_DOWNLOAD_PIN_MISMATCH/);
 assert.equal(f.opens.length,0);assert.equal(f.audits,0);f.reads.forEach(zero);
}));
test('actual altered storage bytes and wrong size fail before decrypt or audit',async()=>fixture(async f=>{
 const altered=Buffer.from(f.ciphertext);altered[0]^=1;await writeFile(join(f.dir,f.row.document.storageKey),altered);await assert.rejects(f.run(),/HR_DOWNLOAD_PIN_MISMATCH/);
 await writeFile(join(f.dir,f.row.document.storageKey),altered.subarray(1));await assert.rejects(f.run(),/HR_DOWNLOAD_PIN_MISMATCH/);assert.equal(f.opens.length,0);assert.equal(f.audits,0);f.reads.forEach(zero);
}));
test('invalid initial ownership or generic file metadata prevents any storage read',async()=>fixture(async f=>{
 for(const row of [{...f.row,document:{...f.row.document,companyId:randomUUID()}},{...f.row,document:{...f.row.document,fileName:'generic.pdf'}},{...f.row,document:{...f.row.document,storageProvider:'OTHER'}},{...f.row,document:{...f.row.document,checksum:null}}])await assert.rejects(download(row,f.read,()=>{throw Error('unexpected transaction');}),/HR_DOWNLOAD_PIN_MISMATCH/);
 assert.equal(f.reads.length,0);
}));
test('revoked second authorization never decrypts; failed audit after decode wipes all owned buffers',async()=>fixture(async f=>{
 await assert.rejects(download(f.row,f.read,async()=>{throw Error('synthetic revoked');}),/synthetic revoked/);assert.equal(f.opens.length,0);
 await assert.rejects(download(f.row,f.read,async open=>{open(f.row,f.decode);throw Error('synthetic audit failed');}),/synthetic audit failed/);assert.equal(f.opens.length,1);f.opens.forEach(zero);f.reads.forEach(zero);
}));
