// Final B3 certification of existing targets only; derived from reviewed #478 diagnostic.
// Never create, restore, migrate or overwrite retained targets or prior receipts.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {lstat,realpath,open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join,resolve,relative,isAbsolute} from 'node:path';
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
import {names as checkNames,checkCatalog,manifestPin} from './successor-b3-schema-proof.mjs';
import {verifySchema,sourcePin,restoredPin} from './successor-b3-final-checks.mjs';
export const confirmation='CERTIFY EXISTING B3 TARGETS READ ONLY '+planSha+' '+statePin;
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const env=()=>Object.fromEntries(['PATH','HOME','USER','LOGNAME','TMPDIR','LANG','LC_ALL','XDG_RUNTIME_DIR'].filter(k=>typeof process.env[k]==='string').map(k=>[k,process.env[k]]));
const name=t=>'m7_restore_'+t.runId,role=t=>'m7_restore_role_'+t.runId,admin=t=>'m7_admin_'+t.runId,container=t=>'erp-m7-'+t.runId;
const inside=(a,b)=>{const r=relative(a,b);return r!==''&&!isAbsolute(r)&&r!=='..'&&!r.startsWith('../');};
const tuple=s=>[s.cluster,s.oid,s.database,s.role];
async function absent(p){try{await lstat(p);throw Error('EXISTS');}catch(e){need(e.code==='ENOENT','EXISTS');}}
async function dir(p){const s=await lstat(p);need(s.isDirectory()&&s.uid===process.getuid()&&!(s.mode&0o077)&&await realpath(p)===p,'DIR');return [s.dev,s.ino,s.uid,s.mode];}
async function free(port){try{await exec('/usr/sbin/lsof',['-nP','-iTCP:'+port,'-sTCP:LISTEN','-t'],{env:env(),timeout:10000});throw Error('PORT');}catch(e){need(e.code===1&&!e.killed&&!e.signal&&!e.stdout&&!e.stderr,'PORT');}}
async function privateBytes(p,max){const s=await lstat(p);need(s.isFile()&&s.uid===process.getuid()&&s.nlink===1&&!(s.mode&0o077)&&s.size>0&&s.size<=max&&await realpath(p)===p,'PRIVATE_FILE');const f=await open(p,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);try{const stat=x=>[x.dev,x.ino,x.size,x.mtimeMs,x.ctimeMs,x.uid,x.mode,x.nlink];same(stat(await f.stat()),stat(s));const bytes=await f.readFile();same(stat(await f.stat()),stat(s));same(stat(await lstat(p)),stat(s));return bytes;}finally{await f.close();}}

