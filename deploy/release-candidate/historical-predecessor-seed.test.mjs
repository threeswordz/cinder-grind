import test from 'node:test';
import assert from 'node:assert/strict';
import {seedHistoricalPredecessor} from './historical-predecessor-seed.mjs';
const fixture=(kind,failAt=0)=>{
 const rows=[];let committed=false,transactions=0;
 const db={$queryRawUnsafe:async sql=>{assert.equal(sql,'SELECT current_database() AS name');return [{name:kind+'_'.concat('a'.repeat(32))}];},
 $transaction:async fn=>{transactions++;await fn({$executeRawUnsafe:async(sql,...args)=>{
 rows.push({sql,args});if(rows.length===failAt)throw Object.assign(new Error('SECRET_DO_NOT_LOG'),{code:'P2010',meta:{code:'42703'}});return 1;
 }});committed=true;}};
 return {db,rows,committed:()=>committed,transactions:()=>transactions};
};
test('receiving uses only predecessor columns and bound UUIDs in one transaction',async()=>{
 const f=fixture('receiving');await seedHistoricalPredecessor(f.db,'receiving');
 assert.equal(f.transactions(),1);assert.equal(f.committed(),true);
 assert.deepEqual(f.rows.map(x=>x.sql.match(/^INSERT INTO (\w+)/)[1]),['companies','customers','suppliers','users','projects','warehouses','purchase_orders','goods_receipts','daily_site_reports','daily_site_report_issues']);
 const po=f.rows[6],gr=f.rows[7];assert.doesNotMatch(po.sql,/scope_kind|display_number|discount_amount|RETURNING/);assert.doesNotMatch(gr.sql,/delivery_id|payload_hash|RETURNING/);
 assert.equal(gr.args[4],po.args[0]);assert.equal(gr.args[5],f.rows[5].args[0]);assert.equal(gr.args[6],f.rows[3].args[0]);
 for(const {sql,args} of f.rows){assert.doesNotMatch(sql,/DISABLE TRIGGER|session_replication_role|ON CONFLICT|RETURNING/);assert.ok(args.length);assert.ok(args.every(a=>!sql.includes(a)));}
});
test('FM03 retains original report/issue link without receiving tables',async()=>{
 const f=fixture('fm03');await seedHistoricalPredecessor(f.db,'fm03');
 assert.deepEqual(f.rows.map(x=>x.sql.match(/^INSERT INTO (\w+)/)[1]),['companies','customers','users','projects','daily_site_reports','daily_site_report_issues']);
 assert.equal(f.rows[5].args[1],f.rows[4].args[0]);assert.equal(f.committed(),true);
});
test('non-disposable database or wrong fixture kind stops before writes',async()=>{
 const f=fixture('production');await assert.rejects(seedHistoricalPredecessor(f.db,'receiving'));await assert.rejects(seedHistoricalPredecessor(f.db,'production'));
 assert.equal(f.transactions(),0);assert.equal(f.rows.length,0);
});
test('insert failure cannot commit or leak raw exception',async()=>{
 const f=fixture('receiving',7),logs=[],orig=console.error;console.error=(...args)=>logs.push(args.join(' '));
 try{await assert.rejects(seedHistoricalPredecessor(f.db,'receiving'));}finally{console.error=orig;}
 assert.equal(f.committed(),false);assert.equal(f.rows.length,7);assert.ok(logs.includes('RECEIVING_PREDECESSOR_SEED_FAILED_PHASE=PO'));assert.ok(logs.some(x=>x.endsWith('=42703')));assert.ok(logs.every(x=>!x.includes('SECRET_DO_NOT_LOG')));
});
