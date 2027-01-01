import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {registerHooks} from 'node:module';
import {guardedTables,tables,company,a,b,foreign} from './xp-budget-writer-guard-fixtures.mjs';

// Source-only focused test also runs without installed Nest/Prisma. Resolve
// the unchanged extensionless TS imports precisely; Node strips types.
const hooks=registerHooks({resolve(specifier,context,next){
 if(context.parentURL?.endsWith('.ts')&&specifier.startsWith('.')&&!/\.[mc]?[jt]s$/.test(specifier))
  return next(specifier+'.ts',context);
 return next(specifier,context);
}});
const {openHeldBudgetWriterScope:open}=await import('../../apps/api/src/procurement/xp-budget-writer-scope.ts');
hooks.deregister();
const read=p=>readFileSync(new URL(p,import.meta.url),'utf8');
const guard=read('./xp-budget-writer-guard-candidate.sql');
const schema=read('../../apps/api/prisma/schema.prisma');
const blob=s=>createHash('sha1').update(`blob ${Buffer.byteLength(s)}\0`).update(s).digest('hex');

test('guard fixture table and required column inventory matches the actual pinned Prisma schema',()=>{
 // #590 correction 06942bd2 (F6/F3) and #599 policy correction d2951efb (D7/D10/D14) change
 // bank, payroll, departure and receipt models and their back-relations. All 23 guarded model
 // definitions, table mappings and required columns are identical to frozen 57051d4c and to the
 // previous pin at 74cf5131. The exact schema pin and every inventory assertion remain mandatory.
 assert.equal(blob(schema),'75ab1b575a8926dfa3199afa783b663e78ce5bef');
 const tableList=guard.match(/FOREACH tbl IN ARRAY ARRAY\[([^\]]+)\] LOOP/)[1];
 assert.deepEqual([...tableList.matchAll(/'([^']+)'/g)].map(x=>x[1]).sort(),[...tables].sort());
 for(const [table,entry] of Object.entries(guardedTables)){
  const source=schema.match(new RegExp('model '+entry.model+' \\{[\\s\\S]*?\\n\\}'))?.[0];assert.ok(source,entry.model);
  assert.ok(source.includes('@@map("'+table+'")'),table);
  const cols=new Set(source.split('\n').map(l=>{
   const m=l.match(/^\s+(\w+)\s+\S+/);if(!m)return '';
   return l.match(/@map\("([^"]+)"\)/)?.[1]??m[1];
  }));
  for(const col of entry.columns)assert.ok(cols.has(col),table+'.'+col);
 }
 assert.equal(tables.length,23);
});
test('candidate preserves rollback-only identity and version-store provenance, no live migration/grant',()=>{
 assert.match(guard,/current_database\(\) <> 'erp_xp_budget_' \|\| token/);
 assert.match(guard,/current_setting\('server_version_num'\)::integer <> 170011/);
 assert.ok(guard.endsWith('ROLLBACK;\n'));
 assert.equal(blob(read('./xp-budget-version-store-candidate.sql')),'b1da083fdb802874666ef97e11b8cdad37b33b87');
 assert.doesNotMatch(guard,/^\s*GRANT\s/im);
 assert.match(guard,/BEFORE INSERT OR UPDATE OR DELETE ON public\.%I/);
 assert.match(guard,/BEFORE TRUNCATE ON public\.%I/);
 assert.match(guard,/AFTER INSERT OR UPDATE OR DELETE ON public.purchase_order_lines DEFERRABLE INITIALLY DEFERRED/);
 assert.match(guard,/REVOKE ALL ON TABLE public.xp_budget_writer_scopes FROM PUBLIC/);
});
function fixture({receipt,mutate,failCas,granted=true}={}){
 const projects=[b,a],versions=new Map([[a,0n],[b,0n]]),calls=[];
 const tx={async $queryRaw(parts,...args){
  const q=parts.join('?');let out;
  if(q.includes('current_setting')){calls.push('isolation');out=[{transaction_isolation:'serializable'}];}
  else if(q.includes('pg_try_advisory_xact_lock')){calls.push('lock:'+args[0].split(':').at(-1));out=[{acquired:true}];}
  else if(q.includes('xp_project_budget_version_read')){calls.push('read:'+args[1]);out=[{companyId:args[0],projectId:args[1],version:versions.get(args[1])}];}
  else if(q.includes('xp_project_budget_version_advance')){calls.push('cas:'+args[1]);if(args[1]===failCas)return [];
   assert.equal(args[2],versions.get(args[1]));versions.set(args[1],args[2]+1n);
   out=[{companyId:args[0],projectId:args[1],version:args[2]+1n}];
  }else if(q.includes('xp_budget_writer_scope_open')){
   calls.push('open');assert.deepEqual(args,[company,[a,b].join(',')]);assert.equal(versions.get(a),1n);assert.equal(versions.get(b),1n);
   out=receipt===undefined?[{companyId:company,projectIds:[a,b],transactionId:'1234'}]:receipt;
  }else throw Error('UNEXPECTED_QUERY');
  mutate?.(calls.at(-1),context,projects);return out;
 }};
 const context={tx,auth:{companyId:company,permissions:granted?['budget.cost.full_view']:[]},epoch:1n};
 const scope=async(t,ids)=>{assert.equal(t,tx);calls.push('scope');assert.deepEqual(ids,[a,b]);return true;};
 const evidence=async(t,ids)=>{assert.equal(t,tx);calls.push('evidence');return {affectedProjectIds:ids,value:'held'};};
 return {context,projects,calls,run:()=>open(context,projects,scope,evidence)};
}
test('opening uses exact common fence, canonical evidence/readback then one bound protected scope registration',async()=>{
 const f=fixture(),r=await f.run();
 assert.deepEqual(f.calls,['scope','isolation','lock:'+a,'lock:'+b,'read:'+a,'read:'+b,'cas:'+a,'cas:'+b,'evidence','read:'+a,'read:'+b,'open']);
 assert.deepEqual(r.lockedProjectIds,[a,b]);assert.equal(r.transactionId,'1234');assert.equal(r.writerFenceOpened,true);
 assert.equal(r.runtimeAdmission,false);assert.equal(r.completeBudgetAvailability,false);
});
test('scope denial and stale second CAS never open the database scope',async()=>{
 for(const f of [fixture({granted:false}),fixture({failCas:b})]){
  await assert.rejects(f.run(),/HOLD|RETRY/);assert.ok(!f.calls.includes('open'));
 }
});
test('malformed, duplicate, wrong scope, wrong Company and invalid xid receipts reject',async()=>{
 const valid={companyId:company,projectIds:[a,b],transactionId:'1234'};
 for(const receipt of [null,[],[valid,valid],[{...valid,companyId:foreign}],[{...valid,projectIds:[b,a]}],
 [{...valid,projectIds:[a]}],[{...valid,projectIds:[a,a]}],[{...valid,transactionId:'0'}],[{...valid,transactionId:1234}],
 [{...valid,transactionId:'18446744073709551616'}],[{...valid,transactionId:' 1234'}]]){
  const f=fixture({receipt});await assert.rejects(f.run(),/HOLD/);
 }
});
test('late loss of permission, Company, epoch, tx or locked Project scope aborts after awaited open',async()=>{
 for(const drift of [c=>c.auth.permissions=[],c=>c.auth.companyId=foreign,c=>c.epoch++,c=>c.tx={},
 (_c,ids)=>ids.pop()]){
  const f=fixture({mutate:(at,c,p)=>{if(at==='open')drift(c,p);}});
  await assert.rejects(f.run(),/HOLD/);
 }
});
