// SEC04 metadata-only ancestor custody; no secret contents or permissions modified.
import { lstat } from 'node:fs/promises';
import { dirname, isAbsolute, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectSecretFile } from './sec04-secret-file-preflight.mjs';

export async function inspectSecretPath(path, uid=process.getuid?.()) {
  const gaps=[];
  if(typeof path!=='string'||!isAbsolute(path)||normalize(path)!==path||path.includes('\0')||path===dirname(path))gaps.push('CANONICAL_ABSOLUTE_FILE_REQUIRED');
  if(!Number.isSafeInteger(uid)||uid<0)gaps.push('OWNER_UID_REQUIRED');
  let ancestors=0;
  if(!gaps.length){
    const chain=[];
    for(let dir=dirname(path);;dir=dirname(dir)){chain.unshift(dir);if(dir===dirname(dir))break;}
    // Check from root down; never traverse a known untrusted parent.
    for(const dir of chain){
      let stat;try{stat=await lstat(dir);}catch{gaps.push('ANCESTOR_METADATA_UNAVAILABLE');break;}
      ancestors++;
      if(!stat.isDirectory()||stat.isSymbolicLink()){gaps.push('ANCESTOR_NOT_REGULAR_DIRECTORY');break;}
      if(stat.uid!==0&&stat.uid!==uid)gaps.push('ANCESTOR_OWNER_UNTRUSTED');
      if(stat.mode&0o022)gaps.push('ANCESTOR_GROUP_OR_OTHER_WRITABLE');
      if(gaps.length)break;
    }
    if(!gaps.length){const file=await inspectSecretFile(path,uid);gaps.push(...file.gaps);}
  }
  return {status:gaps.length?'PATH_METADATA_HOLD':'PATH_METADATA_CHECK_PASSED',gaps,ancestorsChecked:ancestors,contentsRead:false,effectiveAclVerified:false,descriptorPinned:false,actualCredentialValidityVerified:false,productionAuthorized:false};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const args=process.argv.slice(2);const result=args.length===2&&args[0]==='--file'?await inspectSecretPath(args[1]):{status:'PATH_METADATA_HOLD',gaps:['USAGE_REQUIRES_FILE_ARGUMENT'],productionAuthorized:false};
 process.stdout.write(JSON.stringify(result)+'\n');if(result.status!=='PATH_METADATA_CHECK_PASSED')process.exitCode=1;
}
