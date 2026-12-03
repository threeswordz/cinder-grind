import {withPinnedCredentialDirectory} from './xp-check-custody.mjs';
const hold=()=>{throw Error('XP_CHECK_CREDENTIAL_HOLD');};
const MAX=8192;

// Read only the systemd-provided database-url credential, never an arbitrary
// caller path. The host identity/activation gate remains separate.
export async function readXpCheckDatabaseCredential(directory,signerUid){
 if(!Number.isSafeInteger(signerUid)||signerUid<=0)hold();
 const owner=stat=>[0n,BigInt(signerUid)].includes(stat.uid);
 let bytes;
 try{
  bytes=await withPinnedCredentialDirectory(directory,
   stat=>owner(stat)&&(stat.mode&0o077n)===0n,
   read=>read('database-url',MAX,stat=>owner(stat)&&[0o400n,0o600n].includes(stat.mode&0o7777n)));
  const value=new TextDecoder('utf-8',{fatal:true}).decode(bytes).trim();
  if(!value||/[\u0000-\u001f\u007f]/.test(value))hold();
  return value;
 }catch{hold();}
 finally{bytes?.fill(0);}
}
