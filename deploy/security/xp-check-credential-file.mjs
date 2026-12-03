import {constants} from 'node:fs';
import {lstat,open,realpath} from 'node:fs/promises';
import {isAbsolute,join,resolve} from 'node:path';
const hold=()=>{throw Error('XP_CHECK_CREDENTIAL_HOLD');};
const MAX=8192;

// Read only the systemd-provided database-url credential, never an arbitrary
// caller path. The host identity/activation gate remains separate.
export async function readXpCheckDatabaseCredential(directory,signerUid){
 if(typeof directory!=='string'||!isAbsolute(directory)||resolve(directory)!==directory||
    !Number.isSafeInteger(signerUid)||signerUid<=0||!constants.O_NOFOLLOW||!constants.O_NONBLOCK)hold();
 if(await realpath(directory)!==directory)hold();
 const dir=await lstat(directory);
 if(!dir.isDirectory()||![0,signerUid].includes(dir.uid)||(dir.mode&0o077)!==0)hold();
 const fd=await open(join(directory,'database-url'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 const bytes=Buffer.alloc(MAX+1);
 try{
  const before=await fd.stat();
  if(!before.isFile()||before.nlink!==1||![0,signerUid].includes(before.uid)||
     ![0o400,0o600].includes(before.mode&0o7777)||before.size<1||before.size>MAX)hold();
  let offset=0;
  while(offset<bytes.length){const {bytesRead}=await fd.read(bytes,offset,bytes.length-offset,offset);if(!bytesRead)break;offset+=bytesRead;}
  const after=await fd.stat();
  if(offset!==before.size||after.size!==before.size||after.ino!==before.ino||after.dev!==before.dev||
     after.uid!==before.uid||after.mode!==before.mode||after.nlink!==1||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs)hold();
  const value=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,offset)).trim();
  if(!value||/[\u0000-\u001f\u007f]/.test(value))hold();
  return value;
 }finally{bytes.fill(0);await fd.close();}
}
