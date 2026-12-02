import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {rehearseMappedMasterBatch as legacyBatch} from './data-master-intake.mjs';
import {prepareSyntheticMasterTransaction as batch,executeSyntheticMasterTransaction as execute} from './data-master-transaction.mjs';
const companyCode='SYN_TX',active={companyCode,isActive:true};
const rows={company:{...active,companyName:'Synthetic',baseCurrencyCode:'THB'},status:{...active,entityType:'PROJECT',statusCode:'OPEN'},uom:{...active,uomCode:'EA',uomName:'Each',decimalPlaces:2},customer:{...active,customerCode:'CUS',customerName:'Customer'},supplier:{...active,supplierCode:'SUP',supplierName:'Supplier',shortName:null},employee:{...active,employeeCode:'EMP',employeeName:'Employee',jobTitle:null},documentType:{...active,documentTypeCode:'DOC',documentTypeName:'Document'},costCode:{...active,costCode:'C',costName:'Cost'},material:{...active,materialCode:'MAT',materialName:'Material',description:null,defaultUomCode:'EA',materialCategory:null},project:{...active,projectCode:'P',projectName:'Project',customerCode:'CUS',statusCode:'OPEN',contractValue:'90071992547409.93',contractCurrencyCode:'THB',plannedStartDate:'2026-01-01',plannedCompletionDate:'2026-12-31',location:null,description:null},warehouse:{...active,warehouseCode:'WH',warehouseName:'Site',projectCode:'P',isSiteWarehouse:true,location:null},wbs:{...active,projectCode:'P',wbsCode:'Z_PARENT',wbsName:'Parent',parentWbsCode:null},boq:{companyCode,projectCode:'P',boqName:'BOQ',currencyCode:'THB'},boqSection:{...active,projectCode:'P',sectionCode:'S',sectionName:'Section',sortOrder:0},boqItem:{...active,projectCode:'P',sectionCode:'S',itemCode:'I',description:'Item',quantity:'2.50',uomCode:'EA',rate:'1.2345',wbsCode:'A_CHILD',costCode:'C',sortOrder:0}};
const kinds=Object.keys(rows);
const key=(k,r)=>JSON.stringify([r.companyCode,r.projectCode??null,...(k==='wbs'?[r.wbsCode]:k==='boqItem'?[r.itemCode]:k==='boqSection'?[r.sectionCode]:Object.keys(r).filter(f=>f.endsWith('Code')&&f!=='companyCode'&&f!=='projectCode').sort().map(f=>r[f]))]);
const csv=(k,values)=>{const cols=Object.keys(rows[k]);return [cols,...values.map(r=>cols.map(c=>r[c]))].map(r=>r.map(v=>'"'+String(v??'').replaceAll('"','""')+'"').join(',')).join('\n')+'\n';};
async function fixture(fn,options={}){
 const dir=mkdtempSync(join(tmpdir(),'erp-master-sqlite-')),db=new DatabaseSync(join(dir,'synthetic.sqlite')),identity=randomBytes(16).toString('hex');
 try{
  db.exec('CREATE TABLE fixture(identity TEXT PRIMARY KEY, company TEXT NOT NULL); CREATE TABLE records(company TEXT NOT NULL, kind TEXT NOT NULL, k TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(company,kind,k))');
  db.prepare('INSERT INTO fixture VALUES (?,?)').run(identity,companyCode);
  const insert=(kind,r)=>db.prepare('INSERT INTO records VALUES (?,?,?,?)').run(r.companyCode,kind,key(kind,r),JSON.stringify(r));
  insert('company',rows.company);insert('status',rows.status);insert('supplier',{...rows.supplier,supplierCode:'KEEP'});insert('supplier',{...rows.supplier,companyCode:'SYN_OTHER'});
  const snapshot=(company)=>Object.fromEntries(kinds.map(k=>[k,db.prepare('SELECT payload FROM records WHERE company=? AND kind=? ORDER BY k').all(company,k).map(x=>JSON.parse(x.payload))]));
  const source=Object.fromEntries(kinds.map(k=>[k,csv(k,k==='wbs'?[{...rows.wbs,wbsCode:'A_CHILD',wbsName:'Child',parentWbsCode:'Z_PARENT'},rows.wbs]:[rows[k]])]));
  const before=snapshot(companyCode),receipt=batch({companyCode,source,target:before});assert.equal(receipt.status,'SYNTHETIC_BATCH_PREPARED');
  const events=[];let writes=0;
  const adapter={transaction:async fn=>{db.exec('BEGIN IMMEDIATE');try{
   const out=await fn({proveFixture:async()=>{const p=db.prepare('SELECT identity,company FROM fixture').get();return {identity:p.identity,companyCode:p.company,disposable:true};},snapshot:async c=>snapshot(c),create:async(k,row,c)=>{
    assert.equal(c,companyCode);assert.equal(row.companyCode,c);events.push(k==='wbs'?row.wbsCode:k);writes++;
    if(k==='wbs'&&row.parentWbsCode)assert.ok(snapshot(c).wbs.some(r=>r.wbsCode===row.parentWbsCode));
    if(options.failAt===writes)throw Error('injected write failure');
    if(options.trimDecimals&&k==='boqItem')row.quantity='2.5';
    if(options.decimalDrift&&k==='project')row.contractValue='90071992547409.94';
    insert(k,options.corruptAt===writes?{...row,isActive:false}:row);return {created:true};
   }});if(options.failCommit)throw Error('injected commit failure');db.exec('COMMIT');return out;
  }catch(e){db.exec('ROLLBACK');throw e;}}};
  const input={identity,companyCode,source,receipt,expectedPlanFingerprint:receipt.planFingerprint};
  await fn({input,adapter,before,snapshot,events,writes:()=>writes,db});
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
}
test('real disposable SQLite transaction commits scoped batch in dependency order and exact replay is zero writes',()=>fixture(async x=>{const v=await execute(x.input,x.adapter);assert.equal(v.status,'SYNTHETIC_TRANSACTION_RECONCILED');assert.equal(v.simulatedInsertCount,14);assert.equal(v.afterFingerprint,x.input.receipt.afterFingerprint);assert.ok(x.events.indexOf('Z_PARENT')<x.events.indexOf('A_CHILD'));assert.ok(x.events.indexOf('customer')<x.events.indexOf('project'));assert.ok(x.events.indexOf('project')<x.events.indexOf('warehouse'));assert.ok(x.events.indexOf('boqSection')<x.events.indexOf('boqItem'));const saved=x.snapshot(companyCode);assert.equal(saved.project[0].contractValue,'90071992547409.93');assert.equal(saved.supplier.length,2);assert.equal(x.snapshot('SYN_OTHER').supplier.length,1);assert.equal((await execute(x.input,x.adapter)).status,'SYNTHETIC_TRANSACTION_REPLAY_NOOP');assert.equal(x.writes(),14);assert.deepEqual(x.snapshot(companyCode),saved);}));
test('mid-batch database writes roll back entirely after injected write failure',()=>fixture(async x=>{assert.equal((await execute(x.input,x.adapter)).status,'HOLD');assert.equal(x.writes(),6);assert.deepEqual(x.snapshot(companyCode),x.before);assert.equal(x.snapshot('SYN_OTHER').supplier.length,1);},{failAt:6}));
test('post-write reconciliation mismatch rolls back all persisted writes',()=>fixture(async x=>{assert.equal((await execute(x.input,x.adapter)).status,'HOLD');assert.equal(x.writes(),14);assert.deepEqual(x.snapshot(companyCode),x.before);},{corruptAt:3}));
test('commit failure does not publish success and rolls back the fixture',()=>fixture(async x=>{assert.equal((await execute(x.input,x.adapter)).status,'HOLD');assert.deepEqual(x.snapshot(companyCode),x.before);},{failCommit:true}));
test('wrong identity, wrong source byte pin and pre-existing target drift cannot write',()=>fixture(async x=>{assert.equal((await execute({...x.input,identity:'0'.repeat(32)},x.adapter)).status,'HOLD');const changed=structuredClone(x.input);changed.source.employee=changed.source.employee.replaceAll('\n','\r\n');assert.equal((await execute(changed,x.adapter)).status,'HOLD');x.db.prepare("UPDATE records SET payload=? WHERE company=? AND kind='supplier'").run(JSON.stringify({...rows.supplier,supplierCode:'KEEP',supplierName:'Changed'}),companyCode);assert.equal((await execute(x.input,x.adapter)).status,'HOLD');assert.equal(x.writes(),0);}));
test('persisted decimal scale may differ while exact numeric value and source bytes remain pinned',()=>fixture(async x=>{const v=await execute(x.input,x.adapter);assert.equal(v.status,'SYNTHETIC_TRANSACTION_RECONCILED');assert.equal(x.snapshot(companyCode).boqItem[0].quantity,'2.5');assert.equal((await execute(x.input,x.adapter)).status,'SYNTHETIC_TRANSACTION_REPLAY_NOOP');assert.equal(x.writes(),14);},{trimDecimals:true}));
test('one satang persisted drift rolls back; no floating point equivalence',()=>fixture(async x=>{assert.equal((await execute(x.input,x.adapter)).status,'HOLD');assert.deepEqual(x.snapshot(companyCode),x.before);},{decimalDrift:true}));
test('legacy in-memory receipt and invalid decimal scales cannot enter transaction mode',()=>fixture(async x=>{const legacy=legacyBatch({companyCode,source:x.input.source,target:x.before});assert.equal(legacy.status,'SYNTHETIC_BATCH_PREPARED');assert.equal((await execute({...x.input,receipt:legacy,expectedPlanFingerprint:legacy.planFingerprint},x.adapter)).status,'HOLD');const bad=structuredClone(x.input.source);bad.project=bad.project.replace('90071992547409.93','90071992547409.930');assert.equal(batch({companyCode,source:bad,target:x.before}).status,'HOLD');assert.equal(x.writes(),0);}));
