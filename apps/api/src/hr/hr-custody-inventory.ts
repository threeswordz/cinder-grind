import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
const keyPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const maxObjects=10000, maxBytes=64*1024*1024;
const hold=()=>new Error('HR_CUSTODY_INVENTORY_HOLD');
/** Synthetic/read-only inventory only. The caller owns the isolated storage
 * root. Never grant access or use results to remove or relocate objects. */
export async function scanHrCustodyInventory(root: string) {
  if (!path.isAbsolute(root)) throw hold();
  const canonical=await realpath(root);
  const rootStat=await lstat(root,{bigint:true});
  if(!rootStat.isDirectory()||rootStat.isSymbolicLink()||canonical!==path.resolve(root))throw hold();
  const entries=(await readdir(root)).filter(key=>keyPattern.test(key)).sort();
  if(entries.length>maxObjects)throw hold();
  const same=(a:BigIntStats,b:BigIntStats)=>
    a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
  const rows:{key:string;checksum:string;size:number}[]=[];
  for(const key of entries){
    const file=path.join(root,key), before=await lstat(file,{bigint:true});
    if(!before.isFile()||before.nlink!==1n||before.size>BigInt(maxBytes))throw hold();
    const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const chunk=Buffer.alloc(65536), digest=createHash('sha256');
    try{
      const initial=await handle.stat({bigint:true});
      if(!initial.isFile()||!same(before,initial)||initial.nlink!==1n)throw hold();
      let size=0;
      for(;;){
        const {bytesRead}=await handle.read(chunk,0,chunk.length,null);
        if(!bytesRead)break;
        size+=bytesRead;if(size>maxBytes||BigInt(size)>initial.size)throw hold();
        digest.update(chunk.subarray(0,bytesRead));
      }
      const final=await handle.stat({bigint:true}), current=await lstat(file,{bigint:true});
      if(BigInt(size)!==initial.size||!same(initial,final)||!same(initial,current)||current.nlink!==1n)throw hold();
      rows.push({key,checksum:digest.digest('hex'),size});
    }finally{chunk.fill(0);await handle.close();}
  }
  const finalRoot=await lstat(root,{bigint:true});
  if(!same(rootStat,finalRoot)||JSON.stringify((await readdir(root)).filter(key=>keyPattern.test(key)).sort())!==JSON.stringify(entries))throw hold();
  return rows;
}
