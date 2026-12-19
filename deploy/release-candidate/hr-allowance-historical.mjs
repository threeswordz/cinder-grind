// Exact installed HR allowance layer in the older populated rehearsals.
// Verify empty addition and absence on rollback; the dedicated owned HR
// native lane separately exercises encrypted allowance computation/restore.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {allowanceMigration,verifyAllowanceMigration} from './hr-allowance-release-contract.mjs';
export const allowanceTable='hr_payroll_allowance_sources';
const empty={count:'0',digest:createHash('sha256').update('').digest('hex')};
const columns=['approval_instance_id','ciphertext','company_id','created_at','earned_month','effective_from','effective_through','employee_id','employment_revision_id','id','maker_user_id','scheduled_pay_date','version'];
export async function verifyAllowanceHistoricalIncrement(db,before,approved){
 const expected=approved&&before!==undefined;
 assert.ok(!before?.migrations?.some(m=>m.migration_name===allowanceMigration),'Already-installed allowance predecessor needs a dedicated upgrade contract');
 const rows=await db.$queryRawUnsafe('SELECT migration_name,checksum,finished_at IS NOT NULL AS finished,rolled_back_at IS NOT NULL AS "rolledBack" FROM public._prisma_migrations WHERE migration_name=$1',allowanceMigration);
 const tables=await db.$queryRawUnsafe("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename=$1",allowanceTable);
 const funcs=await db.$queryRawUnsafe("SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN ('hr_allowance_source_insert_guard','hr_allowance_source_immutable') ORDER BY p.proname");
 assert.equal(rows.length,expected?1:0,'Allowance migration presence mismatch');
 assert.deepEqual(tables,expected?[{tablename:allowanceTable}]:[],'Allowance table presence mismatch');
 assert.deepEqual(funcs,expected?[{proname:'hr_allowance_source_immutable'},{proname:'hr_allowance_source_insert_guard'}]:[],'Allowance guard presence mismatch');
 if(!expected)return {present:false};
 const checksum=verifyAllowanceMigration(readFileSync('apps/api/prisma/migrations/'+allowanceMigration+'/migration.sql'));
 assert.deepEqual(rows,[{migration_name:allowanceMigration,checksum,finished:true,rolledBack:false}]);
 const shape=await db.$queryRawUnsafe("SELECT column_name AS name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY column_name",allowanceTable);
 assert.deepEqual(shape.map(r=>r.name),columns,'Allowance table columns drifted');
 const triggers=await db.$queryRawUnsafe("SELECT tgname AS name,tgenabled AS enabled FROM pg_trigger WHERE tgrelid='public.hr_payroll_allowance_sources'::regclass AND NOT tgisinternal ORDER BY tgname");
 assert.deepEqual(triggers,['hr_allowance_source_immutable','hr_allowance_source_insert','hr_allowance_source_no_truncate'].map(name=>({name,enabled:'O'})));
 const counts=await db.$queryRawUnsafe("SELECT count(*)::text AS count FROM public.hr_payroll_allowance_sources");
 assert.deepEqual(counts,[{count:'0'}],'Historical upgrade fabricated allowance evidence');
 const grants=await db.$queryRawUnsafe("SELECT count(*)::text AS count FROM pg_class c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) acl WHERE c.oid='public.hr_payroll_allowance_sources'::regclass AND acl.grantee<>c.relowner");
 assert.deepEqual(grants,[{count:'0'}],'Historical allowance source granted to a nonowner');
 return {present:true};
}
export function assertAllowanceNewTableHash(before,after,proof){
 if(!proof?.present)return;
 assert.ok(!Object.hasOwn(before,allowanceTable)&&Object.hasOwn(after,allowanceTable),'Exact new HR allowance table required');
 assert.deepEqual(after[allowanceTable],empty,'New allowance table not empty');
}
