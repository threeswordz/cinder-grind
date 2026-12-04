import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
const require=createRequire(import.meta.url);
const src='../../apps/api/src/accounting/';
const dist='../../apps/api/dist/accounting/';
const entries={
 'acc02-three-way-evidence':['apMatch','assertReplay'],
 'acc02-prior-invoice-evidence':['priorInvoiceEvidence'],
 'acc02-linked-snapshot-evidence':['linkedSnapshotEvidence'],
 'acc02-canonical-read-adapter':['canonicalAccountingDecimal','pinAccountingAuth','accountingReadActor','accountingReadTransaction','readCanonicalAp','recheckCanonicalAp'],
 'acc06-asset-register-evidence':['assetEvidence'],
 'acc06-canonical-read-adapter':['readCanonicalAsset','recheckCanonicalAsset']
};
for(const [name,keys] of Object.entries(entries)){
 test('compiled CommonJS and legacy ESM entry share exact functions: '+name,async()=>{
  const compiled=require(dist+name+'.js'),bridge=await import(src+name+'.mjs');
  assert.deepEqual(Object.keys(compiled).sort(),[...keys].sort());
  assert.deepEqual(Object.keys(bridge).sort(),[...keys].sort());
  for(const k of keys){assert.equal(typeof compiled[k],'function');assert.equal(bridge[k],compiled[k])}
 });
}
const ap=require(dist+'acc02-canonical-read-adapter.js');
const asset=require(dist+'acc06-canonical-read-adapter.js');
const auth={companyId:'c',userId:'u',sessionId:'sess',email:'test@example.invalid',displayName:'Synthetic',csrfTokenHash:'synthetic',roleCodes:['FINANCE_MANAGER'],permissions:['finance.supplier_invoice.view','equipment.equipment.view']};
const scope={companyId:'c',projectId:'p',supplierId:'s',currencyCode:'THB'};
const stamp='2026-12-01T00:00:00.000Z';
function fixture(){
 const db=new DatabaseSync(':memory:');
 db.exec('CREATE TABLE records (kind TEXT NOT NULL,id TEXT NOT NULL,doc TEXT NOT NULL,PRIMARY KEY(kind,id))');
 const put=(kind,doc)=>db.prepare('INSERT OR REPLACE INTO records VALUES(?,?,?)').run(kind,doc.id,JSON.stringify(doc));
 const rows=(kind)=>db.prepare('SELECT doc FROM records WHERE kind=? ORDER BY id').all(kind).map(r=>JSON.parse(r.doc));
 const digest=()=>JSON.stringify(db.prepare('SELECT * FROM records ORDER BY kind,id').all());
 const dated=(r)=>({...r,updatedAt:new Date(r.updatedAt)});
 put('invoice',{...scope,id:'inv',state:'DRAFT',totalAmount:'5',updatedAt:stamp});
 put('item',{id:'i',companyId:'c',projectId:'p',supplierInvoiceId:'inv',purchaseOrderLineId:null,goodsReceiptItemId:null,amount:'5',updatedAt:stamp});
 put('equipment',{id:'e',companyId:'c',equipmentCode:'CG12345'});
 put('assignment',{id:'a',companyId:'c',equipmentId:'e',projectId:'p',assignedFrom:'2020-01-01',assignedTo:null,updatedAt:stamp});
 put('version',{id:'v1',companyId:'c',equipmentId:'e',equipmentCode:'CG12345',version:1,previousVersionId:null,purchaseDate:'2026-01-01',acquisitionValueTHB:'100.01',evidenceReference:'synthetic',recordedBaseLocation:null,reason:'initial',recordedByUserId:'u',createdAt:stamp,createdAtExact:'2026-12-01T00:00:00.000000Z'});
 const calls=[];let rejectGuard=false;
 const tx={
  $executeRaw:async(strings,...values)=>{assert.equal(strings.join(''),'SET TRANSACTION READ ONLY');assert.deepEqual(values,[]);if(rejectGuard)throw Error('guard rejected');db.exec('PRAGMA query_only=ON')},
  $queryRaw:async(strings,...values)=>{
   if(strings.join('').startsWith('SELECT current_setting'))return [{readOnly:db.prepare('PRAGMA query_only').get().query_only===1?'on':'off',isolation:'repeatable read'}];
   assert.match(strings.join('?'),/FROM equipment_asset_register_versions\s+WHERE company_id=\?::uuid AND equipment_id=\?::uuid/);assert.deepEqual(values,['c','e']);
   calls.push('versions');return rows('version').map(r=>({...r,createdAt:new Date(r.createdAt)}));
  },
  userSession:{findFirst:async()=>({user:{employee:{companyId:'c',isActive:true},userRoles:[{companyId:'c',role:{companyId:'c',isActive:true,roleCode:'FINANCE_MANAGER',rolePermissions:auth.permissions.map(permissionCode=>({permission:{permissionCode}}))}}]}})},
  supplierInvoice:{findFirst:async q=>{assert.deepEqual(q.where,{id:'inv',companyId:'c',projectId:'p'});calls.push('invoice');return dated(rows('invoice')[0])}},
  supplierInvoiceItem:{findMany:async q=>{assert.deepEqual(q.where,{companyId:'c',projectId:'p',supplierInvoiceId:'inv'});return rows('item').map(dated)}},
  equipment:{findFirst:async q=>{assert.deepEqual(q.where,{id:'e',companyId:'c'});return rows('equipment')[0]}},
  equipmentAssignment:{findMany:async q=>{assert.equal(q.where.companyId,'c');assert.equal(q.where.equipmentId,'e');const source=rows('assignment');return q.select.id?source.map(r=>({...dated(r),assignedFrom:new Date(r.assignedFrom+'T00:00:00Z'),assignedTo:r.assignedTo===null?null:new Date(r.assignedTo+'T00:00:00Z')})):source.map(r=>({projectId:r.projectId}))}}
 };
 const prisma={$transaction:async(fn,opts)=>{assert.deepEqual(opts,{isolationLevel:'RepeatableRead'});db.exec('BEGIN');try{const result=await fn(tx);db.exec('COMMIT');calls.push('commit');return result}catch(e){db.exec('ROLLBACK');calls.push('rollback');throw e}finally{db.exec('PRAGMA query_only=OFF')}}};
 const access={canAccessAll:()=>false,assertAccess:async(a,p,t)=>{assert.equal(t,tx);assert.equal(a.companyId,'c');assert.equal(p,'p');assert.ok(Object.isFrozen(a.permissions));calls.push('access')}};
 return {db,put,rows,digest,calls,prisma,access,rejectGuard:()=>{rejectGuard=true}};
}
function use(name,fn){test(name,async()=>{const f=fixture();try{await fn(f)}finally{f.db.close()}})}
use('compiled AP function reads and rechecks exact amounts through guarded transaction',async f=>{
 const before=f.digest(),e=await ap.readCanonicalAp(f.prisma,f.access,auth,'p','inv');
 assert.equal(e.current.invoiceTotal,'5.00');assert.equal(e.current.rows[0].linkEvidence,'UNLINKED');assert.equal(e.matchApproved,false);
 assert.deepEqual(await ap.recheckCanonicalAp(f.prisma,f.access,auth,'p','inv',e),e);assert.equal(f.digest(),before);
});
use('compiled asset function reads exact version and assignment date through guarded transaction',async f=>{
 const before=f.digest(),e=await asset.readCanonicalAsset(f.prisma,f.access,auth,'e');
 assert.equal(e.current.acquisitionValueTHB,'100.01');assert.equal(e.assignmentPins[0].assignedFrom,'2020-01-01');assert.equal(e.depreciationCalculated,false);assert.ok(f.calls.indexOf('access')<f.calls.indexOf('versions'));
 assert.deepEqual(await asset.recheckCanonicalAsset(f.prisma,f.access,auth,'e',e),e);assert.equal(f.digest(),before);
});
use('compiled rechecks reject persisted amount and assignment drift',async f=>{
 const a=await ap.readCanonicalAp(f.prisma,f.access,auth,'p','inv'),b=await asset.readCanonicalAsset(f.prisma,f.access,auth,'e');
 f.put('invoice',{...f.rows('invoice')[0],totalAmount:'5.01'});f.put('item',{...f.rows('item')[0],amount:'5.01'});f.put('assignment',{...f.rows('assignment')[0],assignedFrom:'2020-01-02'});
 const before=f.digest();await assert.rejects(ap.recheckCanonicalAp(f.prisma,f.access,auth,'p','inv',a),/EVIDENCE_CHANGED/);await assert.rejects(asset.recheckCanonicalAsset(f.prisma,f.access,auth,'e',b),/EVIDENCE_CHANGED/);assert.equal(f.digest(),before);
});
use('compiled guard rejects actual SQLite mutation and rolls back without data loss',async f=>{
 const before=f.digest();await assert.rejects(ap.accountingReadTransaction(f.prisma,async()=>f.db.prepare("DELETE FROM records WHERE kind='invoice'").run()),/readonly/i);assert.equal(f.digest(),before);assert.equal(f.calls.at(-1),'rollback');
});
use('compiled guard rejection cannot fall back to source access',async f=>{
 f.rejectGuard();await assert.rejects(ap.readCanonicalAp(f.prisma,f.access,auth,'p','inv'),/guard rejected/);assert.deepEqual(f.calls,['rollback']);
});
