// Owned disposable upgrade/recovery proof. No row values are returned or logged.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {allowanceMigration} from '../release-candidate/hr-allowance-release-contract.mjs';
const table='public.hr_payroll_allowance_sources';
const emptyDigest=createHash('sha256').update('').digest('hex');
const digest=/^[a-f0-9]{64}$/;
const valid=v=>v&&Number.isSafeInteger(v.rows)&&v.rows>=0&&digest.test(v.digest)&&(v.rows!==0||v.digest===emptyDigest);
const populatedTables=['public.companies','public.users','public.employees','public.hr_employment_revisions','public.hr_attendance_lines','public.hr_work_request_revisions','public.approval_instances','public.approval_actions'];
export function assertAllowanceUpgrade(before,after){
 assert.ok(before&&after&&typeof before==='object'&&typeof after==='object');
 assert.ok(!Object.hasOwn(before,table),'allowance table must be absent in predecessor');
 assert.deepEqual(Object.keys(after).sort(),[...Object.keys(before),table].sort());
 for(const key of Object.keys(before)){
  assert.ok(valid(before[key])&&valid(after[key]),'invalid fingerprint: '+key);
  assert.deepEqual(after[key],before[key],'historical drift: '+key);
 }
 assert.ok(populatedTables.every(key=>before[key]?.rows>0),'populated historical HR and approval graph required');
 assert.deepEqual(after[table],{rows:0,digest:emptyDigest},'new allowance source must be empty');
 return {historicalTables:Object.keys(before).length,preserved:true,newTableEmpty:true};
}
export function assertAllowanceSnapshotUpgrade(before,after,checksum){
 const normalize=snapshot=>{
  assert.ok(snapshot?.tables&&typeof snapshot.tables==='object');
  return Object.fromEntries(Object.entries(snapshot.tables).map(([name,value])=>{
   assert.match(name,/^(public|xp_check_private)\.[a-z_][a-z_0-9]*$/);
   assert.equal(typeof value.count,'string');
   assert.match(value.count,/^(0|[1-9][0-9]*)$/);
   const rows=Number(value.count);assert.ok(Number.isSafeInteger(rows));
   return [name,{rows,digest:value.digest}];
  }));
 };
 const proof=assertAllowanceUpgrade(normalize(before),normalize(after));
 assert.match(checksum,digest);
 assert.ok(Array.isArray(before.migrations)&&Array.isArray(after.migrations));
 assert.ok(before.migrations.length>0&&before.migrations.every(m=>m.name!==allowanceMigration&&m.finished&&!m.rolledBack),'exact successfully installed predecessor required');
 const added=after.migrations.filter(m=>m.name===allowanceMigration);
 assert.equal(added.length,1);
 assert.equal(added[0].checksum,checksum);
 assert.equal(added[0].finished,true);
 assert.equal(added[0].rolledBack,false);
 assert.deepEqual(after.migrations.filter(m=>m.name!==allowanceMigration),before.migrations,'historical migration ledger changed');
 return proof;
}
// Capture in one serializable read-only snapshot, including private CHECK
// storage; the ledger is compared separately because one migration is added.
export async function captureAllowanceSnapshot(db,admit){
 return db.$transaction(async tx=>{
  await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
  await admit(tx);
  const inventory=await tx.$queryRawUnsafe("SELECT schemaname AS schema,tablename AS name FROM pg_tables WHERE schemaname IN ('public','xp_check_private') AND tablename <> '_prisma_migrations' ORDER BY schemaname,tablename");
  const tables={};
  for(const {schema,name} of inventory){
   assert.match(schema,/^(public|xp_check_private)$/);assert.match(name,/^[a-z_][a-z_0-9]*$/);
   const [row]=await tx.$queryRawUnsafe("SELECT count(*)::text AS count,encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text,E'\\n' ORDER BY to_jsonb(t)::text COLLATE \"C\"),''),'UTF8')),'hex') AS digest FROM "+schema+'."'+name+'" t');
   assert.match(row.count,/^(0|[1-9][0-9]*)$/);assert.match(row.digest,digest);tables[schema+'.'+name]=row;
  }
  const migrations=await tx.$queryRawUnsafe("SELECT migration_name AS name,checksum,finished_at IS NOT NULL AS finished,rolled_back_at IS NOT NULL AS \"rolledBack\",encode(sha256(convert_to(to_jsonb(m)::text,'UTF8')),'hex') AS digest FROM public._prisma_migrations m ORDER BY migration_name,id");
  return {tables,migrations};
 },{isolationLevel:'Serializable',timeout:120000});
}
