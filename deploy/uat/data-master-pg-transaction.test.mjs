import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {executeOwnedCanonicalMasterTransaction as execute,executeOwnedCanonicalMasterServiceTransaction as executeService} from './data-master-pg-transaction.mjs';
import {ownedCanonicalPlanFingerprint} from './data-owned-canonical-pin.mjs';
import {prepareSyntheticMasterTransaction as prepare} from './data-master-transaction.mjs';
const identity='1'.repeat(32),companyCode='SYN_PG_BIND',companyId=randomUUID();
const headers={company:'companyCode,companyName,baseCurrencyCode,isActive',uom:'companyCode,uomCode,uomName,decimalPlaces,isActive',supplier:'companyCode,supplierCode,supplierName,shortName,isActive',employee:'companyCode,employeeCode,employeeName,jobTitle,isActive',material:'companyCode,materialCode,materialName,description,defaultUomCode,materialCategory,isActive',documentType:'companyCode,documentTypeCode,documentTypeName,isActive',customer:'companyCode,customerCode,customerName,isActive',status:'companyCode,entityType,statusCode,isActive',project:'companyCode,projectCode,projectName,customerCode,statusCode,contractValue,contractCurrencyCode,plannedStartDate,plannedCompletionDate,location,description,isActive',warehouse:'companyCode,warehouseCode,warehouseName,projectCode,isSiteWarehouse,location,isActive',wbs:'companyCode,projectCode,wbsCode,wbsName,parentWbsCode,isActive',costCode:'companyCode,costCode,costName,isActive',boq:'companyCode,projectCode,boqName,currencyCode',boqSection:'companyCode,projectCode,sectionCode,sectionName,sortOrder,isActive',boqItem:'companyCode,projectCode,sectionCode,itemCode,description,quantity,uomCode,rate,wbsCode,costCode,sortOrder,isActive'};
const tables={units_of_measure:'uom',suppliers:'supplier',employees:'employee',materials:'material',document_types:'documentType',customers:'customer',status_definitions:'status',projects:'project',warehouses:'warehouse',wbs_elements:'wbs',cost_codes:'costCode',boqs:'boq',boq_sections:'boqSection',boq_items:'boqItem'};
function fixture(options={}){
 const source=Object.fromEntries(Object.entries(headers).map(([k,h])=>[k,h+'\n']));source.supplier+=companyCode+',SUP,Supplier,,true\n';
 let state=Object.fromEntries(Object.keys(headers).map(k=>[k,[]]));state.company=[{companyCode,companyName:'Fixture',baseCurrencyCode:'THB',isActive:true}];
 const receipt=prepare({companyCode,source,target:state});assert.equal(receipt.status,'SYNTHETIC_BATCH_PREPARED');
 let transactionCalls=0,reads=0,writes=0,activeTx;
 const prisma={$transaction:async(fn,opts)=>{transactionCalls++;assert.deepEqual(opts,{isolationLevel:'Serializable'});const working=structuredClone(state);const tx={
  $queryRaw:async(strings,...params)=>{const sql=strings.join('?');if(sql.includes('current_database'))return [{db:'data_intake_'+identity,identity:options.badFixture?'0'.repeat(32):identity,address:'127.0.0.1'}];assert.ok(sql.includes('public.companies'));assert.deepEqual(params,[companyCode]);return [{id:companyId,...working.company[0]}];},
  $queryRawUnsafe:async(sql,id)=>{assert.equal(id,companyId);if(sql.endsWith(' LIMIT 1'))return options.incident?[{id:randomUUID()}]:[];reads++;const table=/FROM public\.([a-z_]+) r/u.exec(sql)?.[1];assert.ok(tables[table]);assert.match(sql,/LIMIT 5001$/u);const k=tables[table];return options.excessRows&&k==='uom'?Array(5001).fill({}):working[k].map(({companyCode,...row})=>row);},
 };activeTx=tx;
 const value=await fn(tx);state=working;activeTx=undefined;return value;}};
 const canonicalCreate=async({tx,kind,row,companyId:bound})=>{assert.equal(tx,activeTx);assert.equal(bound,companyId);assert.equal(kind,'supplier');assert.equal(row.companyCode,companyCode);writes++;if(options.writerFail)throw Error('service failed');
 // Recording adapter only, not an ERP service: the test proves exact tx handoff.
 return options.badReadback?{created:true}:(fixtureStateWrite(tx,row),{created:true});};
 // Put a synthetic row in the recording transaction via its readback closure.
 // The fixture deliberately exposes no Prisma write methods to the adapter.
 function fixtureStateWrite(tx,row){const read=tx.$queryRawUnsafe;tx.$queryRawUnsafe=async(sql,id)=>{const v=await read(sql,id);if(/FROM public\.suppliers r/u.test(sql)){const {companyCode,...projected}=row;return [...v,projected];}return v;};}
 const input={url:'postgresql://fixture:synthetic@127.0.0.1:5432/data_intake_'+identity,identity,companyCode,expectedCompanyId:companyId,source,receipt,expectedPlanFingerprint:receipt.planFingerprint};
 input.expectedOwnedPlanFingerprint=ownedCanonicalPlanFingerprint(input);assert.ok(input.expectedOwnedPlanFingerprint);
 return {input,prisma,canonicalCreate,counts:()=>({transactionCalls,reads,writes})};
}
test('recording PostgreSQL contract binds all 14 projections and canonical callback to one Serializable transaction',async()=>{const x=fixture();const v=await execute(x.input,x);assert.equal(v.status,'SYNTHETIC_TRANSACTION_RECONCILED');assert.deepEqual(x.counts(),{transactionCalls:1,reads:28,writes:1});});
test('fixture marker, wrong Company ID, wrong URL and missing writer hold before any callback',async()=>{for(const [options,change] of [[{badFixture:true},{}],[{},{expectedCompanyId:randomUUID()}],[{},{url:'postgresql://fixture:synthetic@127.0.0.1:5432/retained'}]]){const x=fixture(options);assert.equal((await execute({...x.input,...change},x)).status,'HOLD');assert.equal(x.counts().writes,0);assert.equal(x.counts().reads,0);}const x=fixture();assert.equal((await execute(x.input,{prisma:x.prisma})).status,'HOLD');assert.equal(x.counts().transactionCalls,0);});
test('projection row bound, writer failure and missing same-transaction readback fail closed',async()=>{for(const options of [{excessRows:true},{incident:true},{writerFail:true},{badReadback:true}]){const x=fixture(options);assert.equal((await execute(x.input,x)).status,'HOLD');assert.equal(x.counts().writes,options.excessRows||options.incident?0:1);}});

