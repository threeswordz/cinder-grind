// INF02: publish a pinned encrypted set to an unused private mounted destination.
import {constants,realpathSync} from 'node:fs';
import {lstat,open,mkdir,realpath,rm} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {encryptedCopyEvidence} from './encrypted-copy-evidence.mjs';
const files=['database.enc','documents.enc','manifest.enc','ready.enc','receipt.json'];
const need=x=>{if(!x)throw Error('ENCRYPTED_COPY_PUBLISH_HOLD');};
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/u.test(x);
const distinct=(a,b)=>a!==b&&!a.startsWith(b+'/')&&!b.startsWith(a+'/');
async function syncDir(path){const fd=await open(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{await fd.sync();}finally{await fd.close();}}
async function copy(source,target){
 const fd=await open(source,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 let out;const b=Buffer.alloc(65536);
 try{
  const s=await fd.stat();need(s.isFile()&&s.nlink===1&&s.uid===process.getuid()&&!(s.mode&0o077)&&Number.isSafeInteger(s.size)&&s.size>0);
  out=await open(target,'wx',0o600);
  let pos=0;
  while(pos<s.size){
   const {bytesRead}=await fd.read(b,0,Math.min(b.length,s.size-pos),pos);need(bytesRead>0);
   for(let i=0;i<bytesRead;){const {bytesWritten}=await out.write(b,i,bytesRead-i,pos+i);need(bytesWritten>0);i+=bytesWritten;}
   pos+=bytesRead;
  }
  need((await fd.read(b,0,1,pos)).bytesRead===0);await out.sync();
 }finally{b.fill(0);try{await out?.close();}finally{await fd.close();}}
}
export async function publishEncryptedCopy({source,target,receiptSha256,expectedFingerprint}){
 let owned=false,complete=false;
 try{
  need(sha(receiptSha256)&&sha(expectedFingerprint)&&typeof target==='string'&&target!=='/'&&resolve(target)===target&&typeof source==='string'&&distinct(source,target));
  const parent=dirname(target),s=await lstat(parent);
  need(await realpath(parent)===parent&&s.isDirectory()&&s.uid===process.getuid()&&!(s.mode&0o077));
  const pins={receiptSha256,expectedFingerprint};
  await encryptedCopyEvidence({root:source,...pins});
  await mkdir(target,{mode:0o700});owned=true;
  // The pinned receipt is copied last. No existing destination is ever reused.
  for(const file of files)await copy(join(source,file),join(target,file));
  await encryptedCopyEvidence({root:source,...pins});
  const checked=await encryptedCopyEvidence({root:target,...pins});
  await syncDir(target);await syncDir(parent);complete=true;
  return {...checked,status:'ENCRYPTED_COPY_PUBLISHED_AND_MATCHED',copyPublished:true};
 }catch{throw Error('ENCRYPTED_COPY_PUBLISH_HOLD');}
 finally{if(owned&&!complete)await rm(target,{recursive:true});}
}
if(process.argv[1]&&pathToFileURL(realpathSync(process.argv[1])).href===import.meta.url){
 try{
  need(process.argv.length===6);
  const [source,target,receiptSha256,expectedFingerprint]=process.argv.slice(2);
  console.log(JSON.stringify(await publishEncryptedCopy({source,target,receiptSha256,expectedFingerprint})));
 }catch{console.log(JSON.stringify({status:'HOLD',code:'ENCRYPTED_COPY_PUBLISH_HOLD',productionAuthorized:false}));process.exitCode=1;}
}
