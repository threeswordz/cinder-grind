// Successor Phase B0: read-only admission of the existing private sealed M7 capture.
// No provisioning, migration, restore, recapture, process changes or disclosure of private receipt.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {lstat,realpath} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join,resolve,relative,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
const candidate='edac2c99ce023c9098f59a485e4a060efaca20f3', appSha='3e35105edac7151aeca800c1175af736a99f6009', frozen='d517b88c9eff001fd829599eb638214896164f0f';
const manifest='e522d3672e4d628749e9edb6c363ba13d0aae123b2949b27a1929be094f9b56b', witness='8bb90c9d80fa96451073a9f45e1bfe730fe3d78c1d2533966f96f20e62f26cb8', final='a384e7927f2c9b321de0ad1fb7e47670352e5914705aa2fd499fdda5a38ca373';
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const need=(ok)=>{if(!ok)throw Error('ADMISSION');};
const git=(p,...args)=>execFileSync('git',args,{cwd:p,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
const contains=(a,b)=>{const x=relative(a,b);return x===''||(!isAbsolute(x)&&x!=='..'&&!x.startsWith('../'));};
async function absent(p){try{await lstat(p);throw Error('EXISTS');}catch(e){need(e.code==='ENOENT');}}
let source,phase='INPUT';
try{
 const [appArg,checkoutArg,phaseAFile]=process.argv.slice(2);
 need(process.platform==='darwin'&&process.getuid()>0&&process.versions.node==='24.21.0'&&process.argv.length===5);
 const app=await realpath(appArg), checkout=await realpath(checkoutArg), home=await realpath(homedir());
 need(app===resolve(appArg)&&checkout===resolve(checkoutArg)&&app!==checkout);
 phase='PINS';
 need(git(app,'rev-parse','HEAD')===appSha&&git(checkout,'rev-parse','HEAD')===candidate&&git(checkout,'rev-parse',frozen)===frozen);
 need(!git(app,'status','--porcelain','--untracked-files=normal')&&!git(checkout,'status','--porcelain','--untracked-files=normal'));
 const load=n=>import(pathToFileURL(join(checkout,'deploy/uat',n)).href);
 const [{readM7PrivateTerminalReceipt},{createM7NativeCaptureContext},{bindM7Capture},{verifyM7PairedManifest},{createM7CaptureObserver}]=await Promise.all(['m7-terminal-source.mjs','m7-source-capture-adapter.mjs','m7-capture-contract.mjs','m7-paired-backup.mjs','m7-target-database.mjs'].map(load));
 const a=await readM7PrivateTerminalReceipt(resolve(phaseAFile));
 need(a.status==='SUCCESSOR_RETAINED_SOURCE_READONLY_PASS'&&a.candidate===candidate&&a.frozen===frozen&&a.applicationSha===appSha&&a.appliedMigrations===184&&a.pendingForwardMigrations===7&&a.sourcePreserved===true&&a.quiescent===true&&a.productionAuthorized===false);
 phase='SEALED_RECEIPTS';
 const prior=join(home,'Construction-ERP-M7-Recovery-0615e1cd86a2-recovery-c427fae0c0ca');
 const {status,finalProofSha256,...proof}=await readM7PrivateTerminalReceipt(join(prior,'ready-private.json'));
 need(status==='M7_NATIVE_RECOVERY_RECEIPT_SEALED'&&finalProofSha256===final&&hash(proof)===final&&proof.manifestSha256===manifest&&proof.witnessSha256===witness&&proof.nativeRecoveryVerified===true&&proof.sourcePreserved===true&&proof.productionAuthorized===false);
 const capture=await readM7PrivateTerminalReceipt(join(prior,'capture-private.json'));
 need(capture.manifestArgs.manifestSha256===manifest&&capture.witnessSha256===witness);
 phase='ARCHIVE_SOURCE_MATCH';
 const binding=await bindM7Capture({...capture,verifyManifest:verifyM7PairedManifest});
 source=await createM7NativeCaptureContext({application:app});
 const observe=createM7CaptureObserver({binding,source});
 const first=await observe();
 need(first.rowsSha===a.sourceRowsSha256&&first.schemaSha===a.sourceSchemaSha256&&first.storageIdentitySha256===a.sourceStorageIdentitySha256);
 phase='TARGET_PLAN';
 // Propose two unused roots, never claim or create them in this phase.
 const seed=hash([candidate,manifest,witness,a.migrationHistorySha256,a.forwardMigrationPinsSha256]);
 const root=join(home,'Construction-ERP-Successor-Recovery-'+seed.slice(0,12));
 const targets=[{purpose:'upgrade',runId:hash([seed,'upgrade']).slice(0,12),port:33076,dbPort:55475},{purpose:'independent-restore',runId:hash([seed,'restore']).slice(0,12),port:33077,dbPort:55476}];
 for(const p of [app,checkout,prior,source.root,capture.manifestArgs.root])need(!contains(root,p)&&!contains(p,root));
 await absent(root);
 const containers=execFileSync('podman',['ps','-a','--format','{{.Names}}'],{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:10000}).split('\n');
 for(const t of targets){need(!containers.includes('erp-m7-'+t.runId));for(const port of [t.port,t.dbPort]){try{execFileSync('/usr/sbin/lsof',['-nP','-iTCP:'+port,'-sTCP:LISTEN','-t'],{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:10000});throw Error('PORT');}catch(e){need(e.status===1&&!e.signal&&!e.stdout&&!e.stderr);}}}
 phase='FINAL_RECHECK';
 assert.deepEqual(await observe(),first);
 await absent(root);
 await source.close();source=null;
 const plan={candidate,appSha,frozen,manifest,witness,seed,targets,rootName:'Construction-ERP-Successor-Recovery-'+seed.slice(0,12)};
 console.log(JSON.stringify({status:'SUCCESSOR_PHASE_B0_ADMISSION_PASS',plan,planSha256:hash(plan),archiveBytesVerified:true,sealedWitnessMatched:true,sourcePreserved:true,targetsAbsentAtObservation:true,portsFreeAtObservation:true,actualUpgradeVerified:false,actualRestoreVerified:false,writeAuthorized:false,productionAuthorized:false}));
}catch(e){if(source)await source.close().catch(()=>{});console.log(JSON.stringify({status:'SUCCESSOR_PHASE_B0_ADMISSION_BLOCKED',phase,writeAuthorized:false,automaticRetryAllowed:false,productionAuthorized:false}));process.exitCode=1;}
