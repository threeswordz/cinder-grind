// INF02: package or stage an already verified recovery artifact.
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, lstat, realpath, link, unlink } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';

const MAGIC=Buffer.from('ERPBAK01');
const HEADER=20,TAG=16;
const SHA=/^[0-9a-f]{64}$/;
const NAMES=new Set(['database.dump','documents.tar.gz','manifest.json','postgresql.custom','m7-paired-manifest.json','RECOVERY-SET.READY']);
const deny=()=>{throw Error('ENCRYPTED_RECOVERY_ARTIFACT_HOLD');};
const need=(condition)=>{if(!condition)deny();};
const same=(a,b)=>['dev','ino','size','mode','uid','nlink','mtimeMs','ctimeMs'].every(k=>a[k]===b[k]);
function aad(binding,key){
  need(Buffer.isBuffer(key)&&key.length===32&&binding&&NAMES.has(binding.artifact)&&
    typeof binding.manifestSha256==='string'&&SHA.test(binding.manifestSha256)&&
    typeof binding.plaintextSha256==='string'&&SHA.test(binding.plaintextSha256));
  return Buffer.from(JSON.stringify(['ERP_RECOVERY_ARTIFACT_V1',binding.artifact,binding.manifestSha256,binding.plaintextSha256]));
}
async function privateParent(file){
  need(typeof file==='string'&&resolve(file)===file&&file!=='/');
  const parent=dirname(file),s=await lstat(parent);
  need(s.isDirectory()&&s.uid===process.getuid()&&!(s.mode&0o077)&&await realpath(parent)===parent);
  return parent;
}
async function regular(file){
  await privateParent(file);
  const s=await lstat(file);
  need(s.isFile()&&s.nlink===1&&s.uid===process.getuid()&&!(s.mode&0o077));
  return s;
}
async function reader(file){
  const before=await regular(file);
  const f=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{need(same(before,await f.stat()));return {f,before};}catch(e){await f.close();throw e;}
}
async function stable(file,f,before){need(same(before,await f.stat())&&same(before,await regular(file)));}
async function writeAll(f,b){
  for(let offset=0;offset<b.length;){const {bytesWritten}=await f.write(b,offset,b.length-offset,null);need(bytesWritten>0);offset+=bytesWritten;}
}
async function readAt(f,length,position){
  const b=Buffer.alloc(length);
  for(let offset=0;offset<length;){const {bytesRead}=await f.read(b,offset,length-offset,position+offset);need(bytesRead>0);offset+=bytesRead;}
  return b;
}
async function authenticateArtifact({file,binding,key}, output){
  let f;
  try{
    const associated=aad(binding,key),r=await reader(file);f=r.f;
    const {before}=r;need(before.size>HEADER+TAG);
    const header=await readAt(f,HEADER,0);need(header.subarray(0,8).equals(MAGIC));
    const tag=await readAt(f,TAG,before.size-TAG);
    const decipher=createDecipheriv('aes-256-gcm',key,header.subarray(8),{authTagLength:TAG});
    decipher.setAAD(associated);decipher.setAuthTag(tag);
    const hash=createHash('sha256');let bytes=0;
    for await(const chunk of f.createReadStream({start:HEADER,end:before.size-TAG-1,autoClose:false})){
      const plaintext=decipher.update(chunk);
      try{
        hash.update(plaintext);
        bytes+=plaintext.length;
        if(output)await writeAll(output,plaintext);
      }finally{plaintext.fill(0);}
    }
    const final=decipher.final();
    try{
      hash.update(final);
      bytes+=final.length;
      if(output)await writeAll(output,final);
    }finally{final.fill(0);}
    need(hash.digest('hex')===binding.plaintextSha256&&bytes===before.size-HEADER-TAG);
    await stable(file,f,before);
    return {status:'ENCRYPTED_ARTIFACT_AUTHENTICATED',plaintextBytes:bytes,encryptedBytes:before.size,plaintextWritten:Boolean(output),productionAuthorized:false};
  }catch{deny();}finally{await f?.close();}
}

/** Authenticate exact existing ciphertext without writing plaintext. */
export async function verifyEncryptedRecoveryArtifact(input){
  return authenticateArtifact(input);
}

/** Publish to an exclusive private destination only after authenticating the tag and hash. */
export async function stageDecryptedRecoveryArtifact({target,...input}){
  let temporary,output;
  try{
    const parent=await privateParent(target);
    const candidate=join(parent,'.erp-decrypted-'+randomUUID());
    output=await open(candidate,'wx',0o600);
    temporary=candidate;
    const receipt=await authenticateArtifact(input,output);
    await output.sync();
    await output.close();
    output=undefined;
    await link(temporary,target);
    return receipt;
  }catch{deny();}finally{
    try{await output?.close();}finally{if(temporary)await unlink(temporary);}
  }
}
/** Stream the source into an exclusive private temporary file, independently
 * authenticate it, then publish by a no-overwrite hard link. The temporary
 * ciphertext is always removed; source/target plaintext is never changed. */
export async function encryptRecoveryArtifact({source,target,binding,key}){
  let input,output,temp;
  try{
    const associated=aad(binding,key);need(source!==target);
    const parent=await privateParent(target),r=await reader(source);input=r.f;
    need(r.before.size>0);
    const candidate=join(parent,'.erp-encrypted-'+randomUUID());
    output=await open(candidate,'wx',0o600);
    temp=candidate; // cleanup owns only a file successfully opened exclusively.
    const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce,{authTagLength:TAG});
    cipher.setAAD(associated);
    await writeAll(output,Buffer.concat([MAGIC,nonce]));
    const hash=createHash('sha256');let bytes=0;
    for await(const chunk of input.createReadStream({start:0,autoClose:false})){
      try{hash.update(chunk);bytes+=chunk.length;await writeAll(output,cipher.update(chunk));}finally{chunk.fill(0);}
    }
    await writeAll(output,cipher.final());await writeAll(output,cipher.getAuthTag());
    need(bytes===r.before.size&&hash.digest('hex')===binding.plaintextSha256);
    await stable(source,input,r.before);await output.sync();await output.close();output=undefined;
    const receipt=await verifyEncryptedRecoveryArtifact({file:temp,binding,key});
    await link(temp,target); // EEXIST is a hold; never rename over an existing backup.
    return {...receipt,status:'ENCRYPTED_ARTIFACT_CREATED_AND_AUTHENTICATED',sourceChanged:false,offsiteCopyVerified:false};
  }catch{deny();}finally{
    try{await output?.close();}finally{try{await input?.close();}finally{if(temp)await unlink(temp).catch(e=>{if(e.code!=='ENOENT')throw Error('ENCRYPTED_RECOVERY_CLEANUP_HOLD');});}}
  }
}
