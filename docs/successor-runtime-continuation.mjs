// Existing Target C only. No new build, restore, migrations or overwriting evidence.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {lstat,realpath,readdir,open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {homedir} from 'node:os';
import {join,resolve,relative,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {plan,planSha,candidate,appSha} from './successor-phase-b1-upgrade.mjs';
import {statePin} from './successor-phase-b3-recovery.mjs';
import {admit,confirmation,target,resolveInputPaths,verifyCloneSchema,validateCloneIdentity,deferredScopeFetch,redactedProbeCodes,verifyRuntimeResult} from './successor-runtime-clone.mjs';
import {verifyPriorReceipts,verifyPriorLog,readRolePassword,verifyPreservedFull,readSourceAuth,verifyPriorResidue} from './successor-runtime-residue.mjs';
const exec=promisify(execFile),sha=v=>createHash('sha256').update(v).digest('hex'),hash=v=>sha(JSON.stringify(v));
const need=(ok,c)=>{if(!ok)throw Error(c);},same=(a,b)=>assert.deepEqual(a,b);
const hex=(x,n=64)=>typeof x==='string'&&x.length===n&&/^[a-f0-9]+$/.test(x);
export const continuationConfirmation='CONTINUE EXISTING SUCCESSOR RUNTIME '+planSha+' '+statePin+' '+target.runId;
const kinds=['documents','uploads','hrkeys'],name=t=>'m7_restore_'+t.runId,role=t=>'m7_restore_role_'+t.runId,container=t=>'erp-m7-'+t.runId;
const checkNames=['gl_accounts_account_type_check','gl_journal_lines_side_check','hr_actual_overtime_evidence_check','hr_attendance_revisions_values','hr_work_request_days_check','hr_work_request_revisions_operation_check','hr_work_requests_kind_check'];
const env=()=>Object.fromEntries(['PATH','HOME','USER','LOGNAME','TMPDIR','LANG','LC_ALL','XDG_RUNTIME_DIR'].filter(k=>typeof process.env[k]==='string').map(k=>[k,process.env[k]]));
const tuple=x=>[x.cluster,x.oid,x.database,x.role];
const disjoint=(a,b)=>{const contains=(x,y)=>{const r=relative(x,y);return r===''||(!isAbsolute(r)&&r!=='..'&&!r.startsWith('../'));};return !contains(a,b)&&!contains(b,a);};
async function dir(p,priv=true){const s=await lstat(p);need(s.isDirectory()&&s.uid===process.getuid()&&(!priv||!(s.mode&0o077))&&await realpath(p)===p,'PATH');return [s.dev,s.ino,s.uid,s.mode];}
async function absent(p){try{await lstat(p);throw Error('EXISTS');}catch(e){need(e.code==='ENOENT','EXISTS');}}
async function portFree(p){try{await exec('/usr/sbin/lsof',['-nP','-iTCP:'+p,'-sTCP:LISTEN','-t'],{env:env(),timeout:10000});return false;}catch(e){return e.code===1&&!e.killed&&!e.signal&&!e.stdout&&!e.stderr;}}
async function privateBytes(p,max){const s=await lstat(p);need(s.isFile()&&s.uid===process.getuid()&&s.nlink===1&&!(s.mode&0o077)&&s.size>0&&s.size<=max&&await realpath(p)===p,'PRIVATE_FILE');const f=await open(p,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);try{const stat=x=>[x.dev,x.ino,x.size,x.mtimeMs,x.ctimeMs,x.uid,x.mode,x.nlink];same(stat(await f.stat()),stat(s));const bytes=await f.readFile();same(stat(await f.stat()),stat(s));same(stat(await lstat(p)),stat(s));need(await realpath(p)===p,'FILE_ALIAS');return bytes;}finally{await f.close();}}
// Cleanup only: admit a newly started, independently verified pinned C even
// when the first post-start inspection failed. Never adopt an unattempted or
// restarted confirmed lifecycle, and never stop an unverified container.
export async function closeExistingC({oldTimes,startAttempted,startedAt,inspectVerified,stop}){
 const priorStart=Date.parse(oldTimes[0]),priorFinish=Date.parse(oldTimes[1]);
 need(Number.isFinite(priorStart)&&Number.isFinite(priorFinish)&&priorFinish>=priorStart,'C_STOP_IDENTITY');
 const observed=await inspectVerified(),state=observed.State;
 const sameOld=state.StartedAt===oldTimes[0]&&state.FinishedAt===oldTimes[1];
 const newStart=Date.parse(state.StartedAt);
 if(!startAttempted){need(startedAt===null&&state.Running===false&&sameOld,'C_STOP_IDENTITY');return state;}
 if(startedAt!==null)need(state.StartedAt===startedAt&&newStart>priorFinish,'C_STOP_IDENTITY');
 else if(state.Running===false&&sameOld)return state;
 else need(Number.isFinite(newStart)&&newStart>priorFinish,'C_STOP_IDENTITY');
 if(state.Running===false){need(Number.isFinite(Date.parse(state.FinishedAt))&&Date.parse(state.FinishedAt)>=newStart,'C_STOP_IDENTITY');return state;}
 need(state.Running===true,'C_STOP_IDENTITY');
 await stop();
 const closed=(await inspectVerified()).State;
 need(closed.Running===false&&closed.StartedAt===state.StartedAt&&Number.isFinite(Date.parse(closed.FinishedAt))&&Date.parse(closed.FinishedAt)>=newStart,'C_STOP_IDENTITY');
 return closed;
}
export async function stopOwnedApiOnce(state,stop){
 if(state.stopped)return;
 await stop();
 state.stopped=true;
}
export async function runContinuation(args){
 const apiStopState={stopped:false};
 let source,cluster,api,claim,handle,launchAttempted=false,root,rootId,guard,phase='INPUT',result,cleanup=false,claimed=false,probeCodes=null,priorProof=null,sealProof=null,verifyPrior=null;
 try{
  need(process.platform==='darwin'&&process.getuid()>0&&process.versions.node==='24.21.0'&&args.length===4&&!process.env.NODE_OPTIONS&&!process.env.NODE_PATH,'MAC');
  const [appArg,candidateArg,buildArg,token]=args;need(token===continuationConfirmation,'CONFIRMATION');
  const [app,checkout,build,home]=await resolveInputPaths([appArg,candidateArg,buildArg,homedir()]);
  need([app,checkout,build].every((p,i)=>p===resolve(args[i]))&&[app,checkout,build].every((p,i,all)=>all.every((q,j)=>i===j||disjoint(p,q))),'CHECKOUT_PATH');
  const git=async(p,...a)=>(await exec('git',a,{cwd:p,env:env(),timeout:30000,maxBuffer:16777216})).stdout.trim();
  const identity=async p=>({sha:await git(p,'rev-parse','HEAD'),tree:await git(p,'rev-parse','HEAD^{tree}'),clean:!(await git(p,'status','--porcelain','--untracked-files=normal'))});
  const verifyCheckout=async()=>{for(const [p,sha] of [[app,appSha],[checkout,candidate],[build,candidate]]){const x=await identity(p);need(x.sha===sha&&x.clean,'CHECKOUT');}};
  await verifyCheckout();
  const load=n=>import(pathToFileURL(join(checkout,'deploy/uat',n)).href);
  const [{readM7PrivateTerminalReceipt},{createM7NativeCaptureContext,schemaDefinitionDigest},{bindM7Capture},{verifyM7PairedManifest},{createM7CaptureObserver},{createM7LoopbackRelay,verifyM7TargetContainer},{verifyRestoreDatabase,verifyRestoredApi},{inventory},{normalizeInventory},{readM7NativeSourceFixtures},{readM7GrantDigest,createM7PreservationReader},{createM7PersistedSnapshotReader},{createM7RestoredApi},{createM7AuthenticatedEvidenceProbe},{verifyM7Restored},{verifyM7PersistedEvidence}]=await Promise.all(['m7-terminal-source.mjs','m7-source-capture-adapter.mjs','m7-capture-contract.mjs','m7-paired-backup.mjs','m7-target-database.mjs','m7-target-cluster.mjs','m7-isolated-restore.mjs','m6-runtime-evidence.mjs','m6-backup-receipts.mjs','m7-source-fixtures.mjs','m7-native-evidence.mjs','m7-persisted-snapshot.mjs','m7-restored-api.mjs','m7-authenticated-evidence.mjs','m7-restored-verification.mjs','m7-persisted-evidence.mjs'].map(load));
  phase='B3_ADMISSION';
  const parent=join(home,plan.rootName),b3root=join(parent,'phase-b3'),capRoot=join(b3root,'capture');
  const read=async(p,n)=>readM7PrivateTerminalReceipt(join(p,n));
  const attempt=await read(b3root,'attempt-private.json');need(attempt.planSha===planSha&&attempt.statePin===statePin&&hex(attempt.source)&&attempt.automaticRetryAllowed===false,'B3_ATTEMPT');
  const blocked=await read(b3root,'result-private.json'),cap=await read(b3root,'capture-private.json'),b3=await read(b3root,'final-verification-private.json'),state=await read(parent,'upgraded-state-private.json');
  await absent(join(b3root,'restored-state-private.json'));
  admit(b3,cap,blocked,state,confirmation,attempt);need(cap.manifest.root===capRoot,'CAPTURE_PATH');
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
  phase='EXISTING_C_ADMISSION';
  const verifyBuildEnv=async()=>{for(const p of [build,join(build,'apps/api'),join(build,'apps/web'),join(build,'apps/api/prisma')]){need(await realpath(p)===p,'BUILD_PATH');need(!(await readdir(p)).some(n=>n==='.env'||n.startsWith('.env.local')||n.startsWith('prisma.config.')),'BUILD_ENV');}};
  await verifyBuildEnv();
  for(const p of [parent,source.root,capRoot,...roots])need(disjoint(build,p),'BUILD_OVERLAP');
  need(await portFree(target.port)&&await portFree(target.dbPort),'PORT');
  root=join(home,'Construction-ERP-Successor-Runtime-'+target.runId);rootId=await dir(root);
  for(const p of [app,checkout,build,parent,source.root,capRoot])need(disjoint(root,p),'ROOT_OVERLAP');
  const restoreParent=join(root,'restore'),cRoot=join(restoreParent,'m7-restore-'+target.runId),storage=Object.freeze(Object.fromEntries(kinds.map(k=>[k,join(cRoot,k)])));
  const priorAttempt=await read(root,'attempt-private.json'),priorResult=await read(root,'result-private.json');
  verifyPriorReceipts(priorAttempt,priorResult);
  const logPath=join(cRoot,'api.log'),logBytes=await privateBytes(logPath,1048576),logSha=sha(logBytes);let priorWindow;try{priorWindow=verifyPriorLog(logBytes.toString('utf8'),fixtures.fixture);}finally{logBytes.fill(0);}
  for(const n of ['continuation-attempt-private.json','continuation-baseline-private.json','continuation-result-private.json','continuation-proof-private.json','runtime-proof-private.json'])await absent(join(root,n));
  await absent(join(cRoot,'api-continuation.log'));
  const protectedC=[root,restoreParent,cRoot,join(cRoot,'pgdata'),join(cRoot,'pg-private'),...Object.values(storage)],cIds=await Promise.all(protectedC.map(p=>dir(p)));
  const buildPaths=[build,join(build,'apps/api/dist')],buildIds=await Promise.all(buildPaths.map(p=>dir(p,false))),buildSha256=hash(await inventory(join(build,'apps/api/dist'),{privateRoot:false}));await verifyCheckout();
  const candidateIdentity=await identity(build);
  const p=Object.freeze({root:cRoot,storage,database:name(target),role:role(target),sha:candidate,tree:candidateIdentity.tree,port:target.port});
  const stoppedContainer=await inspect(container(target)),pin={id:stoppedContainer.Id,sourceId:stoppedPins[0].pin.id,name:container(target),image:source.sourceImageId,runId:target.runId,data:join(cRoot,'pgdata'),credentials:join(cRoot,'pg-private'),adminRole:'m7_admin_'+target.runId};
  need(hex(pin.id)&&![source.sourceContainerId,...stoppedPins.map(s=>s.pin.id)].includes(pin.id),'C_CONTAINER_ALIAS');
  verifyM7TargetContainer(stoppedContainer,pin,{running:false});
  const oldTimes=[stoppedContainer.State.StartedAt,stoppedContainer.State.FinishedAt];need(oldTimes.every(t=>typeof t==='string'&&Number.isFinite(Date.parse(t)))&&Date.parse(oldTimes[0])<=priorWindow.started&&Date.parse(oldTimes[1])>=priorWindow.finished,'C_LIFECYCLE');
  const credentialDigest=hash(await inventory(pin.credentials));need(credentialDigest!==stoppedPins[0].credentialDigest&&credentialDigest!==stoppedPins[1].credentialDigest,'C_CREDENTIAL_ALIAS');
  same((await readdir(pin.credentials)).sort(),['admin-password','pgpass']);
  const passBytes=await privateBytes(join(pin.credentials,'pgpass'),4096),adminBytes=await privateBytes(join(pin.credentials,'admin-password'),4096);
  let rolePassword;try{rolePassword=readRolePassword(passBytes.toString('utf8'),adminBytes.toString('utf8'),p,pin.adminRole);}finally{passBytes.fill(0);adminBytes.fill(0);}
  const verifyCPaths=async()=>{same(await Promise.all(protectedC.map(p=>dir(p))),cIds);need(hash(await inventory(pin.credentials))===credentialDigest,'C_CREDENTIAL_DRIFT');same(await inv(cRoot),expected);};
  claim=Object.freeze({plan:p,verifyPaths:verifyCPaths});
  const priorGuard=guard;
  let lifecycle={running:false,startedAt:oldTimes[0],finishedAt:oldTimes[1]},continuationAttempt=null,continuationBaseline=null;
  verifyPrior=async()=>{await verifyCPaths();same(await read(root,'attempt-private.json'),priorAttempt);same(await read(root,'result-private.json'),priorResult);const b=await privateBytes(logPath,1048576);try{need(sha(b)===logSha,'PRIOR_LOG_DRIFT');}finally{b.fill(0);}same(await Promise.all(buildPaths.map(p=>dir(p,false))),buildIds);need(hash(await inventory(join(build,'apps/api/dist'),{privateRoot:false}))===buildSha256,'BUILD_DRIFT');const observed=await inspect(pin.id);verifyM7TargetContainer(observed,pin,{running:lifecycle.running});need(observed.State.StartedAt===lifecycle.startedAt&& (lifecycle.running||observed.State.FinishedAt===lifecycle.finishedAt),'C_LIFECYCLE_DRIFT');if(continuationAttempt)same(await read(root,'continuation-attempt-private.json'),continuationAttempt);if(continuationBaseline)same(await read(root,'continuation-baseline-private.json'),continuationBaseline);await absent(join(root,'runtime-proof-private.json'));};
  guard=async()=>{await priorGuard();await verifyPrior();return true;};
  await guard();const sourceAuth=await readSourceAuth(source.db,originalPin,state.full);await guard();
  const custodySha256=hash({container:pin.id,oldTimes,cIds,buildSha256,logSha,credentialDigest,priorAttempt,priorResult});
  const seal=async(n,v)=>{same(await dir(root),rootId);const f=await open(join(root,n),constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);try{await f.writeFile(JSON.stringify(v)+'\n');await f.sync();}finally{await f.close();}};
  continuationAttempt={planSha,statePin,target,custodySha256,automaticRetryAllowed:false};await seal('continuation-attempt-private.json',continuationAttempt);claimed=true;
  phase='START_EXISTING_C';
  let startedAt=null,startConfirmed=false,startAttempted=false,relay=null;
  const checkContainer=async running=>{await verifyCPaths();const o=await inspect(pin.id);verifyM7TargetContainer(o,pin,{running});if(running)need(startConfirmed&&startedAt===o.State.StartedAt,'C_RESTART');return o;};
  const closeC=async()=>{let failure;try{await relay?.close();}catch(e){failure=e;}try{
   const inspectVerified=async()=>{await verifyCPaths();const o=await inspect(pin.id);need(typeof o.State?.Running==='boolean','C_STOP_IDENTITY');verifyM7TargetContainer(o,pin,{running:o.State.Running});return o;};
   const closed=await closeExistingC({oldTimes,startAttempted,startedAt,inspectVerified,stop:()=>pod('stop','--time','10',pin.id)});
   lifecycle={running:false,startedAt:closed.StartedAt,finishedAt:closed.FinishedAt};need(await portFree(target.port)&&await portFree(target.dbPort),'C_PORT_CLEANUP');
  }catch(e){failure??=e;}if(failure)throw failure;};
  cluster={close:closeC};
  const checked=await checkContainer(false);same([checked.State.StartedAt,checked.State.FinishedAt],oldTimes);
  startAttempted=true;await pod('start',pin.id);const launched=await inspect(pin.id);verifyM7TargetContainer(launched,pin,{running:true});need(Date.parse(launched.State.StartedAt)>Date.parse(oldTimes[1]),'C_START_IDENTITY');startedAt=launched.State.StartedAt;startConfirmed=true;lifecycle={running:true,startedAt,finishedAt:null};
  let ready=false;for(let i=0;i<60;i++){await checkContainer(true);try{await pod('exec',pin.id,'pg_isready','-h','/var/run/postgresql','-U',pin.adminRole,'-d','postgres');ready=true;break;}catch{await sleep(1000);}}need(ready,'C_NOT_READY');
  const network=async()=>{await checkContainer(true);need(await pod('exec',pin.id,'/bin/busybox','ls','/sys/class/net')==='lo','C_NETWORK');need((await pod('exec',pin.id,'/bin/busybox','cat','/proc/net/route')).split('\n').slice(1).every(l=>!l.trim()||l.split(/\s+/)[0]==='lo'),'C_NETWORK');};
  await network();
  const sql=async(admin,query)=>JSON.parse(await pod('exec','--env','PGPASSFILE=/run/m7-private/pgpass',pin.id,'psql','-X','-qAt','-w','-v','ON_ERROR_STOP=1','-h','/var/run/postgresql','-U',admin?pin.adminRole:p.role,'-d',admin?'postgres':p.database,'-c','BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; '+query+'; COMMIT'));
  const inspectIdentity=async()=>{await network();const x=await sql(true,"SELECT json_build_object('cluster',system_identifier::text,'version',current_setting('server_version_num'),'oid',d.oid::text::bigint,'roleOid',r.oid::text::bigint,'database',d.datname,'role',r.rolname,'owner',pg_get_userbyid(d.datdba),'privileged',r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls OR NOT r.rolcanlogin OR EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid),'connect',d.datallowconn,'otherDatabases',(SELECT count(*) FROM pg_database WHERE datname NOT IN ('postgres','template0','template1','"+p.database+"')),'foreignRoles',(SELECT count(*) FROM pg_roles WHERE rolname IN ('proto_runtime','"+role(plan.targets[0])+"','"+role(plan.targets[1])+"'))) FROM pg_control_system() CROSS JOIN pg_database d CROSS JOIN pg_roles r WHERE d.datname='"+p.database+"' AND r.rolname='"+p.role+"'");need(x?.version==='170011'&&x.connect===true&&x.otherDatabases===0&&x.foreignRoles===0&&Number.isSafeInteger(x.roleOid)&&x.roleOid>0,'C_IDENTITY');const sessions=await sql(true,"SELECT coalesce(json_agg(json_build_object('pid',pid,'role',usename,'application',application_name,'backendStart',backend_start::text,'clientAddr',host(client_addr),'type',backend_type) ORDER BY pid),'[]') FROM pg_stat_activity WHERE datname='"+p.database+"'");const others=api?await api.verifyOwnedSessions(sessions):sessions.length;need(others===0,'C_SESSIONS');const t=await sql(false,"SELECT json_build_object('db',current_database(),'role',current_user,'ro',current_setting('transaction_read_only'),'iso',current_setting('transaction_isolation'))");same(t,{db:p.database,role:p.role,ro:'on',iso:'repeatable read'});return {...x,roleIsolated:true,canConnectSource:false,otherSessions:others};};
  const sourcePin=cap.source,c=await inspectIdentity();verifyRestoreDatabase(sourcePin,c,p,false);validateCloneIdentity(originalPin,sourcePin,b3.target,c);
  const inspectDb=async()=>{const x=await inspectIdentity();same(tuple(x),tuple(c));need(x.roleOid===c.roleOid,'C_ROLE_DRIFT');verifyRestoreDatabase(sourcePin,x,p,false);return x;};
  relay=await createM7LoopbackRelay({port:target.dbPort,openChild:async()=>{await network();return spawn(exe,['exec','-i',pin.id,'/bin/busybox','nc','127.0.0.1','5432'],{cwd:build,env:env(),stdio:['pipe','pipe','ignore'],shell:false});}});relay.enable();
  await inspectDb();
  const require=createRequire(join(build,'apps/api/package.json')),{PrismaClient,Prisma}=require('@prisma/client');need(Prisma.prismaVersion.client==='6.19.3','PRISMA');
  const url='postgresql://'+p.role+':'+rolePassword+'@127.0.0.1:'+target.dbPort+'/'+p.database+'?schema=public&connection_limit=1';
  const client=()=>new PrismaClient({datasources:{db:{url}},log:[]});
  const expectedTables=[...Object.keys(state.full.tables),'_prisma_migrations'].sort();
  phase='BASELINE';
  const db=client();let currentFull,sessionHashes;
  try{
    const full=await db.$transaction(async tx=>{await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
      const [i]=await tx.$queryRawUnsafe("SELECT current_database() AS db,current_user AS role,current_setting('transaction_read_only') AS ro,current_setting('transaction_isolation') AS iso,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid");same(i,{db:p.database,role:p.role,ro:'on',iso:'repeatable read',oid:String(c.oid)});
      const names=(await tx.$queryRawUnsafe("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).map(x=>x.tablename);same(names,expectedTables);
      const tables={};for(const n of names.filter(n=>n!=='_prisma_migrations')){need(/^[a-z_][a-z0-9_]*$/.test(n),'TABLE');const rows=await tx.$queryRawUnsafe("SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS hash FROM public.\""+n+"\" t LIMIT 10001");need(rows.length<=10000&&rows.every(x=>hex(x.hash)),'ROWS');tables[n]=rows.map(x=>x.hash).sort();}
      const m=await tx.$queryRawUnsafe("SELECT migration_name,checksum,finished_at IS NOT NULL AS finished,rolled_back_at IS NOT NULL AS rolled,encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS rowhash FROM \"_prisma_migrations\" t ORDER BY migration_name");need(m.length===191&&m.every(x=>x.finished&&!x.rolled&&hex(x.rowhash))&&hash(m.map(x=>x.rowhash))===cap.migrationRows,'MIGRATIONS');
      sessionHashes=await tx.$queryRawUnsafe("SELECT id::text AS id,encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS hash FROM user_sessions t");return {tables,history:m.map(({migration_name,checksum})=>({migration_name,checksum})),historicalMigrationRows:m.slice(0,184).map(x=>x.rowhash)};
    },{isolationLevel:'RepeatableRead',timeout:120000});currentFull=full;verifyPreservedFull(state.full,currentFull);
  }finally{await db.$disconnect();}
  const schema=await pod('exec','--env','PGPASSFILE=/run/m7-private/pgpass',pin.id,'pg_dump','-w','-h','/var/run/postgresql','-U',p.role,'-d',p.database,'--schema-only','--no-owner','--no-privileges');
  const catalog=JSON.parse(await pod('exec','--env','PGPASSFILE=/run/m7-private/pgpass',pin.id,'psql','-X','-qAt','-w','-v','ON_ERROR_STOP=1','-h','/var/run/postgresql','-U',p.role,'-d',p.database,'-c',"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SELECT coalesce(json_agg(json_build_object('name',c.conname,'table',t.relname,'type',c.contype,'validated',c.convalidated,'local',c.conislocal,'inherited',c.coninhcount,'noinherit',c.connoinherit,'definition',pg_get_constraintdef(c.oid,false)) ORDER BY c.conname),'[]') FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND c.conname IN ("+checkNames.map(n=>"'"+n+"'").join(',')+"); COMMIT"));
  verifyCloneSchema(schema,p.role,catalog,b3,schemaDefinitionDigest);same(await inv(p.root),expected);await guard();
  const readSnapshot=async()=>{const db=client();try{return await createM7PersistedSnapshotReader({db,target:c,expectedTables:expectedTables.map(n=>'public.'+n),verifyCustody:async()=>{await db.$disconnect();return {...await inspectDb(),readOnlyInspection:true};},readGrantsDigest:readM7GrantDigest,readSourceStateDigest:async()=>{await guard();return statePin;}})();}finally{await db.$disconnect();}};
  const baseline=await readSnapshot();
  priorProof=verifyPriorResidue({sealed:state.full,current:currentFull,sessionHashes,snapshot:baseline,sourceAuth,actors:fixtures.actors,window:priorWindow,verifyPersisted:verifyM7PersistedEvidence});
  await guard();await inspectDb();
  continuationBaseline={planSha,statePin,manifestSha256:b3.manifestSha256,custodySha256,target:c,buildSha256,priorProof,baselineSha256:hash(baseline),baseline};
  need(Buffer.byteLength(JSON.stringify(continuationBaseline)+'\n')<=1048576,'BASELINE_RECEIPT_SIZE');await seal('continuation-baseline-private.json',continuationBaseline);await guard();
  const keySha=hash(expected.hrkeys),captureShape={sha:candidate,tree:p.tree,sourceProcess:originalBinding.capture().sourceProcess,documentsSha:hash(expected.documents),uploadsSha:hash(expected.uploads)};
  const binding={capture:()=>captureShape,manifestSha:b3.manifestSha256};
  const preserve=createM7PreservationReader({sourceSnapshot:baseline,capture:captureShape,sourceStateSha:statePin,expectedKeySha:keySha,readSnapshot,readInventory:k=>inventory(p.storage[k])});
  api=createM7RestoredApi({claim,binding,application:build,buildSha256,dbPort:target.dbPort,mode:'correct',expectedKeySha:keySha,targetConnection:()=>url,inventory,checkout:identity,start:async({entry,application,environment,log})=>{need(log===logPath,'API_LOG_PATH');const f=await open(join(cRoot,'api-continuation.log'),constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);try{const child=spawn(process.execPath,[entry],{cwd:join(application,'apps/api'),env:environment,stdio:['ignore',f.fd,f.fd],shell:false});await new Promise((ok,no)=>{child.once('spawn',ok);child.once('error',no);});return child;}finally{await f.close();}}});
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
  await stopOwnedApiOnce(apiStopState,()=>api.stopOwnedApi(p,handle));await preserve.read();await guard();await inspectDb();
  sealProof={planSha,statePin,target:c,buildSha256,custodySha256,priorProof,baselineReceiptSha256:hash(continuationBaseline),sessionProof:proof.sessionProof,extra};
  result={status:'SUCCESSOR_RUNTIME_CONTINUATION_VERIFIED',priorRevokedSessionsVerified:4,priorIssuedBindingsAvailable:false,totalAdditionalRevokedSessions:8,candidate,planSha256:planSha,manifestSha256:b3.manifestSha256,applicationStartupVerified:true,scopedHttpAuthorizationVerified:true,authenticatedActors:4,newRevokedSessions:4,activeSessions:0,newDownloadAudits:1,...extra,originalPreserved:true,targetAPreserved:true,targetBPreserved:true,realPosting:false,newGrants:0,productionAuthorized:false};
 }catch(e){result={status:'SUCCESSOR_RUNTIME_CONTINUATION_BLOCKED',phase,reason:e?.code==='ERR_ASSERTION'?'ASSERTION_MISMATCH':/^[A-Z][A-Z0-9_]{2,100}$/.test(e?.message??'')?e.message:'PRIVATE_FAILURE',claimed,automaticRetryAllowed:false,productionAuthorized:false,...(priorProof?{priorRevokedSessionsVerified:priorProof.priorRevokedSessions,priorIssuedBindingsAvailable:false}:{}),...(phase==='HTTP'&&probeCodes?probeCodes:{})};}
 finally{if(launchAttempted)try{await stopOwnedApiOnce(apiStopState,()=>api.stopOwnedApi(claim.plan,handle));}catch{cleanup=true;}try{await cluster?.close();}catch{cleanup=true;}try{await guard?.();}catch{cleanup=true;}try{await source?.close();}catch{cleanup=true;}}
 if(cleanup)result={status:'SUCCESSOR_RUNTIME_CONTINUATION_BLOCKED',phase:'CLEANUP',claimed,automaticRetryAllowed:false,productionAuthorized:false};
 if(claimed)try{same(await dir(root),rootId);const write=async(n,v)=>{const f=await open(join(root,n),constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);try{await f.writeFile(JSON.stringify(v)+'\n');await f.sync();}finally{await f.close();}};if(!cleanup&&sealProof&&result.status==='SUCCESSOR_RUNTIME_CONTINUATION_VERIFIED')await write('continuation-proof-private.json',sealProof);await write('continuation-result-private.json',result);}catch{result={status:'SUCCESSOR_RUNTIME_CONTINUATION_BLOCKED',phase:'RECEIPT',claimed,automaticRetryAllowed:false,productionAuthorized:false};}
 return result;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){const r=await runContinuation(process.argv.slice(2));console.log(JSON.stringify(r));if(r.status!=='SUCCESSOR_RUNTIME_CONTINUATION_VERIFIED')process.exitCode=1;}