test('explicit service path owns one transaction and reuses exact scoped snapshot/canonical callback',async()=>{
 const x=fixture();const old={NODE_ENV:process.env.NODE_ENV,DATA_INTAKE_CANONICAL_IMPORT_TEST:process.env.DATA_INTAKE_CANONICAL_IMPORT_TEST,DATA_INTAKE_FIXTURE_DATABASE_URL:process.env.DATA_INTAKE_FIXTURE_DATABASE_URL};
 const context={auth:{companyId}};
 const master={withOwnedCanonicalMasterCreateTransaction:async(ctx,target,work)=>{
  assert.equal(ctx,context);assert.deepEqual(target,{identity,companyCode,companyId});
  return x.prisma.$transaction(tx=>work({tx,canonicalCreate:(kind,row)=>x.canonicalCreate({tx,kind,row,companyCode,companyId})}),{isolationLevel:'Serializable'});
 }};
 try{
  process.env.NODE_ENV='test';process.env.DATA_INTAKE_CANONICAL_IMPORT_TEST='YES';process.env.DATA_INTAKE_FIXTURE_DATABASE_URL=x.input.url;
  assert.equal((await executeService(x.input,{master,context:{auth:{companyId:randomUUID()}}})).status,'HOLD');
  assert.equal(x.counts().transactionCalls,0);
  const result=await executeService(x.input,{master,context});assert.equal(result.status,'SYNTHETIC_TRANSACTION_RECONCILED');
  assert.deepEqual(x.counts(),{transactionCalls:1,reads:28,writes:1});
 }finally{for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
});
