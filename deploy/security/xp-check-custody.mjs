import {constants} from 'node:fs';
import {lstat,open,realpath} from 'node:fs/promises';
import {isAbsolute,resolve} from 'node:path';

const hold=()=>{throw Error('XP_CHECK_CUSTODY_HOLD');};
const identity=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.mode===b.mode&&a.uid===b.uid&&a.gid===b.gid;
const unchanged=(a,b)=>identity(a,b)&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;

// Linux worker only: pin the final directory and open its child via that descriptor.
// Host ancestor custody and effective ACL verification remain independent gates.
export async function withPinnedCredentialDirectory(directory,acceptDirectory,consume){
 let dir;
 try{
  if(typeof directory!=='string'||!isAbsolute(directory)||resolve(directory)!==directory||process.platform!=='linux'||!constants.O_DIRECTORY||!constants.O_NOFOLLOW||!constants.O_NONBLOCK)hold();
  if(await realpath(directory)!==directory)hold();
  const named=await lstat(directory,{bigint:true});
  if(!named.isDirectory()||!acceptDirectory(named))hold();
  dir=await open(directory,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
  const before=await dir.stat({bigint:true});
  if(!before.isDirectory()||!identity(named,before)||!acceptDirectory(before))hold();
  const result=await consume(async (leaf,max,acceptFile)=>{
   if(typeof leaf!=='string'||!(/^[A-Za-z0-9_-]+(?:\.key)?$/).test(leaf)||!Number.isSafeInteger(max)||max<1||max>8192)hold();
   const fd=await open('/proc/self/fd/'+dir.fd+'/'+leaf,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
   const bytes=Buffer.alloc(max+1);
   try{
    const first=await fd.stat({bigint:true});
    if(!first.isFile()||first.nlink!==1n||first.size<1n||first.size>BigInt(max)||!acceptFile(first))hold();
    let offset=0;
    while(offset<bytes.length){const {bytesRead}=await fd.read(bytes,offset,bytes.length-offset,offset);if(!bytesRead)break;offset+=bytesRead;}
    const last=await fd.stat({bigint:true});
    if(BigInt(offset)!==first.size||!unchanged(first,last)||!acceptFile(last))hold();
    return Buffer.from(bytes.subarray(0,offset));
   }finally{bytes.fill(0);await fd.close();}
  });
  try{
   const after=await dir.stat({bigint:true}),namedAfter=await lstat(directory,{bigint:true});
   if(!unchanged(before,after)||!identity(after,namedAfter)||!acceptDirectory(after))hold();
   return result;
  }catch(error){if(Buffer.isBuffer(result))result.fill(0);throw error;}
 }catch{hold();}
 finally{await dir?.close();}
}
