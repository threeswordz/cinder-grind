// INF02: disposable synthetic encrypted-pair and Documents restore rehearsal.
// No PostgreSQL connection, real recovery source, runtime grants or deployment.
import {createHash} from 'node:crypto';
import {lstat,realpath,readFile,mkdtemp,mkdir,readdir,rm} from 'node:fs/promises';
import {join,dirname,basename,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {stageDecryptedPairedRecoverySet} from './encrypted-paired-recovery-set.mjs';
import {syntheticTarByteLimit,verifySyntheticRestoreTarInventory} from './synthetic-restore-tar-inventory.mjs';
const here=fileURLToPath(new URL('.',import.meta.url));
const SHA=/^[a-f0-9]{64}$/u,ID=/^[a-f0-9]{32}$/u;
const NAME=/^(?:\.construction-erp-storage-ready|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/u;
const hold=()=>({status:'HOLD',code:'SYNTHETIC_ENCRYPTED_RESTORE_HOLD',databaseRestoreVerified:false,runtimeRestoreVerified:false,productionAuthorized:false});
const need=v=>{if(!v)throw Error('SYNTHETIC_RESTORE_HOLD');};
const sha=b=>createHash('sha256').update(b).digest('hex');
export async function rehearseSyntheticEncryptedRestore({workspace,identity,key,receiptSha256,manifestSha256,expectedRelease,expectedDocuments}){
 let scratch,localKey,result=hold();
 try{
  need(typeof identity==='string'&&ID.test(identity)&&typeof workspace==='string'&&resolve(workspace)===workspace&&await realpath(workspace)===workspace&&dirname(workspace)===await realpath(tmpdir())&&basename(workspace).startsWith('erp-synthetic-recovery-'+identity+'-'));
  const w=await lstat(workspace);need(w.isDirectory()&&w.uid===process.getuid()&&!(w.mode&0o077));
  const marker=join(workspace,'fixture.identity'),m=await lstat(marker);need(m.isFile()&&m.nlink===1&&m.uid===process.getuid()&&!(m.mode&0o077)&&m.size===33&&await readFile(marker,'utf8')===identity+'\n');
  need(Buffer.isBuffer(key)&&key.length===32&&typeof receiptSha256==='string'&&SHA.test(receiptSha256)&&typeof manifestSha256==='string'&&SHA.test(manifestSha256)&&typeof expectedRelease==='string'&&/^[a-f0-9]{40}$/u.test(expectedRelease));
  const expected=structuredClone(expectedDocuments);need(Array.isArray(expected)&&expected.length>0&&expected.length<=100);
  const names=new Set();for(const d of expected){need(d&&typeof d.name==='string'&&NAME.test(d.name)&&!names.has(d.name)&&Number.isSafeInteger(d.bytes)&&d.bytes>=0&&d.bytes<=1024*1024&&typeof d.sha256==='string'&&SHA.test(d.sha256));names.add(d.name);}
  const archiveLimit=syntheticTarByteLimit(expected);need(archiveLimit!==null);
  const encryptedArchive=await lstat(join(workspace,'encrypted','documents.enc'));need(encryptedArchive.isFile()&&encryptedArchive.size<=archiveLimit+36);
  localKey=Buffer.from(key);scratch=await mkdtemp(join(workspace,'.restore-rehearsal-'));
  const staged=join(scratch,'staged');
  const proof=await stageDecryptedPairedRecoverySet({root:join(workspace,'encrypted'),target:staged,key:localKey,receiptSha256,manifestSha256,expectedRelease});
  need(proof.status==='DECRYPTED_PAIRED_SET_STAGED'&&proof.artifactCount===4&&proof.manifestSha256===manifestSha256);
  const manifestBytes=await readFile(join(staged,'manifest.json'));need(sha(manifestBytes)===manifestSha256);
  const manifest=JSON.parse(manifestBytes.toString('utf8')),deployment='SYN_'+identity;
  need(manifest.storageDeploymentId===deployment&&manifest.documentFileCount===expected.length);
  const env={PATH:process.env.PATH,LC_ALL:'C',TAR_OPTIONS:'',EXPECTED_RECOVERY_RELEASE_COMMIT:expectedRelease,EXPECTED_STORAGE_DEPLOYMENT_ID:deployment};
  const archive=join(staged,'documents.tar.gz'),archiveStat=await lstat(archive);need(archiveStat.isFile()&&archiveStat.size<=archiveLimit);
  const inventory=verifySyntheticRestoreTarInventory(await readFile(archive),expected);need(inventory.status==='SYNTHETIC_TAR_INVENTORY_VERIFIED'&&inventory.documentObjectsVerified===expected.length);
  const verified=spawnSync('bash',[join(here,'verify-recovery-set.sh'),staged],{env,encoding:'utf8',timeout:15000,maxBuffer:1024*1024});need(verified.status===0);
  const output=join(scratch,'documents');await mkdir(output,{mode:0o700});
  const extracted=spawnSync('tar',['--extract','--gzip','--no-same-owner','--no-same-permissions','--directory='+output,'--file='+join(staged,'documents.tar.gz')],{env,encoding:'utf8',timeout:15000,maxBuffer:1024*1024});need(extracted.status===0);
  const actual=await readdir(output);need(actual.length===names.size&&actual.every(n=>names.has(n)));
  for(const d of expected){const file=join(output,d.name),stat=await lstat(file);need(stat.isFile()&&stat.nlink===1&&stat.size===d.bytes&&sha(await readFile(file))===d.sha256);}
  result={status:'SYNTHETIC_ENCRYPTED_DOCUMENT_RESTORE_VERIFIED',authenticatedArtifacts:4,documentObjectsVerified:actual.length,manifestSha256,receiptSha256,databaseRestoreVerified:false,runtimeRestoreVerified:false,offsiteLocationVerified:false,productionAuthorized:false};
 }catch{result=hold();}finally{
  localKey?.fill(0);
  if(scratch)try{await rm(scratch,{recursive:true,force:true});}catch{result=hold();}
 }
 return result;
}
