// B3: independent retained-data backup/restore. No application runtime writes.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {lstat,realpath,mkdir,readFile,writeFile,open} from 'node:fs/promises';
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
export const statePin='f8df51f6d473e2dad37669b21044c1f2e0f88ff2072648b712f7ca5a03c73cbc';
export const confirmation='EXECUTE INDEPENDENT SUCCESSOR RECOVERY '+planSha+' '+statePin;
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const env=()=>Object.fromEntries(['PATH','HOME','USER','LOGNAME','TMPDIR','LANG','LC_ALL','XDG_RUNTIME_DIR'].filter(k=>typeof process.env[k]==='string').map(k=>[k,process.env[k]]));
const name=t=>'m7_restore_'+t.runId,role=t=>'m7_restore_role_'+t.runId,admin=t=>'m7_admin_'+t.runId,container=t=>'erp-m7-'+t.runId;
const inside=(a,b)=>{const r=relative(a,b);return r!==''&&!isAbsolute(r)&&r!=='..'&&!r.startsWith('../');};
const tuple=s=>[s.cluster,s.oid,s.database,s.role];
export function verifyB1(result,state,token){
 need(token===confirmation,'CONFIRMATION');
 need(result?.status==='SUCCESSOR_PHASE_B1_UPGRADE_VERIFIED'&&result.candidate===candidate&&result.planSha256===planSha&&result.upgradedStateSha256===statePin,'B1_RECEIPT');
 for(const [k,v] of Object.entries({oldMigrations:184,newMigrations:191,historicalTablesPreserved:173,newEmptyTables:14,catalogDefinitionsAdded:6,newGrants:0,sourcePreserved:true,actualUpgradeVerified:true,actualRestoreVerified:false,productionAuthorized:false}))need(result[k]===v,'B1_FLAG');
 need(state.planSha===planSha&&hash(state.full)===statePin,'B1_STATE');
 need(Object.keys(state.full.tables).length===187&&state.full.history.length===191&&state.full.historicalMigrationRows.length===184,'B1_COUNTS');
 need(Array.isArray(state.target)&&state.target.length===4&&/^\d+$/.test(state.target[0])&&Number.isSafeInteger(state.target[1])&&state.target[1]>0&&state.target[2]===name(A)&&state.target[3]===role(A),'B1_TARGET');
 need(kinds.every(k=>hex(state.storageDigests?.[k])),'B1_STORAGE');
}
export function verifyRestoration(a,b){
 same(a.full,b.full);same(a.migrationRows,b.migrationRows);same(a.schema,b.schema);same(a.storage,b.storage);same(a.documents,b.documents);
 need(a.database.cluster!==b.database.cluster&&a.database.database!==b.database.database&&a.database.role!==b.database.role,'TARGET_ALIAS');
 need(a.sessions===0&&b.sessions===0,'ACTIVE_SESSIONS');
}
async function absent(p){try{await lstat(p);throw Error('EXISTS');}catch(e){need(e.code==='ENOENT','EXISTS');}}
async function dir(p){const s=await lstat(p);need(s.isDirectory()&&s.uid===process.getuid()&&!(s.mode&0o077)&&await realpath(p)===p,'DIR');return [s.dev,s.ino,s.uid,s.mode];}
async function free(port){try{await exec('/usr/sbin/lsof',['-nP','-iTCP:'+port,'-sTCP:LISTEN','-t'],{env:env(),timeout:10000});throw Error('PORT');}catch(e){need(e.code===1&&!e.killed&&!e.signal&&!e.stdout&&!e.stderr,'PORT');}}
async function privateBytes(p,max){const s=await lstat(p);need(s.isFile()&&s.uid===process.getuid()&&s.nlink===1&&!(s.mode&0o077)&&s.size>0&&s.size<=max&&await realpath(p)===p,'PRIVATE_FILE');const f=await open(p,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);try{const stat=x=>[x.dev,x.ino,x.size,x.mtimeMs,x.ctimeMs,x.uid,x.mode,x.nlink];same(stat(await f.stat()),stat(s));const bytes=await f.readFile();same(stat(await f.stat()),stat(s));same(stat(await lstat(p)),stat(s));return bytes;}finally{await f.close();}}
async function archive(exe,cwd,id,t,path){
 const file=await open(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
 const child=spawn(exe,['exec','--env','PGPASSFILE=/run/m7-private/pgpass',id,'pg_dump','-w','-h','/var/run/postgresql','-U',role(t),'-d',name(t),'--format=custom','--no-owner','--no-privileges'],{cwd,env:env(),stdio:['ignore','pipe','ignore'],shell:false});
 const ended=new Promise((ok,no)=>{child.once('error',no);child.once('close',code=>code===0?ok():no(Error('DUMP_EXIT')));});
 const h=createHash('sha256');let size=0;
 const copy=async()=>{for await(const chunk of child.stdout){size+=chunk.length;need(size<=1073741824,'DUMP_LIMIT');h.update(chunk);let offset=0;while(offset<chunk.length){const {bytesWritten}=await file.write(chunk,offset,chunk.length-offset,null);need(bytesWritten>0,'DUMP_WRITE');offset+=bytesWritten;}}};
 let force;const timer=setTimeout(()=>{child.kill('SIGTERM');force=setTimeout(()=>child.kill('SIGKILL'),3000);},300000);
 const copied=copy();
 try{await Promise.all([ended,copied]);need(size>1024,'DUMP_SIZE');await file.sync();return h.digest('hex');}
 catch{child.kill('SIGKILL');await Promise.allSettled([ended,copied]);throw Error('DUMP_FAILED');}
 finally{clearTimeout(timer);clearTimeout(force);await file.close();}
}
export async function run(args){
 let source,clusterB,started=false,ownedA,checkA,verifyFinal,root,rootId,phase='INPUT',claimed=false,result,cleanup=false;
 try{
  need(process.platform==='darwin'&&process.getuid()>0&&process.versions.node==='24.21.0'&&args.length===3&&!Object.keys(process.env).some(k=>/^(NODE_OPTIONS|NODE_PATH|NODE_TLS_REJECT_UNAUTHORIZED|DOCUMENT_MAX_FILE_BYTES|DOCUMENT_ALLOWED_MIME_TYPES|PRISMA_.*)$/.test(k)),'MAC');
  const [appArg,checkoutArg,token]=args;need(token===confirmation,'CONFIRMATION');
  const app=await realpath(appArg),checkout=await realpath(checkoutArg),home=await realpath(homedir());
  need(app===resolve(appArg)&&checkout===resolve(checkoutArg)&&app!==checkout,'PATH');
  const git=async(p,...a)=>(await exec('git',a,{cwd:p,env:env(),timeout:30000,maxBuffer:16777216})).stdout.trim();
  const verifyCheckout=async()=>{need(await git(app,'rev-parse','HEAD')===appSha&&await git(checkout,'rev-parse','HEAD')===candidate&&!(await git(app,'status','--porcelain','--untracked-files=normal'))&&!(await git(checkout,'status','--porcelain','--untracked-files=normal')),'CHECKOUT');};
  await verifyCheckout();
  const load=n=>import(pathToFileURL(join(checkout,'deploy/uat',n)).href);
  const [{readM7PrivateTerminalReceipt},{createM7NativeCaptureContext,schemaDefinitionDigest},{bindM7Capture},{prepareM7PairedManifest,verifyM7PairedManifest},{createM7CaptureObserver},{createM7TargetCluster,verifyM7TargetContainer},{createM7PostgresRestore},{createM7PodmanTransport},{claimRestoreTarget,verifyRestoreDatabase,restoreArguments},{createM7StorageRestore},{inventory},{normalizeInventory},{restoredSchemaDefinitionDigest}]=await Promise.all(['m7-terminal-source.mjs','m7-source-capture-adapter.mjs','m7-capture-contract.mjs','m7-paired-backup.mjs','m7-target-database.mjs','m7-target-cluster.mjs','m7-postgres-restore.mjs','m7-postgres-transport.mjs','m7-isolated-restore.mjs','m7-storage-restore.mjs','m6-runtime-evidence.mjs','m6-backup-receipts.mjs','m7-restored-schema.mjs'].map(load));
  phase='B1_CUSTODY';
  const parent=join(home,plan.rootName),aRoot=join(parent,'m7-restore-'+A.runId),aStorage=Object.fromEntries(kinds.map(k=>[k,join(aRoot,k)]));
  const parentId=await dir(parent),aRootId=await dir(aRoot);
  const b1=await readM7PrivateTerminalReceipt(join(parent,'result-private.json')),state=await readM7PrivateTerminalReceipt(join(parent,'upgraded-state-private.json'));
  verifyB1(b1,state,token);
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
  const initial=await inspect(container(A));need(hex(initial.Id)&&initial.Id!==source.sourceContainerId,'A_ID');
  ownedA=initial.Id;
  const data=join(aRoot,'pgdata'),credentials=join(aRoot,'pg-private');
  const dirs=await Promise.all([data,credentials,...Object.values(aStorage)].map(dir));
  const pin={id:ownedA,sourceId:source.sourceContainerId,name:container(A),image:source.sourceImageId,runId:A.runId,data,credentials,adminRole:admin(A)};
  checkA=async running=>{same(await dir(parent),parentId);same(await dir(aRoot),aRootId);same(await Promise.all([data,credentials,...Object.values(aStorage)].map(dir)),dirs);same(await readM7PrivateTerminalReceipt(join(parent,'result-private.json')),b1);same(await readM7PrivateTerminalReceipt(join(parent,'upgraded-state-private.json')),state);verifyM7TargetContainer(await inspect(ownedA),pin,{running});};
  await checkA(false);
  root=join(parent,'phase-b3');await absent(root);
  for(const p of [A.port,A.dbPort,B.port,B.dbPort])await free(p);
  need(!(await pod('ps','-a','--format','{{.Names}}')).split('\n').includes(container(B)),'B_EXISTS');
  const storage=async paths=>Object.fromEntries(await Promise.all(kinds.map(async k=>[k,normalizeInventory(await inventory(paths[k]),false)])));
  const invA=await storage(aStorage);for(const k of kinds)same(hash(invA[k]),state.storageDigests[k]);
  await verifyOriginal();
  phase='CLAIM';await mkdir(root,{mode:0o700});claimed=true;rootId=await dir(root);
  const guard=async()=>{same(await dir(root),rootId);same(await dir(parent),parentId);};
  const seal=async(n,v)=>{await guard();await writeFile(join(root,n),JSON.stringify(v)+'\n',{mode:0o600,flag:'wx'});};
  await seal('attempt-private.json',{planSha,statePin,source:ownedA,automaticRetryAllowed:false});
  phase='START_A';await checkA(false);started=true;await pod('start',ownedA);
  let ready=false;for(let i=0;i<60;i++){await checkA(true);try{await pod('exec',ownedA,'pg_isready','-h','/var/run/postgresql','-U',admin(A),'-d','postgres');ready=true;break;}catch{await sleep(1000);}}need(ready,'A_NOT_READY');
  need(await pod('exec',ownedA,'/bin/busybox','ls','/sys/class/net')==='lo','A_NETWORK');const routes=await pod('exec',ownedA,'/bin/busybox','cat','/proc/net/route');need(routes.split('\n').slice(1).every(l=>!l.trim()||l.split(/\s+/)[0]==='lo'),'A_ROUTE');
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
  const snapshot=async(id,t,paths,expected,expectedSchema)=>{
    const database=await dbIdentity(id,t);same(tuple(database),tuple(expected));
    const conn=await readSql(id,t,"SELECT json_build_object('db',current_database(),'role',current_user,'ro',current_setting('transaction_read_only'),'iso',current_setting('transaction_isolation'),'oid',(SELECT oid::text::bigint FROM pg_database WHERE datname=current_database()))");same(conn,{db:database.database,role:database.role,ro:'on',iso:'repeatable read',oid:database.oid});
    const names=await readSql(id,t,"SELECT coalesce(json_agg(tablename ORDER BY tablename),'[]') FROM pg_tables WHERE schemaname='public' AND tablename<>'_prisma_migrations'");
    same(names,Object.keys(state.full.tables));const tables={};
    for(const n of names){need(/^[a-z_][a-z0-9_]*$/.test(n),'TABLE');const rows=await readSql(id,t,"SELECT coalesce(json_agg(h ORDER BY h),'[]') FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') h FROM public.\""+n+"\" t LIMIT 10001) q");need(rows.length<=10000&&rows.every(hex),'ROW_HASH');tables[n]=rows;}
    const migrations=await readSql(id,t,"SELECT coalesce(json_agg(json_build_object('migration_name',migration_name,'checksum',checksum,'finished',finished_at IS NOT NULL,'rolled',rolled_back_at IS NOT NULL,'rowhash',encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex')) ORDER BY migration_name),'[]') FROM \"_prisma_migrations\" t");
    need(migrations.length===191&&migrations.every(x=>x.finished&&!x.rolled&&hex(x.rowhash)&&hex(x.checksum)),'HISTORY');
    const full={tables,history:migrations.map(({migration_name,checksum})=>({migration_name,checksum})),historicalMigrationRows:migrations.slice(0,184).map(x=>x.rowhash)};same(full,state.full);need(hash(full)===statePin,'UPGRADED_STATE');
    const schemaText=await pod('exec','--env','PGPASSFILE=/run/m7-private/pgpass',id,'pg_dump','-w','-h','/var/run/postgresql','-U',role(t),'-d',name(t),'--schema-only','--no-owner','--no-privileges');
    const schema=expectedSchema?restoredSchemaDefinitionDigest(schemaText,role(t),expectedSchema):schemaDefinitionDigest(schemaText,role(t));
    const inv=await storage(paths);same(inv,invA);const documents=await docs(id,t,paths,inv);
    const sessions=await readSql(id,t,'SELECT count(*) FROM user_sessions WHERE revoked_at IS NULL AND expires_at>CURRENT_TIMESTAMP');need(sessions===0,'ACTIVE_SESSIONS');same(tuple(await dbIdentity(id,t)),tuple(expected));
    return {database,full,migrationRows:migrations.map(x=>x.rowhash),schema,storage:inv,documents,sessions};
  };
  phase='CAPTURE_A';await checkA(true);const first=await snapshot(ownedA,A,aStorage,pinA);
  const capRoot=join(root,'capture');await mkdir(capRoot,{mode:0o700});const capId=await dir(capRoot),capPaths=Object.fromEntries(kinds.map(k=>[k,join(capRoot,k)]));for(const p of Object.values(capPaths))await mkdir(p,{mode:0o700});const capDirs=await Promise.all(Object.values(capPaths).map(dir));
  const capGuard=async()=>{await guard();same(await dir(capRoot),capId);same(await Promise.all(Object.values(capPaths).map(dir)),capDirs);await checkA(true);};
  const checkAStorage=async()=>{await capGuard();same(await storage(aStorage),invA);};
  await createM7StorageRestore({claim:{plan:{storage:capPaths},verifyPaths:capGuard},captureRoot:aRoot,expectedInventories:invA,reverifyCapture:checkAStorage})();
  const dumpSha256=await archive(exe,app,ownedA,A,join(capRoot,'postgresql.custom'));
  same(await snapshot(ownedA,A,aStorage,pinA),first);await verifyOriginal();
  const evidence={applicationSha:candidate,databaseIdentitySha256:hash(first.database),storageIdentitySha256:hash(first.storage),quiescenceReceiptSha256:hash([first.database,first.sessions]),beforeStateSha256:hash(first),afterStateSha256:hash(first),dumpSha256};
  const m={root:capRoot,evidence,expectedInventories:invA};const sealed=await prepareM7PairedManifest(m);m.manifestSha256=sealed.manifestSha256;
  const reverify=async()=>{await capGuard();need(await verifyM7PairedManifest(m)===true,'CAPTURE_DRIFT');};
  await reverify();await seal('capture-private.json',{manifest:m,source:pinA,statePin,schema:first.schema,migrationRows:hash(first.migrationRows)});
  phase='RESTORE_B';
  const restoreParent=join(root,'restore');await mkdir(restoreParent,{mode:0o700});
  const claim=await claimRestoreTarget({parent:restoreParent,runId:B.runId,protectedRoots:{application:app,database:join(source.root,'db'),documents:aStorage.documents,uploads:aStorage.uploads,hrkeys:aStorage.hrkeys,capture:capRoot},candidate:{sha:candidate,tree:await git(checkout,'rev-parse','HEAD^{tree}'),clean:true},sourcePort:33072,port:B.port});
  const p=claim.plan;
  clusterB=await createM7TargetCluster({claim,sourceContainerId:ownedA,sourceImageId:source.sourceImageId,sourceCluster:pinA.cluster,dbPort:B.dbPort,executable:exe,cwd:app,verifySource:async()=>{await reverify();return verifyOriginal();}})();
  need(clusterB.cluster!==original.sourceDatabase.cluster&&clusterB.containerId!==source.sourceContainerId,'ORIGINAL_ALIAS');
  const transport=createM7PodmanTransport({containerId:clusterB.containerId,sourceContainerId:ownedA,executable:exe,cwd:app,plan:p,adminRole:clusterB.adminRole,captureRoot:capRoot,rolePassword:clusterB.rolePassword,verifyContainer:clusterB.verifyContainer,reverifyCapture:reverify});
  const pg=createM7PostgresRestore({plan:p,sourceDatabase:pinA,targetCluster:clusterB.cluster,adminRole:clusterB.adminRole,dumpSha256,transport,verifyIsolation:clusterB.verifyIsolation,reverifyCapture:reverify,verifyOwnedSessions:async s=>s.length});
  const empty=await pg.inspectAbsence(p);need(empty.databaseAbsent&&empty.roleAbsent,'B_EXISTS');
  await pg.provisionFreshTarget(p);const b=await pg.inspectDatabase(p);verifyRestoreDatabase(pinA,b,p,true);
  await pg.restoreDatabase(p,restoreArguments(p),dumpSha256);const restored=await pg.inspectDatabase(p);same(tuple(restored),tuple(b));verifyRestoreDatabase(pinA,restored,p);
  await createM7StorageRestore({claim,captureRoot:capRoot,expectedInventories:invA,reverifyCapture:reverify})();
  phase='COMPARE';await clusterB.verifyIsolation();await claim.verifyPaths();const second=await snapshot(clusterB.containerId,B,p.storage,b,first.schema);verifyRestoration(first,second);await clusterB.verifyIsolation();await claim.verifyPaths();same(await snapshot(ownedA,A,aStorage,pinA),first);await reverify();await verifyOriginal();
  await seal('restored-state-private.json',{planSha,statePin,manifestSha256:m.manifestSha256,source:pinA,target:second.database,sourceState:hash(first),restoredState:hash(second),schema:first.schema,documentProof:first.documents});
  verifyFinal=async()=>{await checkA(false);same(await storage(aStorage),invA);await verifyOriginal();for(const p of [A.port,A.dbPort,B.port,B.dbPort])await free(p);};
  result={status:'SUCCESSOR_PHASE_B3_DATA_RESTORE_VERIFIED',planSha256:planSha,candidate,migrations:191,businessTables:187,allMigrationRowsPreserved:true,documentsVerified:first.documents.count,hrAttachmentsDecrypted:first.documents.decrypted,storageVerified:true,sourcePreserved:true,upgradePreserved:true,distinctCluster:true,actualRestoreVerified:true,applicationStartupVerified:false,scopedHttpAuthorizationVerified:false,productionAuthorized:false,manifestSha256:m.manifestSha256};
 }catch(e){const reason=e?.code==='ERR_ASSERTION'?'ASSERTION_MISMATCH':/^[A-Z][A-Z0-9_]{2,100}$/.test(e?.message??'')?e.message:'PRIVATE_FAILURE';result={status:'SUCCESSOR_PHASE_B3_BLOCKED',phase,reason,claimed,automaticRetryAllowed:false,productionAuthorized:false};}
 finally{
  try{await clusterB?.close();}catch{cleanup=true;}
  if(started){try{await checkA(true);const exe=await realpath((await exec('/usr/bin/which',['podman'],{env:env(),timeout:10000})).stdout.trim());await exec(exe,['stop','--time','10',ownedA],{env:env(),timeout:20000});await checkA(false);}catch{cleanup=true;}}
  try{await verifyFinal?.();}catch{cleanup=true;}
  try{await source?.close();}catch{cleanup=true;}
 }
 if(cleanup)result={status:'SUCCESSOR_PHASE_B3_BLOCKED',phase:'CLEANUP',claimed,automaticRetryAllowed:false,productionAuthorized:false};
 if(claimed){try{same(await dir(root),rootId);await writeFile(join(root,'result-private.json'),JSON.stringify(result)+'\n',{mode:0o600,flag:'wx'});}catch{result={status:'SUCCESSOR_PHASE_B3_BLOCKED',phase:'RECEIPT',claimed,automaticRetryAllowed:false,productionAuthorized:false};}}
 return result;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){const r=await run(process.argv.slice(2));console.log(JSON.stringify(r));if(r.status!=='SUCCESSOR_PHASE_B3_DATA_RESTORE_VERIFIED')process.exitCode=1;}
