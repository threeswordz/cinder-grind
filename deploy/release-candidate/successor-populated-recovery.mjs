import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {readFileSync,writeFileSync,realpathSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
const [phase,manifest,storage]=process.argv.slice(2);
assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.equal(process.env.NODE_ENV,'test');
assert.equal(process.env.SUCCESSOR_DISPOSABLE_CONFIRMED,'YES');
const target=new URL(process.env.DATABASE_URL);
assert.ok(['localhost','127.0.0.1'].includes(target.hostname));
assert.match(target.pathname,/^\/construction_erp_successor_(source|restore)_[a-f0-9]{12}$/);
assert.match(realpathSync(dirname(manifest)),/^\/tmp\/erp-successor-recovery\.[^/]+$/);
assert.ok(['seed','before','after','protected','restored'].includes(phase));
assert.equal(target.pathname.includes('_restore_'),phase==='restored');
const require=createRequire(resolve('apps/api/package.json'));
const {PrismaService}=require('./dist/prisma/prisma.service.js');
const {hrFixture,hrFacts}=require('./dist/hr/hr-test-fixture.js');
const db=new PrismaService();
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const names=['20261129050000_hr02_attendance_foundation','20261129060000_acc01_gl_foundation','20261129070000_hr03_request_foundation','20261129071000_hr03_return_resubmission','20261129080000_acc01_draft_snapshots','20261129090000_acc01_synthetic_mapping_registry','20261129100000_hr03_actual_overtime_evidence'];
const tablesAdded=['gl_accounts','gl_journal_drafts','gl_journal_lines','gl_journals','gl_periods','gl_rule_revisions','hr_actual_overtime_evidence','hr_attendance_allocations','hr_attendance_batches','hr_attendance_lines','hr_attendance_revisions','hr_work_request_days','hr_work_request_revisions','hr_work_requests'].sort();
const permissionFacts=[
 ['hr.attendance.site.view','Read attendance within assigned site scope'],
 ['hr.attendance.site.manage','Capture and submit attendance within assigned site scope'],
 ['hr.attendance.review','Review or return attendance within explicitly authorized HR Company scope'],
 ['hr.attendance.correct','Append reasoned HR corrections to submitted attendance in authorized Company scope'],
 ['hr.attendance.office.manage','Record and correct raw office attendance within explicit HR Company scope'],
 ['hr.attendance.allocation.manage','Record externally authorized sending and receiving Project assignments with explicit HR Company scope'],
].map(([code,description],i)=>({id:'b0295000-0000-4000-8000-'+String(i+1).padStart(12,'0'),code,module:'HR',description}));
const ids=permissionFacts.map(p=>p.id);
async function snapshot(excludeNew=false){
 const tables=await db.$queryRawUnsafe("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename<>'_prisma_migrations' ORDER BY tablename");
 const result={};
 for(const {tablename:name} of tables){
  assert.match(name,/^[a-z_]+$/);
  const filter=excludeNew&&name==='permissions'?' WHERE id::text <> ALL($1::text[])':'';
  const sql='SELECT count(*)::text AS count,encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text,E\'\\n\' ORDER BY to_jsonb(t)::text),\'\'),\'UTF8\')),\'hex\') AS digest FROM "'+name+'" t'+filter;
  const [row]=await db.$queryRawUnsafe(sql,...(filter?[ids]:[]));
  result[name]=row;
 }
 const migrations=await db.$queryRawUnsafe('SELECT migration_name,checksum FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name');
 const invalid=await db.$queryRawUnsafe('SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL');
 assert.equal(invalid[0].n,0);
 return {tables:result,migrations};
}
function save(path,data){writeFileSync(path,JSON.stringify(data),{mode:0o600,flag:'wx'});}
function load(path){return JSON.parse(readFileSync(path,'utf8'));}
try{
 assert.equal((await db.$queryRawUnsafe('SELECT current_database() AS name'))[0].name,target.pathname.slice(1));
 if(phase==='seed'){
  process.env.HR_PRIVATE_KEYS=JSON.stringify({test1:randomBytes(32).toString('base64')});process.env.HR_PRIVATE_ACTIVE_KEY_ID='test1';process.env.STORAGE_ROOT=storage;
  const f=await hrFixture(db);
  await f.service.employment(f.actors.hr.auth,f.company.id,f.legacy.id,{requestId:crypto.randomUUID(),expectedVersion:0,facts:hrFacts({projectId:f.project.id})});
  const type=await db.documentType.create({data:{companyId:f.company.id,documentTypeCode:'SUCCESSOR-RECOVERY',documentTypeName:'Synthetic predecessor document'}});
  const bytes=Buffer.from('Synthetic predecessor document bytes; no operational data.\n');
  const storageKey='successor-predecessor-document.bin';
  writeFileSync(resolve(storage,storageKey),bytes,{mode:0o600,flag:'wx'});
  const doc=await db.document.create({data:{companyId:f.company.id,documentTypeId:type.id,fileName:storageKey,storageProvider:'LOCAL',storageKey,mimeType:'application/octet-stream',fileSizeBytes:bytes.length,checksum:sha(bytes),uploadedByUserId:f.actors.hr.user.id}});
  await db.auditLog.create({data:{companyId:f.company.id,entityType:'DOCUMENT',entityId:doc.id,action:'CREATE',actorUserId:f.actors.hr.user.id,newValues:{checksum:sha(bytes)}}});
  console.log('SUCCESSOR_PREDECESSOR_FIXTURE_SEEDED');
 }else if(phase==='before'){
  const current=await snapshot();
  assert.equal(current.migrations.length,184);
  for(const n of tablesAdded)assert.ok(!Object.hasOwn(current.tables,n));
  assert.equal(await db.permission.count({where:{id:{in:ids}}}),0);
  for(const n of ['companies','projects','employees','users','hr_employments','hr_employment_revisions','documents','audit_logs','role_permissions'])assert.ok(Number(current.tables[n]?.count)>0,'Expected populated '+n);
  save(manifest,current);
  console.log('SUCCESSOR_PREDECESSOR_SNAPSHOT_PASS tables='+Object.keys(current.tables).length);
 }else if(phase==='after'){
  const previous=load(manifest),current=await snapshot(true);
  const newPermissions=await db.permission.findMany({where:{id:{in:ids}},select:{id:true,permissionCode:true,moduleCode:true,description:true},orderBy:{id:'asc'}});
  assert.deepEqual(newPermissions,permissionFacts.map(p=>({id:p.id,permissionCode:p.code,moduleCode:p.module,description:p.description})));
  const extra=Object.keys(current.tables).filter(n=>!Object.hasOwn(previous.tables,n)).sort();
  assert.deepEqual(extra,tablesAdded);
  for(const n of extra)assert.deepEqual(current.tables[n],{count:'0',digest:sha('')});
  assert.deepEqual(Object.fromEntries(Object.entries(current.tables).filter(([n])=>!extra.includes(n))),previous.tables);
  const added=names.map(migration_name=>({migration_name,checksum:sha(readFileSync(resolve('apps/api/prisma/migrations',migration_name,'migration.sql')))}));
  assert.deepEqual(current.migrations,[...previous.migrations,...added].sort((a,b)=>a.migration_name.localeCompare(b.migration_name)));
  console.log('SUCCESSOR_POPULATED_UPGRADE_PASS preservedTables='+Object.keys(previous.tables).length+' migrations='+current.migrations.length);
 }else if(phase==='protected'){
  const current=await snapshot();
  assert.equal(current.migrations.length,191);
  for(const n of ['documents','hr_attendance_batches','hr_work_request_revisions','hr_actual_overtime_evidence','gl_accounts'])assert.ok(Number(current.tables[n]?.count)>0,'Expected populated '+n);
  save(manifest+'.protected',current);
  console.log('SUCCESSOR_PROTECTED_SNAPSHOT_PASS');
 }else{
  const current=await snapshot();
  assert.deepEqual(current,load(manifest+'.protected'));
  const triggers=await db.$queryRawUnsafe("SELECT tgname,tgenabled FROM pg_trigger WHERE tgrelid='public.hr_actual_overtime_evidence'::regclass AND NOT tgisinternal ORDER BY tgname");
  assert.deepEqual(triggers,[{tgname:'hr_actual_ot_guard',tgenabled:'O'},{tgname:'hr_actual_ot_immutable',tgenabled:'O'}]);
  const evidence=await db.hrActualOvertimeEvidence.findFirstOrThrow();
  await assert.rejects(db.hrActualOvertimeEvidence.update({where:{id:evidence.id},data:{actualMinutes:1}}));
  assert.deepEqual(await snapshot(),current);
  console.log('SUCCESSOR_SEPARATE_DATABASE_RESTORE_PASS tables='+Object.keys(current.tables).length+' migrations='+current.migrations.length);
 }
}finally{await db.$disconnect();}
