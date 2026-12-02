import test from 'node:test';
import assert from 'node:assert/strict';
import {rehearseMappedMasterBatch as batch} from './data-master-intake.mjs';
const companyCode='SYN_BATCH';
const active={companyCode,isActive:true};
function fixture(){
 const source={
  company:[{...active,companyName:'Synthetic company',baseCurrencyCode:'THB'}],
  uom:[{...active,uomCode:'EA',uomName:'Each',decimalPlaces:2}],
  supplier:[{...active,supplierCode:'SUP',supplierName:'Synthetic supplier',shortName:null}],
  employee:[{...active,employeeCode:'EMP',employeeName:'Synthetic employee',jobTitle:null}],
  material:[{...active,materialCode:'MAT',materialName:'Synthetic material',description:null,defaultUomCode:'EA',materialCategory:null}],
  documentType:[{...active,documentTypeCode:'DOC',documentTypeName:'Synthetic type'}],
  customer:[{...active,customerCode:'CUS',customerName:'Synthetic customer'}],
  status:[{...active,entityType:'PROJECT',statusCode:'OPEN'}],
  project:[{...active,projectCode:'P1',projectName:'Synthetic project',customerCode:'CUS',statusCode:'OPEN',contractValue:'90071992547409.93',contractCurrencyCode:'THB',plannedStartDate:'2026-01-01',plannedCompletionDate:'2026-12-31',location:null,description:null}],
  warehouse:[{...active,warehouseCode:'SITE',warehouseName:'Synthetic site',projectCode:'P1',isSiteWarehouse:true,location:null}],
  wbs:[{...active,projectCode:'P1',wbsCode:'W1',wbsName:'Synthetic work',parentWbsCode:null}],
  costCode:[{...active,costCode:'C1',costName:'Synthetic cost'}],
  boq:[{companyCode,projectCode:'P1',boqName:'Synthetic BOQ',currencyCode:'THB'}],
  boqSection:[{...active,projectCode:'P1',sectionCode:'S1',sectionName:'Synthetic section',sortOrder:0}],
  boqItem:[{...active,projectCode:'P1',sectionCode:'S1',itemCode:'I1',description:'Synthetic item',quantity:'2.50',uomCode:'EA',rate:'1.2345',wbsCode:'W1',costCode:'C1',sortOrder:0}],
 };
 const target=Object.fromEntries(Object.keys(source).map(k=>[k,[]]));target.company=structuredClone(source.company);target.status=structuredClone(source.status);target.supplier=[{...source.supplier[0],supplierCode:'KEEP'}];
 return {source,target};
}
function csv(source){return Object.fromEntries(Object.entries(source).map(([k,rows])=>{const cols=Object.keys(rows[0]);const encode=v=>'"'+String(v??'').replaceAll('"','""')+'"';return [k,[cols,...rows.map(r=>cols.map(c=>r[c]))].map(row=>row.map(encode).join(',')).join('\n')+'\n'];}));}
const prepare=(x)=>batch({companyCode,source:csv(x.source),target:x.target});
const run=(x,receipt)=>batch({companyCode,source:csv(x.source),target:x.target,receipt,expectedPlanFingerprint:receipt.planFingerprint});
test('canonical mapped CSV rehearsal covers all fifteen kinds, exact THB decimals and target-only preservation',()=>{const x=fixture(),before=structuredClone(x);const p=prepare(x);assert.equal(p.status,'SYNTHETIC_BATCH_PREPARED');assert.equal(p.inserted.supplier,1);assert.equal(p.inserted.employee,1);assert.equal(p.inserted.boqItem,1);assert.equal(p.inserted.company,0);assert.equal(p.inserted.status,0);const a=run(x,p);assert.equal(a.status,'SYNTHETIC_BATCH_REHEARSED');assert.equal(a.simulatedInsertCount,13);assert.equal(a.snapshot.project[0].contractValue,'90071992547409.93');assert.equal(a.snapshot.boqItem[0].rate,'1.2345');assert.deepEqual(a.snapshot.supplier.map(r=>r.supplierCode),['KEEP','SUP']);assert.deepEqual(x,before);assert.equal(a.writeCount,0);assert.equal(a.actualImport,false);const replay=run({...x,target:a.snapshot},p);assert.equal(replay.status,'SYNTHETIC_BATCH_REPLAY_NOOP');assert.equal(replay.simulatedInsertCount,0);});
test('actual canonical planner blocks warehouse, project and BOQ reference or precision defects',()=>{for(const mutate of [x=>x.source.warehouse[0].projectCode='OTHER',x=>x.source.warehouse[0].isSiteWarehouse=false,x=>x.source.boqItem[0].sectionCode='OTHER',x=>x.source.boqItem[0].quantity='2.501',x=>x.source.employee[0].companyCode='SYN_OTHER',x=>x.source.supplier[0].supplierName='=1+1']){const x=fixture();mutate(x);assert.equal(prepare(x).status,'HOLD');}});
test('canonical target conflict, changed source, changed target and partial replay hold',()=>{const x=fixture(),p=prepare(x);const changed=structuredClone(x);changed.source.employee[0].employeeName='Changed';assert.equal(run(changed,p).status,'HOLD');const drift=structuredClone(x);drift.target.supplier[0].supplierName='Changed';assert.equal(run(drift,p).status,'HOLD');const partial=structuredClone(x);partial.target.employee=structuredClone(x.source.employee);assert.equal(run(partial,p).status,'HOLD');const conflict=structuredClone(x);conflict.target.supplier=[{...x.source.supplier[0],supplierName:'Different'}];assert.equal(prepare(conflict).status,'HOLD');});
test('byte-equivalent mapped rows with changed CSV line endings require a new independent approval pin',()=>{const x=fixture(),p=prepare(x);assert.match(p.rawSourceFingerprint,/^[a-f0-9]{64}$/u);const reformatted=csv(x.source);reformatted.employee=reformatted.employee.replaceAll('\n','\r\n');const args={companyCode,source:reformatted,target:x.target};const q=batch(args);assert.equal(q.status,'SYNTHETIC_BATCH_PREPARED');assert.equal(q.sourceFingerprint,p.sourceFingerprint);assert.notEqual(q.rawSourceFingerprint,p.rawSourceFingerprint);assert.notEqual(q.planFingerprint,p.planFingerprint);assert.equal(batch({...args,receipt:p,expectedPlanFingerprint:p.planFingerprint}).status,'HOLD');});