import {isDeepStrictEqual} from 'node:util';
export function compareSnapshots(a,b){
 const matches={businessRows:isDeepStrictEqual(a.full.tables,b.full.tables),migrationHistory:isDeepStrictEqual(a.full.history,b.full.history),historicalMigrationRows:isDeepStrictEqual(a.full.historicalMigrationRows,b.full.historicalMigrationRows),allMigrationRows:isDeepStrictEqual(a.migrationRows,b.migrationRows),schema:a.schema===b.schema,storage:isDeepStrictEqual(a.storage,b.storage),documents:isDeepStrictEqual(a.documents,b.documents),quiescence:a.sessions===0&&b.sessions===0,distinctDatabase:a.database.cluster!==b.database.cluster&&a.database.database!==b.database.database&&a.database.role!==b.database.role};
 return {matches,mismatchDomains:Object.keys(matches).filter(k=>!matches[k])};
}
// Only counts and safe SQL identifier names; never return schema SQL, data, paths or credentials.
export function schemaDifference(a,b,ownerA,ownerB){
 const lines=(text,owner)=>text.replace(/\r\n/g,'\n').trim().split('\n').map(l=>l.startsWith('\\restrict ')?'\\restrict FIXED':l.startsWith('\\unrestrict ')?'\\unrestrict FIXED':l.startsWith('-- Name: ')&&l.endsWith('; Owner: '+owner)?l.slice(0,-owner.length)+'OWNER':l);
 const left=lines(a,ownerA),right=lines(b,ownerB),counts=x=>{const m=new Map();for(const l of x)m.set(l,(m.get(l)??0)+1);return m;};
 const diff=(x,y)=>{const other=counts(y),out=[];for(const l of x){const n=other.get(l)??0;if(n>0)other.set(l,n-1);else out.push(l);}return out;};
 const removed=diff(left,right),added=diff(right,left);
 const id=l=>l.trim().match(/^CONSTRAINT ([a-z_][a-z0-9_]{0,62}) CHECK \(/)?.[1];
 const checks=x=>[...new Set(x.map(id).filter(Boolean))].sort();
 return {removedLineCount:removed.length,addedLineCount:added.length,changedCheckConstraints:[...new Set([...checks(removed),...checks(added)])].sort().slice(0,50),onlyNamedCheckLines:removed.length>0&&added.length>0&&[...removed,...added].every(l=>Boolean(id(l))),orderOnly:removed.length===0&&added.length===0&&!isDeepStrictEqual(left,right)};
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
export async function runFinalVerification(args){
 let source,result,phase='INPUT',cleanup=false,guard,stop,finalReceipt,finalPath,checkReceiptCustody;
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
  finalPath=join(root,'final-verification-private.json');await absent(finalPath);
  const blocked=await read('result-private.json'),attempt=await read('attempt-private.json'),cap=await read('capture-private.json');
  verifyBlockedReceipt(blocked);
  need(attempt.planSha===planSha&&attempt.statePin===statePin&&attempt.automaticRetryAllowed===false&&hex(attempt.source),'ATTEMPT');
  need(cap.statePin===statePin&&cap.manifest.root===capRoot&&cap.manifest.manifestSha256===manifestPin&&cap.manifest.evidence.applicationSha===candidate&&cap.schema===sourcePin&&hex(cap.migrationRows)&&hex(cap.manifest.evidence.beforeStateSha256)&&cap.manifest.evidence.beforeStateSha256===cap.manifest.evidence.afterStateSha256,'CAPTURE');
  need(isDeepStrictEqual(cap.source,pinA),'CAPTURE_SOURCE_PIN');await absent(join(root,'restored-state-private.json'));need(await verifyM7PairedManifest(cap.manifest)===true,'MANIFEST');
  const protectedPaths=[parent,aRoot,root,capRoot,bRoot,join(root,'restore')],protectedIds=await Promise.all(protectedPaths.map(dir));
  checkReceiptCustody=async()=>{same(await Promise.all(protectedPaths.map(dir)),protectedIds);same(await read('result-private.json'),blocked);same(await read('attempt-private.json'),attempt);same(await read('capture-private.json'),cap);await absent(finalPath);};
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
  guard=async()=>{await verifyOriginal();same(await Promise.all(protectedPaths.map(dir)),protectedIds);same(await read('result-private.json'),blocked);same(await read('attempt-private.json'),attempt);same(await read('capture-private.json'),cap);same(await readM7PrivateTerminalReceipt(join(parent,'result-private.json')),b1);same(await readM7PrivateTerminalReceipt(join(parent,'upgraded-state-private.json')),state);need(await verifyM7PairedManifest(cap.manifest)===true,'MANIFEST_DRIFT');await absent(join(root,'restored-state-private.json'));await absent(finalPath);for(const o of owned)await check(o,o.running);return true;};
  stop=async o=>{if(!o.started||o.finished)return;const c=await inspect(o.pin.id);if(c.State.Running){await checkCustody(o);verifyM7TargetContainer(c,o.pin,{running:true});o.startedAt=cleanupStartedAt(o,c);await pod('stop','--time','10',o.pin.id);}const stopped=await inspect(o.pin.id);verifyM7TargetContainer(stopped,o.pin,{running:false});if(o.startedAt)need(stopped.State.StartedAt===o.startedAt,'STOP_IDENTITY');else if(!o.startConfirmed)same([stopped.State.StartedAt,stopped.State.FinishedAt],[o.initialStarted,o.initialFinished]);else need(Date.parse(stopped.State.StartedAt)>Date.parse(o.initialStarted),'STOP_IDENTITY');o.startedAt=stopped.State.StartedAt;o.running=false;o.finished=true;o.finishedAt=stopped.State.FinishedAt;await check(o,false);};
  const start=async o=>{await guard();await check(o,false);o.started=true;await pod('start',o.pin.id);o.startConfirmed=true;o.running=true;const launched=await inspect(o.pin.id);verifyM7TargetContainer(launched,o.pin,{running:true});o.startedAt=cleanupStartedAt(o,launched);let ready=false;for(let i=0;i<60;i++){await check(o,true);try{await pod('exec',o.pin.id,'pg_isready','-h','/var/run/postgresql','-U',admin(o.t),'-d','postgres');ready=true;break;}catch{await sleep(1000);}}need(ready,'NOT_READY');need(await pod('exec',o.pin.id,'/bin/busybox','ls','/sys/class/net')==='lo','NETWORK');const routes=await pod('exec',o.pin.id,'/bin/busybox','cat','/proc/net/route');need(routes.split('\n').slice(1).every(l=>!l.trim()||l.split(/\s+/)[0]==='lo'),'NETWORK_ROUTE');};
  await guard();
  const readSql=async(id,t,sql,asAdmin=false)=>{const out=await pod('exec','--env','PGPASSFILE=/run/m7-private/pgpass',id,'psql','-X','-qAt','-w','-v','ON_ERROR_STOP=1','-h','/var/run/postgresql','-U',asAdmin?admin(t):role(t),'-d',asAdmin?'postgres':name(t),'-c','BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; '+sql+'; COMMIT');return JSON.parse(out);};
  const dbIdentity=async(id,t)=>{const x=await readSql(id,t,"SELECT json_build_object('cluster',system_identifier::text,'version',current_setting('server_version_num'),'oid',(SELECT oid::text::bigint FROM pg_database WHERE datname='"+name(t)+"'),'role',(SELECT rolname FROM pg_roles WHERE rolname='"+role(t)+"'),'database','"+name(t)+"','sessions',(SELECT count(*) FROM pg_stat_activity WHERE datname='"+name(t)+"'),'sourceRoleSafe',(SELECT NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolcanlogin OR EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=pg_roles.oid OR m.roleid=pg_roles.oid)) FROM pg_roles WHERE rolname='"+role(t)+"')) FROM pg_control_system()",true);need(x.version==='170011'&&x.sessions===0&&x.sourceRoleSafe===true&&x.role===role(t)&&x.database===name(t),'DB_IDENTITY');return {cluster:x.cluster,oid:x.oid,database:x.database,role:x.role};};
  const require=createRequire(join(app,'apps/api/package.json'));
  for(const p of ['apps/api/src/hr/hr-private-crypto.ts','apps/api/src/hr/hr-private-attachment-codec.ts','apps/api/src/documents/document-policy.service.ts'])same(await git(app,'show',appSha+':'+p),await git(checkout,'show',candidate+':'+p));
  const {HrPrivateCrypto}=require('./dist/hr/hr-private-crypto.js'),{openHrPrivateAttachment}=require('./dist/hr/hr-private-attachment-codec.js'),{DocumentPolicyService}=require('./dist/documents/document-policy.service.js');
  const docs=async(id,t,paths,inv)=>{
    const rows=await readSql(id,t,"SELECT coalesce(json_agg(json_build_object('id',d.id,'key',d.storage_key,'size',d.file_size_bytes,'checksum',d.checksum,'attachment',CASE WHEN a.id IS NULL THEN NULL ELSE json_build_object('id',a.id,'companyId',a.company_id,'employeeId',a.employee_id,'version',a.version,'metadata',a.encrypted_metadata) END) ORDER BY d.id),'[]') FROM documents d LEFT JOIN hr_document_attachments a ON a.document_id=d.id WHERE d.storage_provider='LOCAL'");
    need(Array.isArray(rows)&&rows.length>0&&rows.length<=10000,'DOCS');const entries=new Map(inv.documents.map(x=>[x[0],x]));const keyBytes=await privateBytes(join(paths.hrkeys,'keyring.json'),4096);
    let keyring;try{keyring=JSON.parse(keyBytes.toString('utf8'));}finally{keyBytes.fill(0);}need(Object.hasOwn(keyring,'proto1'),'KEYRING');
    const crypto=new HrPrivateCrypto(()=>({HR_PRIVATE_KEYS:JSON.stringify(keyring),HR_PRIVATE_ACTIVE_KEY_ID:'proto1'})),policy=new DocumentPolicyService();
    let decrypted=0;const proof=[];
    for(const d of rows){need(typeof d.key==='string'&&inside(paths.documents,resolve(paths.documents,d.key))&&entries.has(d.key),'DOC_PATH');const entry=entries.get(d.key);need(entry[1]===d.size&&hex(d.checksum)&&entry[2]===d.checksum,'DOC_BYTES');let plain=null;if(d.attachment){const a=d.attachment,cipher=await privateBytes(join(paths.documents,d.key),16777216);let opened;try{need(sha(cipher)===d.checksum,'CIPHER');opened=openHrPrivateAttachment(crypto,policy,{companyId:a.companyId,employeeId:a.employeeId,recordId:a.id,version:a.version},cipher,a.metadata);plain=sha(opened.bytes);decrypted++;}finally{cipher.fill(0);opened?.bytes.fill(0);}}proof.push([d.id,d.checksum,plain]);}
    need(decrypted>0,'HR_DECRYPT');return {count:rows.length,decrypted,digest:hash(proof)};
  };
  const snapshot=async(id,t,paths,expected)=>{
    const database=await dbIdentity(id,t);need(isDeepStrictEqual(tuple(database),tuple(expected)),'DB_IDENTITY_DRIFT');
    const conn=await readSql(id,t,"SELECT json_build_object('db',current_database(),'role',current_user,'ro',current_setting('transaction_read_only'),'iso',current_setting('transaction_isolation'),'oid',(SELECT oid::text::bigint FROM pg_database WHERE datname=current_database()))");need(isDeepStrictEqual(conn,{db:database.database,role:database.role,ro:'on',iso:'repeatable read',oid:database.oid}),'READ_ONLY_CONNECTION');
    const names=await readSql(id,t,"SELECT coalesce(json_agg(tablename ORDER BY tablename),'[]') FROM pg_tables WHERE schemaname='public' AND tablename<>'_prisma_migrations'");
    need(JSON.stringify(names)===JSON.stringify(Object.keys(state.full.tables)),'TABLE_CENSUS');const tables={};
    for(const n of names){need(/^[a-z_][a-z0-9_]*$/.test(n),'TABLE');const rows=await readSql(id,t,"SELECT coalesce(json_agg(h ORDER BY h),'[]') FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') h FROM public.\""+n+"\" t LIMIT 10001) q");need(rows.length<=10000&&rows.every(hex),'ROW_HASH');tables[n]=rows;}
    const migrations=await readSql(id,t,"SELECT coalesce(json_agg(json_build_object('migration_name',migration_name,'checksum',checksum,'finished',finished_at IS NOT NULL,'rolled',rolled_back_at IS NOT NULL,'rowhash',encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex')) ORDER BY migration_name),'[]') FROM \"_prisma_migrations\" t");
    need(migrations.length===191&&migrations.every(x=>x.finished&&!x.rolled&&hex(x.rowhash)&&hex(x.checksum)),'HISTORY');
    const full={tables,history:migrations.map(({migration_name,checksum})=>({migration_name,checksum})),historicalMigrationRows:migrations.slice(0,184).map(x=>x.rowhash)};
    const schemaText=await pod('exec','--env','PGPASSFILE=/run/m7-private/pgpass',id,'pg_dump','-w','-h','/var/run/postgresql','-U',role(t),'-d',name(t),'--schema-only','--no-owner','--no-privileges');
    const schema=schemaDefinitionDigest(schemaText,role(t));
    const catalog=checkCatalog(await readSql(id,t,"SELECT coalesce(json_agg(json_build_object('name',c.conname,'table',t.relname,'type',c.contype,'validated',c.convalidated,'local',c.conislocal,'inherited',c.coninhcount,'noinherit',c.connoinherit,'definition',pg_get_constraintdef(c.oid,false)) ORDER BY c.conname),'[]') FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND c.conname IN ("+checkNames.map(n=>"'"+n+"'").join(',')+")"));
    const inv=await storage(paths);const documents=await docs(id,t,paths,inv);
    const sessions=await readSql(id,t,'SELECT count(*) FROM user_sessions WHERE revoked_at IS NULL AND expires_at>CURRENT_TIMESTAMP');need(sessions===0,'ACTIVE_SESSIONS');need(isDeepStrictEqual(tuple(await dbIdentity(id,t)),tuple(expected)),'FINAL_DB_IDENTITY_DRIFT');
    return {proof:{database,full,migrationRows:migrations.map(x=>x.rowhash),schema,storage:inv,documents,sessions},schemaText,catalog};
  };

  const collect=async(o,pin)=>{
    await start(o);
    try{
      const identity=await dbIdentity(o.pin.id,o.t);
      need(identity.cluster!==original.sourceDatabase.cluster&&identity.database===name(o.t)&&identity.role===role(o.t)&&Number.isSafeInteger(identity.oid)&&identity.oid>0,'DB_CUSTODY');
      if(pin)need(isDeepStrictEqual(tuple(identity),tuple(pin)),'A_DB_PIN');
      const expected=await readSql(o.pin.id,o.t,"SELECT json_build_object('owner',(SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='"+name(o.t)+"'),'foreignDatabases',(SELECT count(*) FROM pg_database WHERE datname IN ('m6_successor_rehearsal','"+name(o.t===A?B:A)+"')),'foreignRoles',(SELECT count(*) FROM pg_roles WHERE rolname IN ('proto_runtime','"+role(o.t===A?B:A)+"')))",true);
      need(expected.owner===role(o.t)&&expected.foreignDatabases===0&&expected.foreignRoles===0,'DB_OWNER_ISOLATION');
      const snapshotResult=await snapshot(o.pin.id,o.t,o.paths,identity);await guard();return snapshotResult;
    }finally{await stop(o);}
  };
  phase='COMPARE_A';const first=await collect(owned[0],pinA);
  need(isDeepStrictEqual(first.proof.full,state.full),'A_FULL_STATE');need(hash(first.proof.full)===statePin&&hash(first.proof)===cap.manifest.evidence.beforeStateSha256&&hash(first.proof.migrationRows)===cap.migrationRows&&first.proof.schema===cap.schema,'A_SEALED_STATE');
  phase='COMPARE_B';const second=await collect(owned[1],null);
  // The previous B diagnostic did not seal a full B fingerprint. Re-observe the eight
  // domains during this single final lifecycle, rather than assume unchanged B state.
  need(second.proof.schema===restoredPin,'B_SCHEMA_PIN');
  const verified=verifySchema(first.schemaText,second.schemaText,role(A),role(B),first.catalog,second.catalog,schemaDefinitionDigest);
  const corrected={...second.proof,schema:verified.schema};
  const comparison=compareSnapshots(first.proof,corrected);
  need(comparison.mismatchDomains.length===0&&Object.values(comparison.matches).every(v=>v===true),'RECOVERY_MISMATCH');
  await guard();for(const p of [A.port,A.dbPort,B.port,B.dbPort])await free(p);
  result={status:'SUCCESSOR_PHASE_B3_DATA_RESTORE_VERIFIED',phase:'COMPLETE',planSha256:planSha,candidate,manifestSha256:manifestPin,sourceStateVerified:true,comparison,sourceSchemaSha256:sourcePin,restoredSchemaSha256:restoredPin,semanticEquivalenceVerified:true,directCatalogDefinitionsVerified:true,checkCount:verified.pairs.length,migrations:first.proof.migrationRows.length,businessTables:Object.keys(first.proof.full.tables).length,allMigrationRowsPreserved:true,documentsVerified:first.proof.documents.count,hrAttachmentsDecrypted:first.proof.documents.decrypted,storageVerified:true,sourcePreserved:true,upgradePreserved:true,distinctCluster:true,actualRestoreVerified:true,applicationStartupVerified:false,scopedHttpAuthorizationVerified:false,productionAuthorized:false};
  finalReceipt={...result,planSha,statePin,source:first.proof.database,target:second.proof.database,sourceState:hash(first.proof),restoredState:hash(corrected),rawRestoredState:hash(second.proof),schema:sourcePin,documentProof:first.proof.documents,directCheckDefinitions:{source:first.catalog,restored:second.catalog},blockedReceiptSha256:hash(blocked),attemptReceiptSha256:hash(attempt),captureReceiptSha256:hash(cap)};
 }catch(e){result={status:'SUCCESSOR_B3_FINAL_VERIFICATION_BLOCKED',phase,reason:e?.code==='ERR_ASSERTION'?'ASSERTION_MISMATCH':/^[A-Z][A-Z0-9_]{2,100}$/.test(e?.message??'')?e.message:'PRIVATE_FAILURE',productionAuthorized:false};}
 finally{for(const o of owned.slice().reverse())if(o.started&&!o.finished)try{await stop(o);}catch{cleanup=true;}try{await guard?.();}catch{cleanup=true;}try{await source?.close();}catch{cleanup=true;}}
 if(cleanup)result={status:'SUCCESSOR_B3_FINAL_VERIFICATION_BLOCKED',phase:'CLEANUP',productionAuthorized:false};
 if(!cleanup&&finalReceipt&&result.status==='SUCCESSOR_PHASE_B3_DATA_RESTORE_VERIFIED'){
  try{await checkReceiptCustody();const file=await open(finalPath,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);try{await file.writeFile(JSON.stringify(finalReceipt)+'\n');await file.sync();}finally{await file.close();}}
  catch{result={status:'SUCCESSOR_B3_FINAL_VERIFICATION_BLOCKED',phase:'RECEIPT',actualRestoreVerified:false,productionAuthorized:false};}
 }
 return result;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){const r=await runFinalVerification(process.argv.slice(2));console.log(JSON.stringify(r));if(r.status!=='SUCCESSOR_PHASE_B3_DATA_RESTORE_VERIFIED')process.exitCode=1;}
