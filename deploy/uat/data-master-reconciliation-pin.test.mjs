import test from 'node:test';
import assert from 'node:assert/strict';
import {bindMasterPlan,checkMasterSourcePin,masterSourceFingerprint,masterTargetFingerprint} from './data-master-reconciliation-pin.mjs';
const kinds=['company','uom','supplier','employee','material','documentType','customer','status','project','warehouse','wbs','costCode','boq','boqSection','boqItem'];
const companyCode='SYN_TEST';
const fixture=()=>({companyCode,source:Object.fromEntries(kinds.map(k=>[k,'header\n'])),target:{...Object.fromEntries(kinds.map(k=>[k,[]])),supplier:[{companyCode,supplierCode:'S1',supplierName:'ชื่อ'},{companyCode,supplierCode:'S2',supplierName:'Other'}]},plan:{status:'SYNTHETIC_INSERT_PLAN_ONLY',counts:{},issues:[],writeCount:0,actualImport:false,productionAuthorized:false},mode:'fingerprint'});
const compare=(f,p)=>({...f,mode:'compare',expectedSourceFingerprint:p.sourceFingerprint,expectedTargetFingerprint:p.targetFingerprint});
test('matching retained pins bind exact source and target independently; order-independent target',()=>{
 const f=fixture(),p=bindMasterPlan(f);assert.equal(p.pinStatus,'CREATED');assert.match(p.sourceFingerprint,/^[a-f0-9]{64}$/);assert.match(p.targetFingerprint,/^[a-f0-9]{64}$/);
 const c=compare(f,p);c.target={...f.target,supplier:f.target.supplier.slice().reverse().map(row=>Object.fromEntries(Object.entries(row).reverse()))};
 assert.equal(bindMasterPlan(c).pinStatus,'MATCHED');assert.equal(p.writeCount,0);assert.equal(p.actualImport,false);assert.equal(p.productionAuthorized,false);
 assert(!JSON.stringify(p).includes('ชื่อ'));
});
test('same-count source or target drift rejected, including source formatting changes',()=>{
 const f=fixture(),p=bindMasterPlan(f),c=compare(f,p);
 assert.equal(bindMasterPlan({...c,source:{...f.source,project:'header\r\n'}}).issues[0].code,'MASTER_SOURCE_PIN_MISMATCH');
 assert.equal(bindMasterPlan({...c,target:{...f.target,supplier:f.target.supplier.map(r=>({...r,supplierName:'Changed'}))}}).issues[0].code,'MASTER_TARGET_PIN_MISMATCH');
 assert.equal(checkMasterSourcePin('SYN_OTHER',f.source,'compare',p.sourceFingerprint,p.targetFingerprint).issues[0].code,'MASTER_SOURCE_PIN_MISMATCH');
});
test('invalid pin, company, bundle, target values or held plan cannot produce matching evidence',()=>{
 const f=fixture(),p=bindMasterPlan(f),c=compare(f,p);
 assert.equal(bindMasterPlan({...c,expectedTargetFingerprint:undefined}).issues[0].code,'MASTER_PIN_INVALID');
 assert.equal(bindMasterPlan({...f,mode:'other'}).issues[0].code,'MASTER_PIN_MODE_INVALID');
 assert.equal(masterSourceFingerprint('REAL',f.source),null);assert.equal(masterSourceFingerprint(companyCode,{...f.source,extra:''}),null);
 assert.equal(masterTargetFingerprint(companyCode,{...f.target,supplier:[{companyCode:'SYN_OTHER'}]}),null);
 assert.equal(masterTargetFingerprint(companyCode,{...f.target,supplier:[{companyCode,value:{}}]}),null);
 const held={status:'HOLD',issues:[{code:'CONFLICT'}]};assert.deepEqual(bindMasterPlan({...f,plan:held}),held);
 assert.equal(bindMasterPlan({...f,plan:{...f.plan,writeCount:1}}).issues[0].code,'MASTER_PLAN_INVALID');
});

test('owned target pin binds exact fixture identity and physical Company UUID, not merely matching logical data',()=>{
 const f={...fixture(),targetIdentity:{identity:'a'.repeat(32),companyId:'11111111-1111-4111-8111-111111111111'}};
 const p=bindMasterPlan(f);assert.equal(p.pinStatus,'CREATED');assert.equal(bindMasterPlan(compare(f,p)).pinStatus,'MATCHED');
 for(const targetIdentity of [{...f.targetIdentity,identity:'b'.repeat(32)},{...f.targetIdentity,companyId:'22222222-2222-4222-8222-222222222222'}]){
  assert.equal(bindMasterPlan({...compare(f,p),targetIdentity}).issues[0].code,'MASTER_TARGET_PIN_MISMATCH');
 }
 assert.equal(bindMasterPlan({...f,targetIdentity:{identity:'invalid',companyId:f.targetIdentity.companyId}}).issues[0].code,'MASTER_TARGET_FINGERPRINT_INVALID');
 const unscoped=bindMasterPlan(fixture());assert.notEqual(unscoped.targetFingerprint,p.targetFingerprint);
 assert.equal(bindMasterPlan(compare(f,unscoped)).issues[0].code,'MASTER_TARGET_PIN_MISMATCH');
 assert.doesNotMatch(JSON.stringify(p),/11111111|aaaaaaaaaaaaaaaa/);
});
