// B1 isolated retained upgrade. Execute only after independent review and exact plan confirmation.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {lstat,mkdir,realpath,writeFile,readFile,readdir} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join,resolve,relative,isAbsolute,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
export const candidate='edac2c99ce023c9098f59a485e4a060efaca20f3', appSha='3e35105edac7151aeca800c1175af736a99f6009', frozen='d517b88c9eff001fd829599eb638214896164f0f';
const manifest='e522d3672e4d628749e9edb6c363ba13d0aae123b2949b27a1929be094f9b56b',witness='8bb90c9d80fa96451073a9f45e1bfe730fe3d78c1d2533966f96f20e62f26cb8',final='a384e7927f2c9b321de0ad1fb7e47670352e5914705aa2fd499fdda5a38ca373';
const seed='c0ca1042d062d3cd520854171993d818c6ffcac448a96e3e0caf064e93fcc37a';
export const plan=Object.freeze({candidate,appSha,frozen,manifest,witness,seed,targets:[{purpose:'upgrade',runId:'dbc6600fe0e3',port:33076,dbPort:55475},{purpose:'independent-restore',runId:'89ed1b5547d9',port:33077,dbPort:55476}],rootName:'Construction-ERP-Successor-Recovery-c0ca1042d062'});
export const planSha='645a67a83c434c66b42af90cc03df4adcf63fb20bed3ae2630d77221a14f551f';
const exec=promisify(execFile);
const sha=b=>createHash('sha256').update(b).digest('hex'),hash=v=>sha(JSON.stringify(v));
const need=(ok,code)=>{if(!ok)throw Error(code);};
const same=(a,b)=>assert.deepEqual(a,b);
const git=(p,...args)=>execFileSync('git',args,{cwd:p,stdio:['ignore','pipe','pipe'],maxBuffer:32*1024*1024});
const text=(p,...args)=>git(p,...args).toString().trim();
const contains=(a,b)=>{const x=relative(a,b);return x===''||(!isAbsolute(x)&&x!=='..'&&!x.startsWith('../'));};
const identity=t=>[t.cluster,t.oid,t.database,t.role];
const kinds=['documents','uploads','hrkeys'];
export function verifyAdmission(receipt,confirmation){
 need(hash(plan)===planSha&&confirmation==='EXECUTE ISOLATED SUCCESSOR UPGRADE '+planSha,'PLAN_CONFIRMATION');
 same(receipt.plan,plan);need(receipt.planSha256===planSha&&receipt.status==='SUCCESSOR_PHASE_B0_ADMISSION_PASS','ADMISSION');
 for(const k of ['archiveBytesVerified','sealedWitnessMatched','sourcePreserved','targetsAbsentAtObservation','portsFreeAtObservation'])need(receipt[k]===true,'ADMISSION_FLAG');
 for(const k of ['actualUpgradeVerified','actualRestoreVerified','writeAuthorized','productionAuthorized'])need(receipt[k]===false,'ADMISSION_FLAG');
}
export function verifyDelta(before,after,full,oldPins,newPins,tablesAdded){
 same(before.history,oldPins);same(after.history,newPins);same(full.history,newPins);
 same(after.historicalMigrationRows,before.historicalMigrationRows);same(full.historicalMigrationRows,before.historicalMigrationRows);
 need(Object.keys(before.tables).length===173,'HISTORICAL_TABLE_COUNT');
 same(Object.keys(after.tables).filter(n=>!Object.hasOwn(before.tables,n)).sort(),[...tablesAdded].sort());
 same(Object.fromEntries(Object.entries(after.tables).filter(([n])=>Object.hasOwn(before.tables,n))),before.tables);
 same(Object.keys(full.tables).sort(),Object.keys(after.tables).sort());
 for(const n of tablesAdded)same(full.tables[n],[]);
 need(full.tables.permissions.length===before.tables.permissions.length+6,'CATALOG_COUNT');
 for(const n of Object.keys(after.tables))if(n!=='permissions')same(after.tables[n],full.tables[n]);
}
async function absent(p){try{await lstat(p);throw Error('EXISTS');}catch(e){need(e.code==='ENOENT','TARGET_EXISTS');}}
function free(port){try{execFileSync('/usr/sbin/lsof',['-nP','-iTCP:'+port,'-sTCP:LISTEN','-t'],{encoding:'utf8',timeout:10000,stdio:['ignore','pipe','pipe']});throw Error('PORT');}catch(e){need(e.status===1&&!e.signal&&!e.stdout&&!e.stderr,'PORT_OCCUPIED');}}
const env=()=>Object.fromEntries(['PATH','HOME','USER','LOGNAME','TMPDIR','LANG','LC_ALL','XDG_RUNTIME_DIR'].filter(k=>typeof process.env[k]==='string').map(k=>[k,process.env[k]]));
async function snapshot(db,target,excludeIds=[]){
 return db.$transaction(async tx=>{
  await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
  const [i]=await tx.$queryRawUnsafe("SELECT current_database() AS db,current_user AS role,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid,current_setting('transaction_read_only') AS ro,current_setting('transaction_isolation') AS isolation");
  need(i.db===target.database&&i.role===target.role&&i.oid===String(target.oid)&&i.ro==='on'&&i.isolation==='repeatable read','TARGET_IDENTITY');
  const names=(await tx.$queryRawUnsafe("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename<>'_prisma_migrations' ORDER BY tablename")).map(x=>x.tablename);
  const tables={};
  for(const n of names){need(/^[a-z_][a-z0-9_]*$/.test(n),'TABLE_NAME');const filter=n==='permissions'&&excludeIds.length?' WHERE id::text <> ALL($1::text[])':'';const rows=await tx.$queryRawUnsafe("SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS hash FROM public.\""+n+"\" t"+filter+" LIMIT 10001",...(filter?[excludeIds]:[]));need(rows.length<=10000&&rows.every(x=>/^[a-f0-9]{64}$/.test(x.hash)),'ROW_LIMIT');tables[n]=rows.map(x=>x.hash).sort();}
  const rows=await tx.$queryRawUnsafe("SELECT migration_name,checksum,finished_at IS NOT NULL AS finished,rolled_back_at IS NOT NULL AS rolled,encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS rowhash FROM \"_prisma_migrations\" t ORDER BY migration_name");
  need(rows.every(x=>x.finished&&!x.rolled),'MIGRATION_STATE');
  return {tables,history:rows.map(({migration_name,checksum})=>({migration_name,checksum})),historicalMigrationRows:rows.slice(0,184).map(x=>x.rowhash)};
 },{isolationLevel:'RepeatableRead',timeout:120000});
}
export async function run(args){
 let source,target,db,root,rootIdentity,claimed=false,phase='INPUT',result,cleanup=false;
 try{
  need(process.platform==='darwin'&&process.getuid()>0&&process.versions.node==='24.21.0'&&args.length===4,'MAC_INPUT');
  const [appArg,candidateArg,receiptPath,confirmation]=args;
  const app=await realpath(appArg),checkout=await realpath(candidateArg),home=await realpath(homedir());
  need(app===resolve(appArg)&&checkout===resolve(candidateArg)&&app!==checkout,'CHECKOUT_PATH');
  const verifyCheckout=()=>{need(text(app,'rev-parse','HEAD')===appSha&&text(checkout,'rev-parse','HEAD')===candidate&&!text(app,'status','--porcelain','--untracked-files=normal')&&!text(checkout,'status','--porcelain','--untracked-files=normal'),'CHECKOUT');};
  verifyCheckout();
  const load=n=>import(pathToFileURL(join(checkout,'deploy/uat',n)).href);
  const [{readM7PrivateTerminalReceipt},{createM7NativeCaptureContext},{bindM7Capture},{verifyM7PairedManifest},{createM7CaptureObserver,createM7TargetDatabase},{claimRestoreTarget,verifyRestoreDatabase,restoreArguments},{createM7StorageRestore},{inventory},{verifyM7NativeOidWire},contract]=await Promise.all([...['m7-terminal-source.mjs','m7-source-capture-adapter.mjs','m7-capture-contract.mjs','m7-paired-backup.mjs','m7-target-database.mjs','m7-isolated-restore.mjs','m7-storage-restore.mjs','m6-runtime-evidence.mjs','m7-postgres-restore.mjs'].map(load),import(pathToFileURL(join(checkout,'deploy/release-candidate/successor-release-preflight.mjs')).href)]);
  verifyAdmission(await readM7PrivateTerminalReceipt(resolve(receiptPath)),confirmation);
  phase='MIGRATION_PINS';
  const paths=ref=>text(checkout,'ls-tree','-r','--name-only',ref,'apps/api/prisma/migrations').split('\n').filter(p=>p.endsWith('/migration.sql')).sort();
  const oldPaths=paths(frozen),newPaths=paths(candidate);
  need(oldPaths.length===184&&newPaths.length===191,'MIGRATION_COUNT');
  const additions=newPaths.filter(p=>!oldPaths.includes(p));
  same(additions.map(p=>p.split('/').at(-2)),Object.keys(contract.migrationBlobs));
  const pins=async list=>Promise.all(list.map(async p=>{const bytes=git(checkout,'show',candidate+':'+p);same(await readFile(join(checkout,p)),bytes);if(oldPaths.includes(p))same(git(checkout,'show',frozen+':'+p),bytes);return {migration_name:p.split('/').at(-2),checksum:sha(bytes)};}));
  const oldPins=await pins(oldPaths),newPins=await pins(newPaths);
  const verifyMigrationFiles=async()=>{const dir=join(checkout,'apps/api/prisma/migrations');need(await realpath(dir)===dir,'MIGRATION_DIR');const entries=await readdir(dir,{withFileTypes:true});same(entries.map(e=>e.name).sort(),[...newPaths.map(p=>p.split('/').at(-2)),'migration_lock.toml'].sort());for(const e of entries){const p=join(dir,e.name);need(await realpath(p)===p,'MIGRATION_ALIAS');if(e.name==='migration_lock.toml'){need(e.isFile(),'MIGRATION_LOCK');same(await readFile(p),git(checkout,'show',candidate+':apps/api/prisma/migrations/migration_lock.toml'));}else{need(e.isDirectory(),'MIGRATION_DIR');same(await readdir(p),['migration.sql']);need((await lstat(join(p,'migration.sql'))).isFile()&&await realpath(join(p,'migration.sql'))===join(p,'migration.sql'),'MIGRATION_FILE');}}same(await pins(newPaths),newPins);};
  await verifyMigrationFiles();
  need(hash(oldPins.map(x=>({name:x.migration_name,checksum:x.checksum})))==='943e8e90fc7765cf0c93bb2e03b5c5d87d2203ac20faa73701aac267629df93f','HISTORY_PIN');
  need(hash(newPins.slice(184).map(x=>({name:x.migration_name,checksum:x.checksum})))==='79c3035e79b83cebef3612a5629e119348e21c63ae6a51485800caf50ff55eff','FORWARD_PIN');
  const prior=join(home,'Construction-ERP-M7-Recovery-0615e1cd86a2-recovery-c427fae0c0ca');
  const {status,finalProofSha256,...proof}=await readM7PrivateTerminalReceipt(join(prior,'ready-private.json'));
  need(status==='M7_NATIVE_RECOVERY_RECEIPT_SEALED'&&finalProofSha256===final&&hash(proof)===final&&proof.manifestSha256===manifest&&proof.witnessSha256===witness&&proof.nativeRecoveryVerified===true&&proof.sourcePreserved===true,'SEALED_RECEIPT');
  const capture=await readM7PrivateTerminalReceipt(join(prior,'capture-private.json'));
  need(capture.manifestArgs.manifestSha256===manifest&&capture.witnessSha256===witness,'CAPTURE_PIN');
  const binding=await bindM7Capture({...capture,verifyManifest:verifyM7PairedManifest});
  source=await createM7NativeCaptureContext({application:app});
  const observe=createM7CaptureObserver({binding,source}),first=await observe();
  need(first.rowsSha==='4c14c03b3cb79b42d5b585edba45e6749ac9c60c98e58a6c261149de6c4f3769'&&first.schemaSha==='2b15a9897e00842d4be3970ba2c94414d5970c08a63d1e89c4ee4d52ab074f17'&&first.storageIdentitySha256==='7698d8e5e253d1be863feabbd18a2602e24b4f1f8c35a1e0ff074a232f862303','SOURCE_PIN');
  await verifyM7NativeOidWire(source.db,binding.capture().sourceDatabase);
  const require=createRequire(join(app,'apps/api/package.json')), {PrismaClient,Prisma}=require('@prisma/client');
  const cliPackage=require.resolve('prisma/package.json'),cliMeta=JSON.parse(await readFile(cliPackage,'utf8'));
  need(Prisma.prismaVersion.client==='6.19.3'&&cliMeta.version==='6.19.3'&&typeof cliMeta.bin?.prisma==='string','PRISMA');
  const cli=await realpath(join(dirname(cliPackage),cliMeta.bin.prisma));
  const executable=await realpath(execFileSync('/usr/bin/which',['podman'],{encoding:'utf8',timeout:10000}).trim());
  phase='TARGET_ADMISSION';
  root=join(home,plan.rootName);for(const p of [app,checkout,prior,source.root,capture.manifestArgs.root])need(!contains(root,p)&&!contains(p,root),'ROOT_OVERLAP');
  await absent(root);const names=execFileSync(executable,['ps','-a','--format','{{.Names}}'],{encoding:'utf8',timeout:10000,env:env()}).split('\n');
  for(const t of plan.targets){need(!names.includes('erp-m7-'+t.runId),'CONTAINER_EXISTS');free(t.port);free(t.dbPort);}
  verifyCheckout();same(await observe(),first);
  phase='CLAIM';await mkdir(root,{mode:0o700});claimed=true;
  const readRoot=async()=>{const st=await lstat(root);need(st.isDirectory()&&st.uid===process.getuid()&&!(st.mode&0o077)&&await realpath(root)===root,'ROOT_CUSTODY');return [st.dev,st.ino,st.uid,st.mode];};rootIdentity=await readRoot();
  const seal=async(n,v)=>{same(await readRoot(),rootIdentity);await writeFile(join(root,n),JSON.stringify(v)+'\n',{mode:0o600,flag:'wx'});};
  await seal('attempt-private.json',{plan,planSha,automaticRetryAllowed:false});
  const t=plan.targets[0],c=binding.capture();
  const claim=await claimRestoreTarget({parent:root,runId:t.runId,protectedRoots:{application:app,database:join(source.root,'db'),documents:source.paths.documents,uploads:source.paths.uploads,hrkeys:source.paths.hrkeys,capture:capture.manifestArgs.root},candidate:{sha:c.sha,tree:c.tree,clean:true},sourcePort:33072,port:t.port});
  const p=claim.plan,makeClient=url=>new PrismaClient({datasources:{db:{url}},log:[]});
  target=await createM7TargetDatabase({claim,binding,source,captureRoot:capture.manifestArgs.root,executable,application:app,dbPort:t.dbPort,makeClient,inventory});
  phase='RESTORE_BASELINE';
  const absentDb=await target.inspectTargetAbsence(p);need(absentDb.databaseAbsent&&absentDb.roleAbsent,'TARGET_DB_EXISTS');
  await target.provisionFreshTarget(p);
  const initial=await target.inspectDatabase(p);verifyRestoreDatabase(c.sourceDatabase,initial,p,true);
  await target.restoreDatabase(p,restoreArguments(p),c.dumpSha);
  const restored=await target.inspectDatabase(p);same(identity(restored),identity(initial));verifyRestoreDatabase(c.sourceDatabase,restored,p);
  await createM7StorageRestore({claim,captureRoot:capture.manifestArgs.root,expectedInventories:capture.manifestArgs.expectedInventories,reverifyCapture:binding.reverify})();
  const baseline=await target.inspectRestoredContent(p);
  const url=target.targetConnection(),u=new URL(url);
  need(u.hostname==='127.0.0.1'&&u.port===String(t.dbPort)&&u.pathname==='/'+p.database&&u.username===p.role,'TARGET_URL');
  db=makeClient(url);const before=await snapshot(db,restored);await db.$disconnect();db=null;
  same(before.history,oldPins);
  phase='FORWARD_MIGRATION';
  verifyCheckout();await verifyMigrationFiles();await claim.verifyPaths();same(await observe(),first);same(identity(await target.inspectDatabase(p)),identity(restored));
  // Execute installed exact Prisma CLI, no install, reset, seed, shell or source URL.
  // Async subprocess is mandatory: the in-process target loopback relay must stay live.
  await exec(process.execPath,[cli,'migrate','deploy','--schema',join(checkout,'apps/api/prisma/schema.prisma')],{cwd:checkout,env:{...env(),DATABASE_URL:url},timeout:300000,maxBuffer:8*1024*1024});
  phase='PRESERVATION';
  await verifyMigrationFiles();
  db=makeClient(url);
  const ids=contract.successorCatalog.map(x=>x.id);
  const full=await snapshot(db,restored),after=await snapshot(db,restored,ids);
  const catalog=await db.$transaction(async tx=>{await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');const rows=await tx.$queryRawUnsafe('SELECT id,permission_code,module_code,description FROM permissions WHERE id=ANY($1::uuid[]) OR permission_code=ANY($2::text[])',ids,contract.successorCatalog.map(x=>x.permission_code));const grants=await tx.$queryRawUnsafe('SELECT count(*)::text AS n FROM role_permissions WHERE permission_id=ANY($1::uuid[])',ids);return contract.assertSuccessorCatalog(rows,grants[0].n,true);},{isolationLevel:'RepeatableRead',timeout:30000});
  same(catalog,ids);verifyDelta(before,after,full,oldPins,newPins,contract.successorTables);
  await db.$disconnect();db=null;
  same(identity(await target.inspectDatabase(p)),identity(restored));
  for(const k of kinds){const {normalizeInventory}=await load('m6-backup-receipts.mjs');same(hash(normalizeInventory(await inventory(p.storage[k]),false)),c[k+'Sha']);}
  same(await observe(),first);await claim.verifyPaths();verifyCheckout();
  await seal('upgraded-state-private.json',{planSha,baseline,full,target:identity(restored),storageDigests:Object.fromEntries(kinds.map(k=>[k,c[k+'Sha']]))});
  result={status:'SUCCESSOR_PHASE_B1_UPGRADE_VERIFIED',planSha256:planSha,candidate,oldMigrations:184,newMigrations:191,historicalTablesPreserved:173,newEmptyTables:14,catalogDefinitionsAdded:6,newGrants:0,upgradedStateSha256:hash(full),sourcePreserved:true,actualUpgradeVerified:true,actualRestoreVerified:false,productionAuthorized:false};
 }catch(e){result={status:'SUCCESSOR_PHASE_B1_BLOCKED',phase,claimed,automaticRetryAllowed:false,productionAuthorized:false};}
 finally{try{await db?.$disconnect();}catch{cleanup=true;}try{await target?.close();}catch{cleanup=true;}try{await source?.close();}catch{cleanup=true;}}
 if(cleanup)result={status:'SUCCESSOR_PHASE_B1_BLOCKED',phase:'CLEANUP',claimed,automaticRetryAllowed:false,productionAuthorized:false};
 if(claimed){try{const st=await lstat(root);need(st.isDirectory()&&await realpath(root)===root,'ROOT_CUSTODY');same([st.dev,st.ino,st.uid,st.mode],rootIdentity);await writeFile(join(root,'result-private.json'),JSON.stringify(result)+'\n',{mode:0o600,flag:'wx'});}catch{result={status:'SUCCESSOR_PHASE_B1_BLOCKED',phase:'RECEIPT',claimed,automaticRetryAllowed:false,productionAuthorized:false};}}
 return result;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){const result=await run(process.argv.slice(2));console.log(JSON.stringify(result));if(result.status!=='SUCCESSOR_PHASE_B1_UPGRADE_VERIFIED')process.exitCode=1;}
