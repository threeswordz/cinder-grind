// Successor runtime proof only. Never run against original, A or B.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {lstat,realpath,mkdir,readdir,readFile,writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join,resolve,relative,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {plan,planSha,candidate,appSha} from './successor-phase-b1-upgrade.mjs';
import {statePin} from './successor-phase-b3-recovery.mjs';
const exec=promisify(execFile),hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const need=(ok,c)=>{if(!ok)throw Error(c);},same=(a,b)=>assert.deepEqual(a,b);
const hex=(x,n=64)=>typeof x==='string'&&x.length===n&&/^[a-f0-9]+$/.test(x);
export const target=Object.freeze({runId:'c73d452a91bf',port:33078,dbPort:55477});
export const confirmation='EXECUTE SUCCESSOR RUNTIME CLONE '+planSha+' '+statePin+' '+target.runId;
const kinds=['documents','uploads','hrkeys'],name=t=>'m7_restore_'+t.runId,role=t=>'m7_restore_role_'+t.runId,container=t=>'erp-m7-'+t.runId;
const env=()=>Object.fromEntries(['PATH','HOME','USER','LOGNAME','TMPDIR','LANG','LC_ALL','XDG_RUNTIME_DIR'].filter(k=>typeof process.env[k]==='string').map(k=>[k,process.env[k]]));
const tuple=x=>[x.cluster,x.oid,x.database,x.role];
const disjoint=(a,b)=>{const contains=(x,y)=>{const r=relative(x,y);return r===''||(!isAbsolute(r)&&r!=='..'&&!r.startsWith('../'));};return !contains(a,b)&&!contains(b,a);};
const sourceSchemaPin='3d6ddcccb3464cce719c644d95becab39586bdea58a1c090590157cfabddcd00',restoredSchemaPin='79ebaf7d0ad915f596619944fb9f23f8abe7b621385f43b84fa995391f1dd8c2';
const manifestPin='a1d84c8abda4f6e40b3a9ff18e23b0902bcd0509b28863b2fe50edff7df60f47';
const catalogPins={source:'a320eba93f9b5800f6f10fd6d5462b7c47465e9a8677f6c0f4f2dee7e5674f76',restored:'b10b12aac363183c21f7a2407a3705691b8031147b7b6aad98ec81bc3fad9d91'};
const domains=['businessRows','migrationHistory','historicalMigrationRows','allMigrationRows','schema','storage','documents','quiescence','distinctDatabase'];
const checkNames=['gl_accounts_account_type_check','gl_journal_lines_side_check','hr_actual_overtime_evidence_check','hr_attendance_revisions_values','hr_work_request_days_check','hr_work_request_revisions_operation_check','hr_work_requests_kind_check'];
// Exact digest of the ordered direct-catalog rows established by the seven captured
// CHECK pairs; no normalization of predicates or new variants is admitted.
export function verifyFinalB3(b3,blocked,attempt,capture){
 need(b3.phase==='COMPLETE'&&b3.planSha===planSha&&b3.statePin===statePin&&b3.manifestSha256===manifestPin,'FINAL_IDENTITY');
 for(const k of ['sourceStateVerified','semanticEquivalenceVerified','directCatalogDefinitionsVerified'])need(b3[k]===true,'FINAL_FLAG');
 need(b3.checkCount===7&&b3.documentsVerified===16&&b3.hrAttachmentsDecrypted===1&&b3.documentProof?.count===16&&b3.documentProof?.decrypted===1&&hex(b3.documentProof?.digest),'FINAL_COUNTS');
 need(b3.comparison?.matches&&Object.keys(b3.comparison.matches).length===domains.length&&domains.every(k=>Object.hasOwn(b3.comparison.matches,k)&&b3.comparison.matches[k]===true)&&Array.isArray(b3.comparison.mismatchDomains)&&b3.comparison.mismatchDomains.length===0,'FINAL_DOMAINS');
 need(blocked?.status==='SUCCESSOR_PHASE_B3_BLOCKED'&&blocked.phase==='COMPARE'&&blocked.reason==='ASSERTION_MISMATCH'&&blocked.claimed===true&&blocked.automaticRetryAllowed===false&&blocked.productionAuthorized===false,'ORIGINAL_BLOCKED');
 need(attempt?.planSha===planSha&&attempt.statePin===statePin&&hex(attempt.source)&&attempt.automaticRetryAllowed===false,'B3_ATTEMPT');
 need(b3.blockedReceiptSha256===hash(blocked)&&b3.attemptReceiptSha256===hash(attempt)&&b3.captureReceiptSha256===hash(capture),'FINAL_RECEIPT_HASH');
 need(capture.schema===sourceSchemaPin&&b3.schema===sourceSchemaPin&&b3.sourceSchemaSha256===sourceSchemaPin&&b3.restoredSchemaSha256===restoredSchemaPin&&hex(b3.rawRestoredState)&&hex(b3.restoredState)&&b3.rawRestoredState!==b3.restoredState,'FINAL_SCHEMA_PIN');
 for(const k of ['source','restored'])need(Array.isArray(b3.directCheckDefinitions?.[k])&&hash(b3.directCheckDefinitions[k])===catalogPins[k],'FINAL_CATALOG');
}
export function verifyCloneSchema(schema,owner,catalog,b3,digest){
 need(digest(schema,owner)===restoredSchemaPin,'CLONE_RAW_SCHEMA');
 need(hash(catalog)===catalogPins.restored&&hash(b3.directCheckDefinitions?.source)===catalogPins.source,'CLONE_CATALOG');
 same(catalog,b3.directCheckDefinitions.restored);
 const lines=schema.replace(/\r\n/g,'\n').split('\n');
 for(const [i,n] of checkNames.entries()){
  const prefix='    CONSTRAINT '+n+' ',indices=lines.flatMap((l,j)=>l.startsWith(prefix)?[j]:[]);
  need(indices.length===1,'CLONE_CHECK_CENSUS');
  const j=indices[0],comma=lines[j].endsWith(',')?',':'';
  need(lines[j]===prefix+catalog[i].definition+comma,'CLONE_DIRECT_DDL');
  lines[j]=prefix+b3.directCheckDefinitions.source[i].definition+comma;
 }
 need(digest(lines.join('\n'),owner)===sourceSchemaPin,'CLONE_CORRECTED_SCHEMA');
}
export function admit(b3,capture,blocked,state,token,attempt){
 need(token===confirmation,'CONFIRMATION');
 need(b3?.status==='SUCCESSOR_PHASE_B3_DATA_RESTORE_VERIFIED'&&b3.planSha256===planSha&&b3.candidate===candidate&&b3.migrations===191&&b3.businessTables===187,'B3_RECEIPT');
 for(const k of ['allMigrationRowsPreserved','storageVerified','sourcePreserved','upgradePreserved','distinctCluster','actualRestoreVerified'])need(b3[k]===true,'B3_FLAG');
 for(const k of ['applicationStartupVerified','scopedHttpAuthorizationVerified','productionAuthorized'])need(b3[k]===false,'B3_FLAG');
 need(b3.manifestSha256===manifestPin&&capture?.manifest?.manifestSha256===b3.manifestSha256&&capture.statePin===statePin&&state?.planSha===planSha&&hash(state.full)===statePin,'STATE_PIN');
 verifyFinalB3(b3,blocked,attempt,capture);
 same(capture.source,b3.source);same(tuple(capture.source),state.target);
 need(b3.target?.database===name(plan.targets[1])&&b3.target.role===role(plan.targets[1])&&b3.target.cluster!==capture.source.cluster&&/^\d+$/.test(b3.target.cluster)&&Number.isSafeInteger(b3.target.oid)&&b3.target.oid>0&&capture.schema===b3.schema&&hex(capture.migrationRows)&&hex(b3.sourceState)&&hex(b3.restoredState),'B3_CUSTODY');
 need(capture.manifest.evidence.applicationSha===candidate&&capture.manifest.evidence.beforeStateSha256===b3.sourceState&&capture.manifest.evidence.afterStateSha256===b3.sourceState,'MANIFEST_STATE');
 need(Number.isSafeInteger(b3.documentsVerified)&&b3.documentsVerified>0&&Number.isSafeInteger(b3.hrAttachmentsDecrypted)&&b3.hrAttachmentsDecrypted>0,'B3_DOCUMENTS');
 need(Object.keys(state.full.tables).length===187&&state.full.history.length===191&&state.full.historicalMigrationRows.length===184,'COUNTS');
}
export function validateCloneIdentity(original,a,b,c){
 need([original,a,b,c].every(x=>/^\d+$/.test(x?.cluster??'')&&Number.isSafeInteger(x.oid)&&x.oid>0&&typeof x.database==='string'&&typeof x.role==='string'),'DB_IDENTITY');
 for(const k of ['cluster','database','role'])need(new Set([original,a,b,c].map(x=>x[k])).size===4,'CLONE_ALIAS');
 need(c.database===name(target)&&c.role===role(target),'CLONE_NAME');
}
// Run the extra checks only after the identity body and issued-session binding
// have been validated. Neither the previous response nor the next request's
// AbortSignal is held across the six slow custody checks.
export function deferredScopeFetch({fetchImpl,loginUrl,restrictedEmail,restrictedId,checkScopes}){
 let cookie=null,done=false;
 return Object.freeze({
  async fetchImpl(u,o){
   const response=await fetchImpl(u,o);
   if(u===loginUrl&&o.method==='POST'&&response.status===201&&JSON.parse(o.body).email===restrictedEmail)cookie=response.headers.get('set-cookie')?.split(';',1)[0];
   return response;
  },
  async onIssuedSession(d,bind){
   await bind(d);
   if(d.userId!==restrictedId)return;
   need(!done&&typeof cookie==='string'&&/^erp_session=[A-Za-z0-9_-]{20,256}$/.test(cookie),'RESTRICTED_COOKIE');
   try{await checkScopes(cookie);done=true;}finally{cookie=null;}
  }
 });
}
export function redactedProbeCodes(proof){
 const safe=v=>typeof v==='string'&&/^M7_[A-Z0-9_]{1,90}$/.test(v)?v:null;
 return {probeCode:safe(proof?.code),httpCode:safe(proof?.httpCode)};
}
export function verifyRuntimeResult(result,extra){
 need(result?.status==='M7_AUTHENTICATED_EVIDENCE_PASS'&&result.sessionProof?.newRevokedSessions===4&&result.sessionProof.newAudits===1&&result.sessionProof.activeSessions===0,'HTTP_PROOF');
 same(extra,{successorRoutesAbsent:4,restrictedAttendanceDenied:4,anonymousAttendanceDenied:1});
}
async function dir(p,priv=true){const s=await lstat(p);need(s.isDirectory()&&s.uid===process.getuid()&&(!priv||!(s.mode&0o077))&&await realpath(p)===p,'PATH');return [s.dev,s.ino,s.uid,s.mode];}
async function absent(p){try{await lstat(p);throw Error('EXISTS');}catch(e){need(e.code==='ENOENT','EXISTS');}}
async function portFree(p){try{await exec('/usr/sbin/lsof',['-nP','-iTCP:'+p,'-sTCP:LISTEN','-t'],{env:env(),timeout:10000});return false;}catch(e){return e.code===1&&!e.killed&&!e.signal&&!e.stdout&&!e.stderr;}}
// Array.map supplies index and array; fs.realpath must receive the path only.
export const resolveInputPaths=paths=>Promise.all(paths.map(p=>realpath(p)));
export async function run(args){
 let source,cluster,api,claim,handle,launchAttempted=false,stopped=false,root,rootId,guard,phase='INPUT',result,cleanup=false,claimed=false,probeCodes=null;
 try{
  need(process.platform==='darwin'&&process.getuid()>0&&process.versions.node==='24.21.0'&&args.length===4&&!process.env.NODE_OPTIONS&&!process.env.NODE_PATH,'MAC');
  const [appArg,candidateArg,buildArg,token]=args;need(token===confirmation,'CONFIRMATION');
  const [app,checkout,build,home]=await resolveInputPaths([appArg,candidateArg,buildArg,homedir()]);
  need([app,checkout,build].every((p,i)=>p===resolve(args[i]))&&[app,checkout,build].every((p,i,all)=>all.every((q,j)=>i===j||disjoint(p,q))),'CHECKOUT_PATH');
  const git=async(p,...a)=>(await exec('git',a,{cwd:p,env:env(),timeout:30000,maxBuffer:16777216})).stdout.trim();
  const identity=async p=>({sha:await git(p,'rev-parse','HEAD'),tree:await git(p,'rev-parse','HEAD^{tree}'),clean:!(await git(p,'status','--porcelain','--untracked-files=normal'))});
  const verifyCheckout=async()=>{for(const [p,sha] of [[app,appSha],[checkout,candidate],[build,candidate]]){const x=await identity(p);need(x.sha===sha&&x.clean,'CHECKOUT');}};
  await verifyCheckout();
  const load=n=>import(pathToFileURL(join(checkout,'deploy/uat',n)).href);
  const [{readM7PrivateTerminalReceipt},{createM7NativeCaptureContext,schemaDefinitionDigest},{bindM7Capture},{verifyM7PairedManifest},{createM7CaptureObserver},{createM7TargetCluster,verifyM7TargetContainer},{createM7PostgresRestore},{createM7PodmanTransport},{claimRestoreTarget,verifyRestoreDatabase,restoreArguments,verifyRestoredApi},{createM7StorageRestore},{inventory},{normalizeInventory},{readM7NativeSourceFixtures},{readM7GrantDigest,createM7PreservationReader},{createM7PersistedSnapshotReader},{createM7RestoredApi},{createM7AuthenticatedEvidenceProbe},{verifyM7Restored}]=await Promise.all(['m7-terminal-source.mjs','m7-source-capture-adapter.mjs','m7-capture-contract.mjs','m7-paired-backup.mjs','m7-target-database.mjs','m7-target-cluster.mjs','m7-postgres-restore.mjs','m7-postgres-transport.mjs','m7-isolated-restore.mjs','m7-storage-restore.mjs','m6-runtime-evidence.mjs','m6-backup-receipts.mjs','m7-source-fixtures.mjs','m7-native-evidence.mjs','m7-persisted-snapshot.mjs','m7-restored-api.mjs','m7-authenticated-evidence.mjs','m7-restored-verification.mjs'].map(load));
  phase='B3_ADMISSION';
  const parent=join(home,plan.rootName),b3root=join(parent,'phase-b3'),capRoot=join(b3root,'capture');
  const read=async(p,n)=>readM7PrivateTerminalReceipt(join(p,n));
  const attempt=await read(b3root,'attempt-private.json');need(attempt.planSha===planSha&&attempt.statePin===statePin&&hex(attempt.source)&&attempt.automaticRetryAllowed===false,'B3_ATTEMPT');
  const blocked=await read(b3root,'result-private.json'),cap=await read(b3root,'capture-private.json'),b3=await read(b3root,'final-verification-private.json'),state=await read(parent,'upgraded-state-private.json');
  await absent(join(b3root,'restored-state-private.json'));
  admit(b3,cap,blocked,state,token,attempt);need(cap.manifest.root===capRoot,'CAPTURE_PATH');
  need(await verifyM7PairedManifest(cap.manifest)===true,'MANIFEST');
  const originalCap=await read(join(home,'Construction-ERP-M7-Recovery-0615e1cd86a2-recovery-c427fae0c0ca'),'capture-private.json');
  need(originalCap.manifestArgs.manifestSha256===plan.manifest&&originalCap.witnessSha256===plan.witness,'ORIGINAL_CAPTURE');
  const originalBinding=await bindM7Capture({...originalCap,verifyManifest:verifyM7PairedManifest});
  source=await createM7NativeCaptureContext({application:app});
  const observe=createM7CaptureObserver({binding:originalBinding,source}),original=await observe();
  const originalPin=original.sourceDatabase,fixtures=await readM7NativeSourceFixtures({source,binding:originalBinding});
  const exe=await realpath((await exec('/usr/bin/which',['podman'],{env:env(),timeout:10000})).stdout.trim());
  const pod=async(...a)=>(await exec(exe,a,{cwd:app,env:env(),timeout:30000,maxBuffer:33554432})).stdout.trim();
  const inspect=async n=>{const a=JSON.parse(await pod('inspect',n));need(a.length===1,'CONTAINER');return a[0];};
  const roots=[join(parent,'m7-restore-'+plan.targets[0].runId),join(b3root,'restore','m7-restore-'+plan.targets[1].runId)];
  const stoppedPins=[];
  for(const [i,t] of plan.targets.entries()){
    const c=await inspect(container(t)),p=roots[i],paths=[p,join(p,'pgdata'),join(p,'pg-private'),...kinds.map(k=>join(p,k))];
    need(hex(c.Id)&&c.Id!==source.sourceContainerId,'CONTAINER_ALIAS');
    const pin={id:c.Id,sourceId:source.sourceContainerId,name:container(t),image:source.sourceImageId,runId:t.runId,data:paths[1],credentials:paths[2],adminRole:'m7_admin_'+t.runId};
    verifyM7TargetContainer(c,pin,{running:false});stoppedPins.push({pin,paths,ids:await Promise.all(paths.map(p=>dir(p))),started:c.State.StartedAt,finished:c.State.FinishedAt,credentialDigest:hash(await inventory(paths[2]))});
  }
  need(stoppedPins[0].pin.id===attempt.source&&stoppedPins[0].pin.id!==stoppedPins[1].pin.id,'TARGET_ALIAS');
  const inv=async p=>Object.fromEntries(await Promise.all(kinds.map(async k=>[k,normalizeInventory(await inventory(join(p,k)),false)])));
  const expected=cap.manifest.expectedInventories;
  const protectedIds=await Promise.all([parent,b3root,capRoot].map(p=>dir(p)));
  guard=async()=>{await verifyCheckout();same(await observe(),original);same(await Promise.all([parent,b3root,capRoot].map(p=>dir(p))),protectedIds);same(await read(b3root,'attempt-private.json'),attempt);same(await read(b3root,'result-private.json'),blocked);same(await read(b3root,'capture-private.json'),cap);same(await read(b3root,'final-verification-private.json'),b3);await absent(join(b3root,'restored-state-private.json'));same(await read(parent,'upgraded-state-private.json'),state);need(await verifyM7PairedManifest(cap.manifest)===true,'MANIFEST_DRIFT');
    for(const [i,s] of stoppedPins.entries()){const c=await inspect(s.pin.id);verifyM7TargetContainer(c,s.pin,{running:false});same([c.State.StartedAt,c.State.FinishedAt],[s.started,s.finished]);same(await Promise.all(s.paths.map(p=>dir(p))),s.ids);need(hash(await inventory(s.paths[2]))===s.credentialDigest,'CREDENTIAL_DRIFT');same(await inv(roots[i]),expected);}
    return true;};
  await guard();
  phase='BUILD_ADMISSION';
  // Build from exact candidate, in a disjoint clean worktree. No inherited DB URL,
  // no source/target mount, no .env, no application start or migration.
  const verifyBuildEnv=async()=>{for(const p of [build,join(build,'apps/api'),join(build,'apps/web'),join(build,'apps/api/prisma')]){need(await realpath(p)===p,'BUILD_PATH');need(!(await readdir(p)).some(n=>n==='.env'||n.startsWith('.env.local')||n.startsWith('prisma.config.')),'BUILD_ENV');}};await verifyBuildEnv();
  for(const p of [parent,source.root,capRoot,...roots])need(disjoint(build,p),'BUILD_OVERLAP');
  need(await portFree(target.port)&&await portFree(target.dbPort),'PORT');
  need(!(await pod('ps','-a','--format','{{.Names}}')).split('\n').includes(container(target)),'CLONE_EXISTS');
  root=join(home,'Construction-ERP-Successor-Runtime-'+target.runId);await absent(root);
  for(const p of [app,checkout,build,parent,source.root,capRoot])need(disjoint(root,p),'ROOT_OVERLAP');
  await mkdir(root,{mode:0o700});claimed=true;rootId=await dir(root);
  const seal=async(n,v)=>{same(await dir(root),rootId);await writeFile(join(root,n),JSON.stringify(v)+'\n',{mode:0o600,flag:'wx'});};
  await seal('attempt-private.json',{planSha,statePin,target,automaticRetryAllowed:false});
  phase='BUILD';
  // Fresh build tree required. Offline install may fail closed if cache is absent.
  for(const p of ['node_modules','apps/api/node_modules','apps/api/dist','apps/web/dist'])await absent(join(build,p));
  const pnpm=await realpath((await exec('/usr/bin/which',['pnpm'],{env:env(),timeout:10000})).stdout.trim());
  need((await exec(pnpm,['--version'],{env:env(),cwd:build,timeout:10000})).stdout.trim()==='12.6.0','PNPM');
  const buildEnv={...env(),CI:'true',DATABASE_URL:'postgresql://unused:unused@127.0.0.1:1/unused'};
  for(const argv of [['install','--frozen-lockfile','--offline'],['prisma:generate'],['build:api']])await exec(pnpm,argv,{env:buildEnv,cwd:build,timeout:300000,maxBuffer:16777216});
  await verifyCheckout();await verifyBuildEnv();const buildSha256=hash(await inventory(join(build,'apps/api/dist'),{privateRoot:false}));
  await guard();
  phase='CLONE';
  const restoreParent=join(root,'restore');await mkdir(restoreParent,{mode:0o700});
  claim=await claimRestoreTarget({parent:restoreParent,runId:target.runId,protectedRoots:{application:build,database:join(source.root,'db'),documents:join(roots[0],'documents'),uploads:join(roots[0],'uploads'),hrkeys:join(roots[0],'hrkeys'),capture:capRoot},candidate:await identity(build),sourcePort:33072,port:target.port});
  const p=claim.plan,sourcePin=cap.source;
  cluster=await createM7TargetCluster({claim,sourceContainerId:stoppedPins[0].pin.id,sourceImageId:source.sourceImageId,sourceCluster:sourcePin.cluster,dbPort:target.dbPort,executable:exe,cwd:build,verifySource:guard})();
  need(![source.sourceContainerId,...stoppedPins.map(s=>s.pin.id)].includes(cluster.containerId),'CONTAINER_ALIAS');
  const transport=createM7PodmanTransport({containerId:cluster.containerId,sourceContainerId:stoppedPins[0].pin.id,executable:exe,cwd:build,plan:p,adminRole:cluster.adminRole,captureRoot:capRoot,rolePassword:cluster.rolePassword,verifyContainer:cluster.verifyContainer,reverifyCapture:guard});
  const pg=createM7PostgresRestore({plan:p,sourceDatabase:sourcePin,targetCluster:cluster.cluster,adminRole:cluster.adminRole,dumpSha256:cap.manifest.evidence.dumpSha256,transport,verifyIsolation:cluster.verifyIsolation,reverifyCapture:guard,verifyOwnedSessions:s=>api?api.verifyOwnedSessions(s):Promise.resolve(s.length)});
  const a=await pg.inspectAbsence(p);need(a.databaseAbsent&&a.roleAbsent,'CLONE_EXISTS');
  await pg.provisionFreshTarget(p);const c=await pg.inspectDatabase(p);verifyRestoreDatabase(sourcePin,c,p,true);validateCloneIdentity(originalPin,sourcePin,b3.target,c);
  await pg.restoreDatabase(p,restoreArguments(p),cap.manifest.evidence.dumpSha256);
  await createM7StorageRestore({claim,captureRoot:capRoot,expectedInventories:expected,reverifyCapture:guard})();
  const inspectDb=async()=>{await claim.verifyPaths();await cluster.verifyIsolation();const x=await pg.inspectDatabase(p);same(tuple(x),tuple(c));verifyRestoreDatabase(sourcePin,x,p,false);return x;};
  await inspectDb();
  const require=createRequire(join(build,'apps/api/package.json')),{PrismaClient,Prisma}=require('@prisma/client');need(Prisma.prismaVersion.client==='6.19.3','PRISMA');
  const url='postgresql://'+p.role+':'+cluster.rolePassword+'@127.0.0.1:'+target.dbPort+'/'+p.database+'?schema=public&connection_limit=1';
  const client=()=>new PrismaClient({datasources:{db:{url}},log:[]});
  const expectedTables=[...Object.keys(state.full.tables),'_prisma_migrations'].sort();
  phase='BASELINE';
  const db=client();
  try{
    const full=await db.$transaction(async tx=>{await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
      const [i]=await tx.$queryRawUnsafe("SELECT current_database() AS db,current_user AS role,current_setting('transaction_read_only') AS ro,current_setting('transaction_isolation') AS iso,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid");same(i,{db:p.database,role:p.role,ro:'on',iso:'repeatable read',oid:String(c.oid)});
      const names=(await tx.$queryRawUnsafe("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).map(x=>x.tablename);same(names,expectedTables);
      const tables={};for(const n of names.filter(n=>n!=='_prisma_migrations')){need(/^[a-z_][a-z0-9_]*$/.test(n),'TABLE');const rows=await tx.$queryRawUnsafe("SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS hash FROM public.\""+n+"\" t LIMIT 10001");need(rows.length<=10000&&rows.every(x=>hex(x.hash)),'ROWS');tables[n]=rows.map(x=>x.hash).sort();}
      const m=await tx.$queryRawUnsafe("SELECT migration_name,checksum,finished_at IS NOT NULL AS finished,rolled_back_at IS NOT NULL AS rolled,encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS rowhash FROM \"_prisma_migrations\" t ORDER BY migration_name");need(m.length===191&&m.every(x=>x.finished&&!x.rolled&&hex(x.rowhash))&&hash(m.map(x=>x.rowhash))===cap.migrationRows,'MIGRATIONS');
      return {tables,history:m.map(({migration_name,checksum})=>({migration_name,checksum})),historicalMigrationRows:m.slice(0,184).map(x=>x.rowhash)};
    },{isolationLevel:'RepeatableRead',timeout:120000});same(full,state.full);need(hash(full)===statePin,'STATE');
  }finally{await db.$disconnect();}
  const schema=await pod('exec','--env','PGPASSFILE=/run/m7-private/pgpass',cluster.containerId,'pg_dump','-w','-h','/var/run/postgresql','-U',p.role,'-d',p.database,'--schema-only','--no-owner','--no-privileges');
  const catalog=JSON.parse(await pod('exec','--env','PGPASSFILE=/run/m7-private/pgpass',cluster.containerId,'psql','-X','-qAt','-w','-v','ON_ERROR_STOP=1','-h','/var/run/postgresql','-U',p.role,'-d',p.database,'-c',"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SELECT coalesce(json_agg(json_build_object('name',c.conname,'table',t.relname,'type',c.contype,'validated',c.convalidated,'local',c.conislocal,'inherited',c.coninhcount,'noinherit',c.connoinherit,'definition',pg_get_constraintdef(c.oid,false)) ORDER BY c.conname),'[]') FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND c.conname IN ("+checkNames.map(n=>"'"+n+"'").join(',')+"); COMMIT"));
  verifyCloneSchema(schema,p.role,catalog,b3,schemaDefinitionDigest);same(await inv(p.root),expected);await guard();
  const readSnapshot=async()=>{const db=client();try{return await createM7PersistedSnapshotReader({db,target:c,expectedTables:expectedTables.map(n=>'public.'+n),verifyCustody:async()=>{await db.$disconnect();return {...await inspectDb(),readOnlyInspection:true};},readGrantsDigest:readM7GrantDigest,readSourceStateDigest:async()=>{await guard();return statePin;}})();}finally{await db.$disconnect();}};
  const baseline=await readSnapshot();need(baseline.sessions.every(s=>s.revokedAt!==null||Date.parse(s.expiresAt)<=Date.parse(baseline.clock)),'ACTIVE_SESSIONS');
  const keySha=hash(expected.hrkeys),captureShape={sha:candidate,tree:p.tree,sourceProcess:originalBinding.capture().sourceProcess,documentsSha:hash(expected.documents),uploadsSha:hash(expected.uploads)};
  const binding={capture:()=>captureShape,manifestSha:b3.manifestSha256};
  const preserve=createM7PreservationReader({sourceSnapshot:baseline,capture:captureShape,sourceStateSha:statePin,expectedKeySha:keySha,readSnapshot,readInventory:k=>inventory(p.storage[k])});
  api=createM7RestoredApi({claim,binding,application:build,buildSha256,dbPort:target.dbPort,mode:'correct',expectedKeySha:keySha,targetConnection:()=>url,inventory,checkout:identity});
  phase='STARTUP';await verifyBuildEnv();launchAttempted=true;handle=await api.launchPinnedApi(p);
  const httpTarget={api:'http://127.0.0.1:'+p.port+'/api/v1',appSha:candidate,manifestSha:b3.manifestSha256,keyMode:'correct'};
  const inspectTarget=async()=>{await guard();await inspectDb();verifyRestoredApi(p,handle,await api.inspectApi(p),captureShape.sourceProcess);return {...httpTarget,isolated:true};};
  phase='HTTP';
  const extra={successorRoutesAbsent:0,restrictedAttendanceDenied:0,anonymousAttendanceDenied:0};
  const f=fixtures.fixture,restricted=fixtures.actors.restricted;
  need(!['hr.attendance.review','hr.attendance.office.manage','hr.attendance.site.view','hr.attendance.allocation.manage'].some(k=>restricted.permissions.includes(k)),'RESTRICTED_SCOPE');
  const check=async(path,statuses,cookie)=>{await inspectTarget();const response=await fetch(httpTarget.api+path,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000),headers:{Accept:'application/json',...(cookie?{Cookie:cookie}:{})}});await response.body?.cancel();need(statuses.includes(response.status),'SCOPE_STATUS');};
  const dormant=['/accounting/synthetic-scopes/'+f.company+'/accounts','/hr/request-scopes/'+f.company+'/requests'];
  await check('/hr/attendance/site-projects',[401]);extra.anonymousAttendanceDenied++;
  for(const path of dormant){await check(path,[404]);extra.successorRoutesAbsent++;}
  const scoped=deferredScopeFetch({fetchImpl:fetch,loginUrl:httpTarget.api+'/auth/login',restrictedEmail:restricted.email,restrictedId:restricted.id,checkScopes:async cookie=>{
    for(const path of dormant){await check(path,[404],cookie);extra.successorRoutesAbsent++;}
    for(const path of ['/hr/companies/'+f.company+'/attendance-review-projects','/hr/companies/'+f.foreignCompany+'/attendance-review-projects','/hr/companies/'+f.company+'/office-attendance/2026-11-01','/hr/attendance/site-projects']){await check(path,[403,404],cookie);extra.restrictedAttendanceDenied++;}
  }});
  const probe=createM7AuthenticatedEvidenceProbe({sourceSnapshot:baseline,expectedAudits:fixtures.expectedAudits,readSnapshot,verifyHttp:args=>verifyM7Restored({...args,onIssuedSession:d=>scoped.onIssuedSession(d,args.onIssuedSession)}),actors:fixtures.actors});
  const proof=await probe({target:httpTarget,fixture:{...f,preservation:preserve.baseline},actors:fixtures.actors,inspectTarget,readPreservation:preserve.read,fetchImpl:scoped.fetchImpl,mode:'correct'});
  probeCodes=redactedProbeCodes(proof);verifyRuntimeResult(proof,extra);await inspectTarget();
  await api.stopOwnedApi(p,handle);stopped=true;await preserve.read();await guard();await inspectDb();
  await seal('runtime-proof-private.json',{planSha,statePin,target:c,buildSha256,sessionProof:proof.sessionProof,extra});
  result={status:'SUCCESSOR_RUNTIME_CLONE_VERIFIED',candidate,planSha256:planSha,manifestSha256:b3.manifestSha256,applicationStartupVerified:true,scopedHttpAuthorizationVerified:true,authenticatedActors:4,newRevokedSessions:4,activeSessions:0,newDownloadAudits:1,...extra,originalPreserved:true,targetAPreserved:true,targetBPreserved:true,realPosting:false,newGrants:0,productionAuthorized:false};
 }catch(e){result={status:'SUCCESSOR_RUNTIME_CLONE_BLOCKED',phase,reason:e?.code==='ERR_ASSERTION'?'ASSERTION_MISMATCH':/^[A-Z][A-Z0-9_]{2,100}$/.test(e?.message??'')?e.message:'PRIVATE_FAILURE',claimed,automaticRetryAllowed:false,productionAuthorized:false,...(phase==='HTTP'&&probeCodes?probeCodes:{})};}
 finally{if(launchAttempted&&!stopped)try{await api.stopOwnedApi(claim.plan,handle);}catch{cleanup=true;}try{await cluster?.close();}catch{cleanup=true;}try{await guard?.();}catch{cleanup=true;}try{await source?.close();}catch{cleanup=true;}}
 if(cleanup)result={status:'SUCCESSOR_RUNTIME_CLONE_BLOCKED',phase:'CLEANUP',claimed,automaticRetryAllowed:false,productionAuthorized:false};
 if(claimed)try{same(await dir(root),rootId);await writeFile(join(root,'result-private.json'),JSON.stringify(result)+'\n',{mode:0o600,flag:'wx'});}catch{result={status:'SUCCESSOR_RUNTIME_CLONE_BLOCKED',phase:'RECEIPT',claimed,automaticRetryAllowed:false,productionAuthorized:false};}
 return result;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){const r=await run(process.argv.slice(2));console.log(JSON.stringify(r));if(r.status!=='SUCCESSOR_RUNTIME_CLONE_VERIFIED')process.exitCode=1;}
