import {constants} from 'node:fs';
import {lstat,open,realpath} from 'node:fs/promises';
import {isAbsolute,resolve} from 'node:path';
const storageKey=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sentinelName='.construction-erp-storage-ready';
const hold=()=>{throw Error('XP_CHECK_WORKER_HOLD');};
const sameInode=(a,b)=>a.dev===b.dev&&a.ino===b.ino;
const stable=(a,b)=>sameInode(a,b)&&a.mode===b.mode&&a.uid===b.uid&&a.gid===b.gid&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;

export async function checkEvidenceStorage(root,deploymentId,maxBytes){
 if(process.platform!=='linux'||!constants.O_DIRECTORY||!constants.O_NOFOLLOW||!constants.O_NONBLOCK||typeof root!=='string'||!isAbsolute(root)||resolve(root)!==root||!/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(deploymentId??'')||!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>2_000_000_000)hold();
 let admitted;
 async function withRoot(work){
  let dir;
  try{
   if(await realpath(root)!==root)hold();
   const named=await lstat(root,{bigint:true});
   if(!named.isDirectory()||(admitted&&!sameInode(named,admitted)))hold();
   dir=await open(root,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
   const pinned=await dir.stat({bigint:true});
   if(!pinned.isDirectory()||!sameInode(named,pinned))hold();
   const read=async(leaf,cap)=>{
    const fd=await open('/proc/self/fd/'+dir.fd+'/'+leaf,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    let bytes,ok=false;
    try{
     const first=await fd.stat({bigint:true});
     if(!first.isFile()||first.nlink!==1n||first.size<1n||first.size>BigInt(cap))hold();
     bytes=Buffer.alloc(Number(first.size)+1);let offset=0;
     while(offset<bytes.length){const {bytesRead}=await fd.read(bytes,offset,bytes.length-offset,offset);if(!bytesRead)break;offset+=bytesRead;}
     const after=await fd.stat({bigint:true}),entry=await lstat('/proc/self/fd/'+dir.fd+'/'+leaf,{bigint:true});
     if(BigInt(offset)!==first.size||!stable(first,after)||!stable(after,entry))hold();
     ok=true;return bytes.subarray(0,offset);
    }finally{if(!ok)bytes?.fill(0);await fd.close();}
   };
   const verifySentinel=async()=>{
    const bytes=await read(sentinelName,256);
    try{if(new TextDecoder('utf-8',{fatal:true}).decode(bytes).trim()!=='construction-erp-production-storage-v1:'+deploymentId)hold();}
    finally{bytes.fill(0);}
   };
   await verifySentinel();
   const result=await work(read,pinned);
   try{await verifySentinel();if(!sameInode(pinned,await lstat(root,{bigint:true})))hold();return result;}
   catch(error){if(Buffer.isBuffer(result))result.fill(0);throw error;}
  }catch{hold();}finally{await dir?.close();}
 }
 admitted=await withRoot(async(_read,pinned)=>pinned);
 return {async read(key){if(typeof key!=='string'||!storageKey.test(key))hold();return withRoot(read=>read(key,maxBytes));}};
}
