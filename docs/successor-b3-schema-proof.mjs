// B3 schema-only evidence supplement. Never create, restore, migrate or overwrite a retained target.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {lstat,realpath} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {plan,planSha,candidate,appSha} from './successor-phase-b1-upgrade.mjs';
const exec=promisify(execFile);
const sha=b=>createHash('sha256').update(b).digest('hex'),hash=v=>sha(JSON.stringify(v));
const need=(x,c)=>{if(!x)throw Error(c);};
const same=(a,b)=>assert.deepEqual(a,b);
const kinds=['documents','uploads','hrkeys'], A=plan.targets[0],B=plan.targets[1];
import {verifyB1,statePin,confirmation as b1Confirmation} from './successor-phase-b3-recovery.mjs';
export const confirmation='INSPECT EXISTING B3 CHECK DEFINITIONS READ ONLY '+planSha+' '+statePin;
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const env=()=>Object.fromEntries(['PATH','HOME','USER','LOGNAME','TMPDIR','LANG','LC_ALL','XDG_RUNTIME_DIR'].filter(k=>typeof process.env[k]==='string').map(k=>[k,process.env[k]]));
const name=t=>'m7_restore_'+t.runId,role=t=>'m7_restore_role_'+t.runId,admin=t=>'m7_admin_'+t.runId,container=t=>'erp-m7-'+t.runId;
const tuple=s=>[s.cluster,s.oid,s.database,s.role];
async function absent(p){try{await lstat(p);throw Error('EXISTS');}catch(e){need(e.code==='ENOENT','EXISTS');}}
async function dir(p){const s=await lstat(p);need(s.isDirectory()&&s.uid===process.getuid()&&!(s.mode&0o077)&&await realpath(p)===p,'DIR');return [s.dev,s.ino,s.uid,s.mode];}
async function free(port){try{await exec('/usr/sbin/lsof',['-nP','-iTCP:'+port,'-sTCP:LISTEN','-t'],{env:env(),timeout:10000});throw Error('PORT');}catch(e){need(e.code===1&&!e.killed&&!e.signal&&!e.stdout&&!e.stderr,'PORT');}}
import {isDeepStrictEqual} from 'node:util';
export const names=Object.freeze(['gl_accounts_account_type_check','gl_journal_lines_side_check','hr_actual_overtime_evidence_check','hr_attendance_revisions_values','hr_work_request_days_check','hr_work_request_revisions_operation_check','hr_work_requests_kind_check']);
export const manifestPin='a1d84c8abda4f6e40b3a9ff18e23b0902bcd0509b28863b2fe50edff7df60f47';
const tables=Object.freeze(['gl_accounts','gl_journal_lines','hr_actual_overtime_evidence','hr_attendance_revisions','hr_work_request_days','hr_work_request_revisions','hr_work_requests']);
// Extract only the seven exact CHECK lines, never dump arbitrary DDL. Replacing
// the lines is a localization proof, NOT a proof of semantic equivalence.
export function localizeChecks(a,b,ownerB,sealedDigest,digest){
 const lines=x=>x.replace(/\r\n/g,'\n').split('\n');
 const left=lines(a),right=lines(b);
 const extract=(ls,n)=>{const prefix='    CONSTRAINT '+n+' CHECK (';const hits=ls.filter(l=>l.startsWith(prefix));need(hits.length===1,'CHECK_CENSUS');const l=hits[0];need(l.length<=8192&&/^[\x20-\x7e]+$/.test(l)&&!l.includes(';')&&!l.includes('--')&&!l.includes('/*'),'CHECK_LINE');return l;};
 const pairs=names.map(n=>({name:n,source:extract(left,n),restored:extract(right,n)}));
 need(pairs.every(p=>p.source!==p.restored),'CHECK_DIFF_SCOPE');
 const map=new Map(pairs.map(p=>[p.restored,p.source]));
 const patched=right.map(l=>map.get(l)??l).join('\n');
 need(digest(patched,ownerB)===sealedDigest,'OTHER_SCHEMA_DIFFERENCE');
 return pairs;
}
export function checkCatalog(rows){
 need(Array.isArray(rows)&&rows.length===names.length,'CATALOG_COUNT');
 for(const [i,r] of rows.entries())need(r.name===names[i]&&r.table===tables[i]&&r.type==='c'&&r.validated===true&&r.local===true&&r.inherited===0&&r.noinherit===false,'CATALOG_CHECK');
 return rows;
}
export function verifyBlockedReceipt(r){
 need(r?.status==='SUCCESSOR_PHASE_B3_BLOCKED'&&r.phase==='COMPARE'&&r.reason==='ASSERTION_MISMATCH'&&r.claimed===true&&r.automaticRetryAllowed===false&&r.productionAuthorized===false,'BLOCKED_RECEIPT');
}
// Cleanup is permitted only after a confirmed successful start, never merely an attempted start.
// The caller independently verifies the pinned container configuration and local custody.
export function cleanupStartedAt(o,c){
 need(o.startConfirmed===true&&c?.Id===o.pin.id&&c.State?.Running===true,'STOP_IDENTITY');
 const stamp=c.State.StartedAt;
 need(typeof stamp==='string'&&Number.isFinite(Date.parse(stamp))&&Date.parse(stamp)>Date.parse(o.initialStarted),'STOP_IDENTITY');
 if(o.startedAt)need(stamp===o.startedAt,'STOP_IDENTITY');
 return stamp;
}
export async function runSchemaProof(args){
 let source,result,phase='INPUT',cleanup=false,guard,stop;
 const owned=[];
 try{
  need(process.platform==='darwin'&&process.getuid()>0&&process.versions.node==='24.21.0'&&args.length===3&&!Object.keys(process.env).some(k=>/^(NODE_OPTIONS|NODE_PATH|NODE_TLS_REJECT_UNAUTHORIZED|DOCUMENT_MAX_FILE_BYTES|DOCUMENT_ALLOWED_MIME_TYPES|PRISMA_.*)$/.test(k)),'MAC');
  const [appArg,checkoutArg,token]=args;need(token===confirmation,'CONFIRMATION');
  const app=await realpath(appArg),checkout=await realpath(checkoutArg),home=await realpath(homedir());
  need(app===resolve(appArg)&&checkout===resolve(checkoutArg)&&app!==checkout,'PATH');
  const git=async(p,...a)=>(await exec('git',a,{cwd:p,env:env(),timeout:30000,maxBuffer:16777216})).stdout.trim();
  const verifyCheckout=async()=>{need(await git(app,'rev-parse','HEAD')===appSha&&await git(checkout,'rev-parse','HEAD')===candidate&&!(await git(app,'status','--porcelain','--untracked-files=normal'))&&!(await git(checkout,'status','--porcelain','--untracked-files=normal')),'CHECKOUT');};
  await verifyCheckout();
  const load=n=>import(pathToFileURL(join(checkout,'deploy/uat',n)).href);
  const [{readM7PrivateTerminalReceipt},{createM7NativeCaptureContext,schemaDefinitionDigest},{bindM7Capture},{verifyM7PairedManifest},{createM7CaptureObserver},{verifyM7TargetContainer},{inventory},{normalizeInventory}]=await Promise.all(['m7-terminal-source.mjs','m7-source-capture-adapter.mjs','m7-capture-contract.mjs','m7-paired-backup.mjs','m7-target-database.mjs','m7-target-cluster.mjs','m6-runtime-evidence.mjs','m6-backup-receipts.mjs'].map(load));
  phase='B1_CUSTODY';
  const parent=join(home,plan.rootName),aRoot=join(parent,'m7-restore-'+A.runId),aStorage=Object.fromEntries(kinds.map(k=>[k,join(aRoot,k)]));
  const parentId=await dir(parent),aRootId=await dir(aRoot);
  const b1=await readM7PrivateTerminalReceipt(join(parent,'result-private.json')),state=await readM7PrivateTerminalReceipt(join(parent,'upgraded-state-private.json'));
  verifyB1(b1,state,b1Confirmation);
  const pinA={cluster:state.target[0],oid:state.target[1],database:state.target[2],role:state.target[3]};
  const prior=join(home,'Construction-ERP-M7-Recovery-0615e1cd86a2-recovery-c427fae0c0ca');
  const capture=await readM7PrivateTerminalReceipt(join(prior,'capture-private.json'));need(capture.manifestArgs.manifestSha256===plan.manifest&&capture.witnessSha256===plan.witness,'ORIGINAL_CAPTURE');
  const binding=await bindM7Capture({...capture,verifyManifest:verifyM7PairedManifest});
  source=await createM7NativeCaptureContext({application:app});const observe=createM7CaptureObserver({binding,source}),original=await observe();
  const verifyOriginal=async()=>{same(await observe(),original);await verifyCheckout();return true;};
  need(original.sourceDatabase.cluster!==pinA.cluster,'SOURCE_ALIAS');
  for(const k of kinds)same(state.storageDigests[k],binding.capture()[k+'Sha']);
  const exe=await realpath((await exec('/usr/bin/which',['podman'],{env:env(),timeout:10000})).stdout.trim());
  const pod=async(...a)=>(await exec(exe,a,{cwd:app,env:env(),timeout:120000,maxBuffer:33554432})).stdout.trim();
  const inspect=async id=>{const x=JSON.parse(await pod('inspect',id));need(x.length===1,'CONTAINER');return x[0];};

  phase='BLOCKED_CUSTODY';
  const root=join(parent,'phase-b3'),capRoot=join(root,'capture'),bRoot=join(root,'restore','m7-restore-'+B.runId);
  const read=n=>readM7PrivateTerminalReceipt(join(root,n));
  const blocked=await read('result-private.json'),attempt=await read('attempt-private.json'),cap=await read('capture-private.json');
  verifyBlockedReceipt(blocked);
  need(attempt.planSha===planSha&&attempt.statePin===statePin&&attempt.automaticRetryAllowed===false&&hex(attempt.source),'ATTEMPT');
  need(cap.statePin===statePin&&cap.manifest.root===capRoot&&cap.manifest.manifestSha256===manifestPin&&cap.manifest.evidence.applicationSha===candidate&&hex(cap.schema)&&hex(cap.migrationRows)&&hex(cap.manifest.evidence.beforeStateSha256)&&cap.manifest.evidence.beforeStateSha256===cap.manifest.evidence.afterStateSha256,'CAPTURE');
  need(isDeepStrictEqual(cap.source,pinA),'CAPTURE_SOURCE_PIN');await absent(join(root,'restored-state-private.json'));need(await verifyM7PairedManifest(cap.manifest)===true,'MANIFEST');
  const protectedPaths=[parent,aRoot,root,capRoot,bRoot,join(root,'restore')],protectedIds=await Promise.all(protectedPaths.map(dir));
  const storage=async paths=>Object.fromEntries(await Promise.all(kinds.map(async k=>[k,normalizeInventory(await inventory(paths[k]),false)])));
  const bStorage=Object.fromEntries(kinds.map(k=>[k,join(bRoot,k)]));
  const invA=await storage(aStorage);same(invA,cap.manifest.expectedInventories);for(const k of kinds)same(hash(invA[k]),state.storageDigests[k]);
  const invB=await storage(bStorage);
  for(const p of [A.port,A.dbPort,B.port,B.dbPort])await free(p);
  for(const [t,p,paths,inv] of [[A,aRoot,aStorage,invA],[B,bRoot,bStorage,invB]]){
    const c=await inspect(container(t));need(hex(c.Id)&&c.Id!==source.sourceContainerId&&!owned.some(x=>x.pin.id===c.Id),'CONTAINER_ALIAS');
    if(t===A)need(c.Id===attempt.source,'A_PIN');
    const data=join(p,'pgdata'),credentials=join(p,'pg-private'),dirs=[p,data,credentials,...Object.values(paths)];
    const pin={id:c.Id,sourceId:source.sourceContainerId,name:container(t),image:source.sourceImageId,runId:t.runId,data,credentials,adminRole:admin(t)};
    verifyM7TargetContainer(c,pin,{running:false});
    owned.push({t,paths,inv,pin,dirs,ids:await Promise.all(dirs.map(dir)),credentialHash:hash(await inventory(credentials)),initialStarted:c.State.StartedAt,initialFinished:c.State.FinishedAt,running:false,started:false,startConfirmed:false,finished:false});
  }
  need(owned[0].credentialHash!==owned[1].credentialHash,'CREDENTIAL_ALIAS');
  const checkCustody=async o=>{same(await Promise.all(o.dirs.map(dir)),o.ids);same(hash(await inventory(o.pin.credentials)),o.credentialHash);same(await storage(o.paths),o.inv);};
  const check=async(o,running)=>{
    await checkCustody(o);
    const c=await inspect(o.pin.id);verifyM7TargetContainer(c,o.pin,{running});
    if(!o.started)same([c.State.StartedAt,c.State.FinishedAt],[o.initialStarted,o.initialFinished]);
    if(running){need(!o.startedAt||c.State.StartedAt===o.startedAt,'RESTART');o.startedAt=c.State.StartedAt;}
    if(o.finished){same(c.State.StartedAt,o.startedAt);need(c.State.FinishedAt===o.finishedAt,'RESTART');}
    return c;
  };
  guard=async()=>{await verifyOriginal();same(await Promise.all(protectedPaths.map(dir)),protectedIds);same(await read('result-private.json'),blocked);same(await read('attempt-private.json'),attempt);same(await read('capture-private.json'),cap);same(await readM7PrivateTerminalReceipt(join(parent,'result-private.json')),b1);same(await readM7PrivateTerminalReceipt(join(parent,'upgraded-state-private.json')),state);need(await verifyM7PairedManifest(cap.manifest)===true,'MANIFEST_DRIFT');await absent(join(root,'restored-state-private.json'));for(const o of owned)await check(o,o.running);return true;};
  stop=async o=>{if(!o.started||o.finished)return;const c=await inspect(o.pin.id);if(c.State.Running){await checkCustody(o);verifyM7TargetContainer(c,o.pin,{running:true});o.startedAt=cleanupStartedAt(o,c);await pod('stop','--time','10',o.pin.id);}const stopped=await inspect(o.pin.id);verifyM7TargetContainer(stopped,o.pin,{running:false});if(o.startedAt)need(stopped.State.StartedAt===o.startedAt,'STOP_IDENTITY');else if(!o.startConfirmed)same([stopped.State.StartedAt,stopped.State.FinishedAt],[o.initialStarted,o.initialFinished]);else need(Date.parse(stopped.State.StartedAt)>Date.parse(o.initialStarted),'STOP_IDENTITY');o.startedAt=stopped.State.StartedAt;o.running=false;o.finished=true;o.finishedAt=stopped.State.FinishedAt;await check(o,false);};
  const start=async o=>{await guard();await check(o,false);o.started=true;await pod('start',o.pin.id);o.startConfirmed=true;o.running=true;const launched=await inspect(o.pin.id);verifyM7TargetContainer(launched,o.pin,{running:true});o.startedAt=cleanupStartedAt(o,launched);let ready=false;for(let i=0;i<60;i++){await check(o,true);try{await pod('exec',o.pin.id,'pg_isready','-h','/var/run/postgresql','-U',admin(o.t),'-d','postgres');ready=true;break;}catch{await sleep(1000);}}need(ready,'NOT_READY');need(await pod('exec',o.pin.id,'/bin/busybox','ls','/sys/class/net')==='lo','NETWORK');const routes=await pod('exec',o.pin.id,'/bin/busybox','cat','/proc/net/route');need(routes.split('\n').slice(1).every(l=>!l.trim()||l.split(/\s+/)[0]==='lo'),'NETWORK_ROUTE');};
  await guard();
  const readSql=async(id,t,sql,asAdmin=false)=>{const out=await pod('exec','--env','PGPASSFILE=/run/m7-private/pgpass',id,'psql','-X','-qAt','-w','-v','ON_ERROR_STOP=1','-h','/var/run/postgresql','-U',asAdmin?admin(t):role(t),'-d',asAdmin?'postgres':name(t),'-c','BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; '+sql+'; COMMIT');return JSON.parse(out);};
  const dbIdentity=async(id,t)=>{const x=await readSql(id,t,"SELECT json_build_object('cluster',system_identifier::text,'version',current_setting('server_version_num'),'oid',(SELECT oid::text::bigint FROM pg_database WHERE datname='"+name(t)+"'),'role',(SELECT rolname FROM pg_roles WHERE rolname='"+role(t)+"'),'database','"+name(t)+"','sessions',(SELECT count(*) FROM pg_stat_activity WHERE datname='"+name(t)+"'),'sourceRoleSafe',(SELECT NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolcanlogin OR EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=pg_roles.oid OR m.roleid=pg_roles.oid)) FROM pg_roles WHERE rolname='"+role(t)+"')) FROM pg_control_system()",true);need(x.version==='170011'&&x.sessions===0&&x.sourceRoleSafe===true&&x.role===role(t)&&x.database===name(t),'DB_IDENTITY');return {cluster:x.cluster,oid:x.oid,database:x.database,role:x.role};};

  const collect=async(o,pin)=>{
    await start(o);
    try{
      const identity=await dbIdentity(o.pin.id,o.t);
      need(identity.cluster!==original.sourceDatabase.cluster&&identity.database===name(o.t)&&identity.role===role(o.t)&&Number.isSafeInteger(identity.oid)&&identity.oid>0,'DB_CUSTODY');
      if(pin)need(isDeepStrictEqual(tuple(identity),tuple(pin)),'A_DB_PIN');
      const expected=await readSql(o.pin.id,o.t,"SELECT json_build_object('owner',(SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='"+name(o.t)+"'),'foreignDatabases',(SELECT count(*) FROM pg_database WHERE datname IN ('m6_successor_rehearsal','"+name(o.t===A?B:A)+"')),'foreignRoles',(SELECT count(*) FROM pg_roles WHERE rolname IN ('proto_runtime','"+role(o.t===A?B:A)+"')))",true);
      need(expected.owner===role(o.t)&&expected.foreignDatabases===0&&expected.foreignRoles===0,'DB_OWNER_ISOLATION');
      const conn=await readSql(o.pin.id,o.t,"SELECT json_build_object('db',current_database(),'role',current_user,'ro',current_setting('transaction_read_only'),'iso',current_setting('transaction_isolation'),'oid',(SELECT oid::text::bigint FROM pg_database WHERE datname=current_database()))");
      need(isDeepStrictEqual(conn,{db:identity.database,role:identity.role,ro:'on',iso:'repeatable read',oid:identity.oid}),'READ_ONLY_CONNECTION');
      const catalog=checkCatalog(await readSql(o.pin.id,o.t,"SELECT coalesce(json_agg(json_build_object('name',c.conname,'table',t.relname,'type',c.contype,'validated',c.convalidated,'local',c.conislocal,'inherited',c.coninhcount,'noinherit',c.connoinherit) ORDER BY c.conname),'[]') FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND c.conname IN ("+names.map(n=>"'"+n+"'").join(',')+")"));
      const schema=await pod('exec','--env','PGPASSFILE=/run/m7-private/pgpass',o.pin.id,'pg_dump','-w','-h','/var/run/postgresql','-U',role(o.t),'-d',name(o.t),'--schema-only','--no-owner','--no-privileges');
      const sessions=await readSql(o.pin.id,o.t,'SELECT count(*) FROM user_sessions WHERE revoked_at IS NULL AND expires_at>CURRENT_TIMESTAMP');
      need(sessions===0&&isDeepStrictEqual(tuple(await dbIdentity(o.pin.id,o.t)),tuple(identity)),'QUIESCENCE');
      await guard();return {identity,catalog,schema,digest:schemaDefinitionDigest(schema,role(o.t))};
    }finally{await stop(o);}
  };
  phase='SCHEMA_A';const a=await collect(owned[0],pinA);need(a.digest===cap.schema,'A_SCHEMA_PIN');
  phase='SCHEMA_B';const b=await collect(owned[1],null);need(a.identity.cluster!==b.identity.cluster&&a.identity.database!==b.identity.database&&a.identity.role!==b.identity.role,'DB_ALIAS');
  same(a.catalog,b.catalog);
  const pairs=localizeChecks(a.schema,b.schema,role(B),a.digest,schemaDefinitionDigest);
  await guard();
  result={status:'SUCCESSOR_B3_CHECK_DEFINITIONS_CAPTURED',phase:'COMPLETE',planSha256:planSha,candidate,manifestSha256:manifestPin,sourceSchemaSha256:a.digest,restoredSchemaSha256:b.digest,exactSevenLineLocalization:true,catalogMetadataMatches:true,sourceSchemaPinned:true,pairs,semanticEquivalenceVerified:false,actualRestoreVerified:false,diagnosticOnly:true,productionAuthorized:false};
 }catch(e){result={status:'SUCCESSOR_B3_SCHEMA_PROOF_BLOCKED',phase,reason:e?.code==='ERR_ASSERTION'?'ASSERTION_MISMATCH':/^[A-Z][A-Z0-9_]{2,100}$/.test(e?.message??'')?e.message:'PRIVATE_FAILURE',diagnosticOnly:true,productionAuthorized:false};}
 finally{for(const o of owned.slice().reverse())if(o.started&&!o.finished)try{await stop(o);}catch{cleanup=true;}try{await guard?.();}catch{cleanup=true;}try{await source?.close();}catch{cleanup=true;}}
 if(cleanup)result={status:'SUCCESSOR_B3_SCHEMA_PROOF_BLOCKED',phase:'CLEANUP',diagnosticOnly:true,productionAuthorized:false};
 return result;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){const r=await runSchemaProof(process.argv.slice(2));console.log(JSON.stringify(r));if(r.status!=='SUCCESSOR_B3_CHECK_DEFINITIONS_CAPTURED')process.exitCode=1;}
