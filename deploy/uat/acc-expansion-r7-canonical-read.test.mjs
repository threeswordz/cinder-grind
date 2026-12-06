import test from 'node:test';
import assert from 'node:assert/strict';
import {readCanonicalAp,recheckCanonicalAp,recheckCanonicalSyntheticAp} from '../../apps/api/src/accounting/acc02-canonical-read-adapter.mjs';
import {readCanonicalAsset,recheckCanonicalAsset} from '../../apps/api/src/accounting/acc06-canonical-read-adapter.mjs';
const d=()=>new Date('2026-12-01T01:02:03.123Z');
const assignmentRows=(active,history)=>history.map((a,i)=>({id:'assignment-'+a.projectId,companyId:'c',equipmentId:'e',projectId:a.projectId,assignedFrom:new Date('2000-01-01T00:00:00Z'),assignedTo:active.some(x=>x.projectId===a.projectId)?null:new Date('2001-01-01T00:00:00Z'),updatedAt:new Date('2026-12-01T00:00:00Z')}));
function fixture(){
 const sc={companyId:'c',projectId:'p',supplierId:'s',currencyCode:'THB'};
 const h={...sc,id:'inv',state:'DRAFT',totalAmount:'5.00',updatedAt:d()};
 const item={id:'i',companyId:'c',projectId:'p',supplierInvoiceId:'inv',purchaseOrderLineId:'pl',goodsReceiptItemId:'r1',amount:'5',updatedAt:d()};
 const po={id:'pl',purchaseOrderId:'po',materialId:'m',uomId:'u',quantity:'5',unitPrice:'2.5',amount:'12.5',updatedAt:d(),purchaseOrder:{...sc,id:'po',scopeKind:'SINGLE_PROJECT',revisionNo:2,updatedAt:d()}};
 const gr={id:'r1',goodsReceiptId:'g1',purchaseOrderLineId:'pl',materialId:'m',uomId:'u',quantity:'2',createdAt:d(),goodsReceipt:{id:'g1',companyId:'c',projectId:'p',supplierId:'s',purchaseOrderId:'po',updatedAt:d(),postedAt:d(),reversedAt:null}};
 const gr2={...gr,id:'r2',goodsReceiptId:'g2',quantity:'1.5',goodsReceipt:{...gr.goodsReceipt,id:'g2'}};
 const prior={...item,id:'old-i',supplierInvoiceId:'old',purchaseOrderLineId:null,goodsReceiptItemId:'r2',amount:'3.75',supplierInvoice:{...h,id:'old',state:'APPROVED'}};
 const v={id:'v1',companyId:'c',equipmentId:'e',equipmentCode:'CG12345',version:1,previousVersionId:null,purchaseDate:'2026-01-01',acquisitionValueTHB:'100.01',evidenceReference:'doc',recordedBaseLocation:null,reason:'initial',recordedByUserId:'u',createdAt:d(),createdAtExact:'2026-12-01T01:02:03.123456Z'};
 return {h,items:[item],pos:[po],linked:[gr],allGr:[{...gr,goodsReceipt:{...gr.goodsReceipt}},gr2],prior:[prior],equipment:{id:'e',companyId:'c',equipmentCode:'CG12345'},active:[{projectId:'p'}],assignments:[{projectId:'historic'},{projectId:'p'}],versions:[v],session:{user:{employee:{companyId:'c',isActive:true},userRoles:[{companyId:'c',role:{companyId:'c',isActive:true,roleCode:'FINANCE_MANAGER',rolePermissions:['finance.supplier_invoice.view','equipment.equipment.view'].map(permissionCode=>({permission:{permissionCode}}))}}]}},auth:{companyId:'c',userId:'u',sessionId:'sess',roleCodes:['FINANCE_MANAGER'],permissions:['finance.supplier_invoice.view','equipment.equipment.view']}};
}
function fake(s){
 const calls=[];const q=(name,value)=>async arg=>{calls.push([name,arg]);return value()};
 const tx={userSession:{findFirst:q('session',()=>s.session)},supplierInvoice:{findFirst:q('header',()=>s.h)},supplierInvoiceItem:{findMany:async arg=>{const prior=typeof arg.where.supplierInvoiceId==='object';calls.push([prior?'prior':'items',arg]);return prior?s.prior:s.items}},goodsReceiptItem:{findMany:async arg=>{const linked=!!arg.where.id;calls.push([linked?'linked':'allGr',arg]);return linked?s.linked:s.allGr}},purchaseOrderLine:{findMany:q('po',()=>s.pos)},purchaseOrder:{findMany:q('approvedPo',()=>s.approvedPos??[])},equipment:{findFirst:q('equipment',()=>s.equipment)},equipmentAssignment:{findMany:async arg=>{if(arg.select.id){calls.push(['assignmentRows',arg]);return assignmentRows(s.active,s.assignments)}const active=!!arg.where.OR;calls.push([active?'active':'assignments',arg]);return active?s.active:s.assignments}},$executeRaw:async(strings,...values)=>{assert.equal(strings.join(''),'SET TRANSACTION READ ONLY');assert.deepEqual(values,[])},$queryRaw:async(strings,...values)=>{if(strings.join('').startsWith('SELECT current_setting')){assert.deepEqual(values,[]);return [{readOnly:'on',isolation:'repeatable read'}]}calls.push(['versions',{sql:strings.join('?'),values}]);return s.versions}};
 const prisma={$transaction:async(fn,opts)=>{calls.push(['tx',opts]);return fn(tx)}};
 const access={assertAccess:async(a,p,t)=>{assert.equal(t,tx);calls.push(['access',p]);if(s.denyProject===p)throw Error('PROJECT_ACCESS_DENIED')},canAccessAll:()=>!!s.allAccess};
 return {calls,prisma,access};
}
const runAp=(s,f=fake(s))=>readCanonicalAp(f.prisma,f.access,s.auth,'p','inv');
const runAsset=(s,f=fake(s))=>readCanonicalAsset(f.prisma,f.access,s.auth,'e');
const apBad=async(edit)=>{const s=fixture();edit(s);await assert.rejects(runAp(s),/ACC02_|ACC_EXPANSION_READ_DENIED|PROJECT_ACCESS_DENIED/)};
const assetBad=async(edit)=>{const s=fixture();edit(s);await assert.rejects(runAsset(s),/ACC06_|ACC_EXPANSION_READ_DENIED|PROJECT_ACCESS_DENIED/)};
const get=(f,name)=>f.calls.find(x=>x[0]===name)[1];
test('AP canonical mapping and exact scoped queries',async()=>{
 const s=fixture(),f=fake(s),e=await runAp(s,f);
 assert.deepEqual(f.calls.map(x=>x[0]),['tx','session','access','header','items','linked','po','allGr','prior']);
 assert.deepEqual(get(f,'tx'),{isolationLevel:'RepeatableRead'});
 assert.deepEqual(get(f,'header').where,{id:'inv',companyId:'c',projectId:'p'});
 assert.deepEqual(get(f,'items').where,{companyId:'c',projectId:'p',supplierInvoiceId:'inv'});
 assert.deepEqual(get(f,'linked').where,{id:{in:['r1']},goodsReceipt:{companyId:'c',projectId:'p',supplierId:'s'}});
 assert.deepEqual(get(f,'po').where,{id:{in:['pl']},purchaseOrder:{companyId:'c',projectId:'p',supplierId:'s',currencyCode:'THB',scopeKind:'SINGLE_PROJECT'}});
 assert.deepEqual(get(f,'allGr').where,{purchaseOrderLineId:{in:['pl']},goodsReceipt:{companyId:'c',projectId:'p',supplierId:'s'}});
 assert.deepEqual(get(f,'prior').where,{companyId:'c',projectId:'p',supplierInvoiceId:{not:'inv'},supplierInvoice:{companyId:'c',projectId:'p',supplierId:'s',currencyCode:'THB'},OR:[{purchaseOrderLineId:{in:['pl']}},{goodsReceiptItemId:{in:['r1','r2']}}]});
 for(const n of ['items','linked','po','allGr','prior']){assert.equal(get(f,n).take,1001);assert.deepEqual(get(f,n).orderBy,{id:'asc'})}
 assert.equal(e.current.comparisons[0].invoiceMinusLinkedValue,'0.00000000');assert.equal(e.prior.rows[0].amount,'3.75');assert.equal(e.current.invoiceQuantityAvailable,false);assert.equal(e.databaseCompletenessProven,false);assert.equal(e.journalPosted,false);
});
test('AP live session predicates',async()=>{const s=fixture(),f=fake(s);await runAp(s,f);const w=get(f,'session').where;assert.equal(w.id,'sess');assert.equal(w.userId,'u');assert.equal(w.revokedAt,null);assert.ok(w.expiresAt.gt instanceof Date);assert.deepEqual(w.user,{companyId:'c',isActive:true,company:{isActive:true}})});
test('AP missing permission before database read',async()=>{const s=fixture();s.auth.permissions=[];const f=fake(s);await assert.rejects(runAp(s,f),/READ_DENIED/);assert.deepEqual(f.calls.map(x=>x[0]),['tx'])});
test('AP revoked session no invoice read',async()=>{const s=fixture();s.session=null;const f=fake(s);await assert.rejects(runAp(s,f),/READ_DENIED/);assert.deepEqual(f.calls.map(x=>x[0]),['tx','session'])});
test('AP detached employee',()=>apBad(s=>s.session.user.employee=null));
test('AP foreign employee',()=>apBad(s=>s.session.user.employee.companyId='x'));
test('AP removed live permission',()=>apBad(s=>s.session.user.userRoles[0].role.rolePermissions=[]));
test('AP inactive role',()=>apBad(s=>s.session.user.userRoles[0].role.isActive=false));
test('AP project denial before invoice query',async()=>{const s=fixture();s.denyProject='p';const f=fake(s);await assert.rejects(runAp(s,f),/PROJECT_ACCESS_DENIED/);assert.deepEqual(f.calls.map(x=>x[0]),['tx','session','access'])});
test('AP foreign header',()=>apBad(s=>s.h.projectId='x'));
test('AP wrong header ID',()=>apBad(s=>s.h.id='x'));
test('AP unsupported currency',()=>apBad(s=>s.h.currencyCode='USD'));
test('AP no invoice items',()=>apBad(s=>s.items=[]));
test('AP cross-project item',()=>apBad(s=>s.items[0].projectId='x'));
test('AP missing linked GR',()=>apBad(s=>s.linked=[]));
test('AP extra linked GR',()=>apBad(s=>s.linked.push({...s.linked[0],id:'extra'})));
test('AP missing PO',()=>apBad(s=>s.pos=[]));
test('AP foreign supplier PO',()=>apBad(s=>s.pos[0].purchaseOrder.supplierId='x'));
test('AP multi-project PO held',()=>apBad(s=>s.pos[0].purchaseOrder.scopeKind='MULTI_PROJECT'));
test('AP prior GR inconsistent',()=>apBad(s=>s.allGr[0].quantity='3'));
test('AP current GR missing in all-GR query',()=>apBad(s=>s.allGr.shift()));
test('AP foreign prior row',()=>apBad(s=>s.prior[0].companyId='x'));
test('AP prior invoice foreign supplier',()=>apBad(s=>s.prior[0].supplierInvoice.supplierId='x'));
test('AP prior cannot include current',()=>apBad(s=>{s.prior[0].supplierInvoiceId='inv';s.prior[0].supplierInvoice.id='inv'}));
test('AP current overflow fails',()=>apBad(s=>s.items=Array.from({length:1001},(_,i)=>({...s.items[0],id:'i'+i}))));
test('AP prior overflow fails',()=>apBad(s=>s.prior=Array.from({length:1001},(_,i)=>({...s.prior[0],id:'i'+i}))));
test('AP Decimal string mapping',async()=>{const s=fixture();s.h.totalAmount={toString:()=> '5.00'};assert.equal((await runAp(s)).current.invoiceTotal,'5.00')});
test('AP Number input rejected',()=>apBad(s=>s.items[0].amount=5));
test('AP GR-only link resolves PO',async()=>{const s=fixture();s.items[0].purchaseOrderLineId=null;assert.equal((await runAp(s)).current.rows[0].poLineId,'pl')});
test('AP unlinked invoice never broad-queries sources',async()=>{const s=fixture();s.items[0].purchaseOrderLineId=null;s.items[0].goodsReceiptItemId=null;const f=fake(s),e=await runAp(s,f);assert.equal(e.current.rows[0].linkEvidence,'UNLINKED');assert.deepEqual(f.calls.map(x=>x[0]),['tx','session','access','header','items'])});
test('AP reread deterministic and item pin drift observable',async()=>{const s=fixture(),e=await runAp(s);assert.deepEqual(await runAp(s),e);s.prior[0].updatedAt=new Date('2026-12-02T00:00:00Z');assert.notDeepEqual(await runAp(s),e)});
test('asset historical Project checks precede exact SQL binds',async()=>{const s=fixture(),f=fake(s),e=await runAsset(s,f);assert.deepEqual(f.calls.map(x=>x[0]),['tx','session','equipment','active','assignments','access','access','assignmentRows','versions']);assert.deepEqual(get(f,'equipment').where,{id:'e',companyId:'c'});assert.deepEqual(get(f,'assignments').where,{companyId:'c',equipmentId:'e'});assert.equal(get(f,'assignments').take,101);const q=get(f,'versions');assert.deepEqual(q.values,['c','e']);assert.match(q.sql,/WHERE company_id=\?::uuid AND equipment_id=\?::uuid/);assert.match(q.sql,/ORDER BY version DESC LIMIT 101/);assert.equal(e.current.acquisitionValueTHB,'100.01');assert.equal(e.sourceTimestampPins[0].createdAtExact,'2026-12-01T01:02:03.123456Z');assert.equal(e.depreciationCalculated,false);assert.equal(e.databaseCompletenessProven,false)});
test('asset historic access denial prevents version read',async()=>{const s=fixture();s.denyProject='historic';const f=fake(s);await assert.rejects(runAsset(s,f),/PROJECT_ACCESS_DENIED/);assert.ok(!f.calls.some(x=>x[0]==='versions'))});
test('asset unauthorized live role denied',()=>assetBad(s=>{s.auth.roleCodes=['OTHER'];s.session.user.userRoles[0].role.roleCode='OTHER'}));
test('asset revoked session before equipment',async()=>{const s=fixture();s.session=null;const f=fake(s);await assert.rejects(runAsset(s,f),/READ_DENIED/);assert.deepEqual(f.calls.map(x=>x[0]),['tx','session'])});
test('asset foreign equipment',()=>assetBad(s=>s.equipment.companyId='x'));
test('asset non-CG equipment',()=>assetBad(s=>s.equipment.equipmentCode='ABC'));
test('asset no assignments requires all scope',()=>assetBad(s=>{s.active=[];s.assignments=[]}));
test('asset no assignments with all scope',async()=>{const s=fixture();s.active=[];s.assignments=[];s.allAccess=true;assert.equal((await runAsset(s)).current.id,'v1')});
test('asset duplicate assignment fails',()=>assetBad(s=>s.assignments.push(s.assignments[0])));
test('asset historical scope overflow',()=>assetBad(s=>s.assignments=Array.from({length:101},(_,i)=>({projectId:'p'+i}))));
test('asset version overflow',()=>assetBad(s=>s.versions=Array.from({length:101},(_,i)=>({...s.versions[0],id:'v'+i}))));
test('asset foreign history',()=>assetBad(s=>s.versions[0].companyId='x'));
test('asset wrong code snapshot',()=>assetBad(s=>s.versions[0].equipmentCode='CG00000'));
test('asset descending version gap',()=>assetBad(s=>s.versions[0].version=2));
test('asset exact timestamp inconsistent',()=>assetBad(s=>s.versions[0].createdAtExact='2026-12-01T01:02:03.124456Z'));
test('asset microsecond drift observable',async()=>{const s=fixture(),e=await runAsset(s);s.versions[0].createdAtExact='2026-12-01T01:02:03.123457Z';assert.notDeepEqual(await runAsset(s),e)});
test('asset empty register not fabricated',async()=>{const s=fixture();s.versions=[];assert.equal((await runAsset(s)).current,null)});
test('asset multiple versions predecessor order',async()=>{const s=fixture();s.versions.unshift({...s.versions[0],id:'v2',version:2,previousVersionId:'v1',acquisitionValueTHB:'110'});const e=await runAsset(s);assert.deepEqual(e.history.map(x=>x.id),['v1','v2']);assert.equal(e.current.acquisitionValueTHB,'110.00')});

test('asset current/future open predicate uses canonical Bangkok date boundary',async()=>{
 const s=fixture(),f=fake(s);await runAsset(s,f);const a=get(f,'active');
 assert.equal(a.take,3);assert.equal(a.where.companyId,'c');assert.equal(a.where.equipmentId,'e');
 assert.deepEqual(a.where.OR[0],{assignedTo:null});
 const day=a.where.OR[1].assignedFrom.lte;
 assert.ok(day instanceof Date);assert.equal(day.toISOString().slice(0,10),new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()));
 assert.equal(a.where.OR[1].assignedTo.gte.toISOString(),day.toISOString());
});
test('asset historical-only membership cannot bypass current scope gate',async()=>{
 const s=fixture();s.active=[];const f=fake(s);await assert.rejects(runAsset(s,f),/READ_DENIED/);
 assert.deepEqual(f.calls.map(x=>x[0]),['tx','session','equipment','active']);
});
test('asset historical-only all-scope actor still checks historic projects',async()=>{
 const s=fixture();s.active=[];s.allAccess=true;s.denyProject='historic';const f=fake(s);
 await assert.rejects(runAsset(s,f),/PROJECT_ACCESS_DENIED/);assert.ok(!f.calls.some(x=>x[0]==='versions'));
});
test('asset active assignment overflow is held',()=>assetBad(s=>s.active=[{projectId:'p'},{projectId:'historic'},{projectId:'p3'}]));
test('asset active assignment absent from history is held',()=>assetBad(s=>s.active=[{projectId:'missing'}]));
test('AP recheck uses a fresh transaction and returns exact unchanged evidence',async()=>{
 const s=fixture(),e=await runAp(s),f=fake(s);
 assert.deepEqual(await recheckCanonicalAp(f.prisma,f.access,s.auth,'p','inv',e),e);
 assert.equal(f.calls[0][0],'tx');
});
test('AP recheck rejects altered earlier receipt without modifying old evidence',async()=>{
 const s=fixture(),e=await runAp(s),before=JSON.stringify(e);s.allGr[1].quantity='1.6';const f=fake(s);
 await assert.rejects(recheckCanonicalAp(f.prisma,f.access,s.auth,'p','inv',e),/EVIDENCE_CHANGED/);
 assert.equal(JSON.stringify(e),before);
});
test('AP recheck revalidates revoked actor',async()=>{
 const s=fixture(),e=await runAp(s);s.session=null;const f=fake(s);
 await assert.rejects(recheckCanonicalAp(f.prisma,f.access,s.auth,'p','inv',e),/READ_DENIED/);
 assert.deepEqual(f.calls.map(x=>x[0]),['tx','session']);
});
test('asset recheck returns exact unchanged evidence after scoped reread',async()=>{
 const s=fixture(),e=await runAsset(s),f=fake(s);assert.deepEqual(await recheckCanonicalAsset(f.prisma,f.access,s.auth,'e',e),e);
 assert.ok(f.calls.some(x=>x[0]==='versions'));
});
test('asset recheck rejects newly appended version and retains old evidence',async()=>{
 const s=fixture(),e=await runAsset(s),before=JSON.stringify(e);
 s.versions.unshift({...s.versions[0],id:'v2',version:2,previousVersionId:'v1'});const f=fake(s);
 await assert.rejects(recheckCanonicalAsset(f.prisma,f.access,s.auth,'e',e),/EVIDENCE_CHANGED/);assert.equal(JSON.stringify(e),before);
});
test('asset recheck cannot reuse prior scope after access loss',async()=>{
 const s=fixture(),e=await runAsset(s);s.denyProject='historic';const f=fake(s);
 await assert.rejects(recheckCanonicalAsset(f.prisma,f.access,s.auth,'e',e),/PROJECT_ACCESS_DENIED/);assert.ok(!f.calls.some(x=>x[0]==='versions'));
});

test('R10 asset assignment population mismatch fails before history read',async()=>{const s=fixture(),f=fake(s);const orig=f.prisma.$transaction;f.prisma.$transaction=(fn,opts)=>orig(tx=>{const read=tx.equipmentAssignment.findMany;tx.equipmentAssignment.findMany=async q=>q.select.id?[]:read(q);return fn(tx)},opts);await assert.rejects(runAsset(s,f),/ACC06_CANONICAL_SOURCE_INVALID/);assert.ok(!f.calls.some(x=>x[0]==='versions'))});
test('R10 asset active count mismatch fails closed',async()=>{const s=fixture();s.active.push({projectId:'p'});await assert.rejects(runAsset(s),/ACC06_CANONICAL_SOURCE_INVALID/)});

test('R10 rejects conflicting lifecycle across distinct items of same GR header',async()=>{
 const s=fixture(),po=s.pos[0],gr=s.linked[0];
 s.pos.push({...po,id:'pl2'});
 s.items.push({...s.items[0],id:'i2',purchaseOrderLineId:'pl2',goodsReceiptItemId:null,amount:'1'});
 s.h.totalAmount='6';
 s.allGr.push({...gr,id:'r3',purchaseOrderLineId:'pl2',goodsReceipt:{...gr.goodsReceipt,reversedAt:d()}});
 await assert.rejects(runAp(s),/ACC02_LINKED_SNAPSHOT_INVALID/);
});
test('R10 asset rejects duplicate assignment identity even with valid Project population',async()=>{
 const s=fixture(),f=fake(s),orig=f.prisma.$transaction;
 f.prisma.$transaction=(fn,opts)=>orig(tx=>{const read=tx.equipmentAssignment.findMany;tx.equipmentAssignment.findMany=async q=>{const rows=await read(q);return q.select.id?[...rows,rows[0]]:rows};return fn(tx)},opts);
 await assert.rejects(runAsset(s,f),/ACC06_CANONICAL_SOURCE_INVALID/);
 assert.ok(!f.calls.some(x=>x[0]==='versions'));
});

function exactSyntheticFixture(){
 const s=fixture();s.prior=[];
 s.approvedPos=[{...s.pos[0].purchaseOrder,cancelledAt:null,nextRevision:null,approvalInstance:{companyId:'c',entityType:'PURCHASE_ORDER',entityId:'po',approvalState:'APPROVED',completedAt:d()},discountAmount:'0',freightAmount:'0.00',additionalChargeAmount:'0',vatRatePercent:'0'}];
 const at=d().toISOString(),facts={companyId:'c',projectId:'p',supplierId:'s',invoiceId:'inv',invoiceVersion:at,currencyCode:'THB',basis:'NET_EXCLUSIVE',syntheticOnly:true,lines:[{invoiceLineId:'i',invoiceLineVersion:at,documentSha256:'a'.repeat(64),documentLineRef:'1',poLineId:'pl',poVersion:'2/'+at+'/'+at,receiptItemId:'r1',receiptVersion:at+'/'+at+'/'+at+'/-',uomId:'u',quantity:'2',unitPrice:'2.5',netAmount:'5.00',tax:'0',discount:'0',freight:'0',otherAdjustment:'0'}]};
 return {s,facts};
}
async function exactCase(edit=()=>{}){
 const {s,facts}=exactSyntheticFixture();edit(s,facts);const f=fake(s);
 const before=process.env.NODE_ENV;process.env.NODE_ENV='test';
 try{return (await readCanonicalAp(f.prisma,f.access,s.auth,'p','inv',false,facts)).syntheticMatch;}
 finally{if(before===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=before;}
}
test('ACC02 exact synthetic current PO/GR partial invoice qualifies only as observation',async()=>{
 const r=await exactCase();assert.equal(r.state,'EXACT_SYNTHETIC_MATCH');for(const k of ['matchApproved','capacityReserved','liabilityRecognized','journalPosted','sourceCompletenessVerified'])assert.equal(r[k],false);
});
for(const [name,edit,reason] of [
 ['missing independent line',(_s,f)=>f.lines=[], 'INDEPENDENT_EVIDENCE_MISSING'],
 ['stale line',(_s,f)=>f.lines[0].invoiceLineVersion='stale','INDEPENDENT_EVIDENCE_MISSING_OR_STALE'],
 ['foreign scope',(_s,f)=>f.companyId='other','STALE_OR_FOREIGN_INVOICE_FACTS'],
 ['rate mismatch',(_s,f)=>f.lines[0].unitPrice='2.49','EXACT_PRICE_OR_AMOUNT_MISMATCH'],
 ['amount mismatch',(_s,f)=>f.lines[0].quantity='1.9999','EXACT_PRICE_OR_AMOUNT_MISMATCH'],
 ['missing tax',(_s,f)=>delete f.lines[0].tax,'UNSUPPORTED_ADJUSTMENT_BASIS'],
 ['UOM mismatch',(_s,f)=>f.lines[0].uomId='x','UOM_MISMATCH'],
 ['unknown prior',s=>s.prior=fixture().prior,'PRIOR_CONSUMPTION_UNKNOWN'],
 ['cancelled PO',s=>s.approvedPos[0].cancelledAt=d(),'SOURCE_NOT_CURRENT_APPROVED_POSTED'],
 ['superseded PO',s=>s.approvedPos[0].nextRevision={id:'later'},'SOURCE_NOT_CURRENT_APPROVED_POSTED'],
 ['unapproved PO',s=>s.approvedPos[0].approvalInstance.approvalState='SUBMITTED','SOURCE_NOT_CURRENT_APPROVED_POSTED'],
 ['unknown PO adjustment',s=>s.approvedPos[0].vatRatePercent=null,'SOURCE_NOT_CURRENT_APPROVED_POSTED'],
 ['nonzero PO adjustment',s=>s.approvedPos[0].freightAmount='0.01','SOURCE_NOT_CURRENT_APPROVED_POSTED'],
 ['GR capacity', (s,f)=>{s.h.totalAmount='7.50';s.items[0].amount='7.50';f.lines[0].quantity='3';f.lines[0].netAmount='7.50'},'CUMULATIVE_CAPACITY_EXCEEDED'],
 ['non-draft',s=>s.h.state='APPROVED','INVOICE_STATE_OUTSIDE_SYNTHETIC_SLICE'],
 ['duplicate document line',(s,f)=>{s.h.totalAmount='10';s.items.push({...s.items[0],id:'i2'});f.lines.push({...f.lines[0],invoiceLineId:'i2'})},'DUPLICATE_DOCUMENT_LINE'],
 ['aggregate GR capacity',(s,f)=>{s.h.totalAmount='10';s.items.push({...s.items[0],id:'i2'});f.lines.push({...f.lines[0],invoiceLineId:'i2',documentLineRef:'2'})},'CUMULATIVE_CAPACITY_EXCEEDED']
])test('ACC02 exact synthetic holds '+name,async()=>assert.equal((await exactCase(edit)).reason,reason));
test('ACC02 exact synthetic aggregates separate receipts against one PO line',async()=>{
 const result=await exactCase((s,facts)=>{
  s.pos[0].quantity='3';s.pos[0].amount='7.5';
  const other={...s.linked[0],id:'r2',goodsReceiptId:'g2',goodsReceipt:{...s.linked[0].goodsReceipt,id:'g2'}};
  s.linked.push(other);s.allGr[1]=other;
  s.h.totalAmount='10';s.items.push({...s.items[0],id:'i2',goodsReceiptItemId:'r2'});
  facts.lines.push({...facts.lines[0],invoiceLineId:'i2',receiptItemId:'r2',documentLineRef:'2'});
 });
 assert.equal(result.reason,'CUMULATIVE_CAPACITY_EXCEEDED');
});
test('ACC02 exact synthetic activation denied outside test before any query',async()=>{
 const {s,facts}=exactSyntheticFixture(),f=fake(s),before=process.env.NODE_ENV;process.env.NODE_ENV='production';
 try{await assert.rejects(readCanonicalAp(f.prisma,f.access,s.auth,'p','inv',false,facts),/ACC02_SYNTHETIC_ACTIVATION_HOLD/);assert.deepEqual(f.calls,[]);}
 finally{if(before===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=before;}
});

test('ACC02 synthetic recheck binds independent document evidence, source state and current Project authority',async()=>{
 const {s,facts}=exactSyntheticFixture(),f=fake(s),before=process.env.NODE_ENV;process.env.NODE_ENV='test';
 try{
  const evidence=await readCanonicalAp(f.prisma,f.access,s.auth,'p','inv',false,facts);
  assert.equal(evidence.syntheticMatch.state,'EXACT_SYNTHETIC_MATCH');
  assert.match(evidence.syntheticMatch.independentFactsSha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(await recheckCanonicalSyntheticAp(f.prisma,f.access,s.auth,'p','inv',evidence,facts),evidence);
  const changed={...facts,lines:[{...facts.lines[0],documentSha256:'b'.repeat(64)}]};
  assert.notEqual((await readCanonicalAp(f.prisma,f.access,s.auth,'p','inv',false,changed)).syntheticMatch.independentFactsSha256,evidence.syntheticMatch.independentFactsSha256);
  await assert.rejects(recheckCanonicalSyntheticAp(f.prisma,f.access,s.auth,'p','inv',evidence,changed),/EVIDENCE_CHANGED/);
  s.approvedPos[0].cancelledAt=d();
  const held=await readCanonicalAp(f.prisma,f.access,s.auth,'p','inv',false,facts);
  assert.equal(held.syntheticMatch.state,'HOLD');
  await assert.rejects(recheckCanonicalSyntheticAp(f.prisma,f.access,s.auth,'p','inv',held,facts),/EVIDENCE_CHANGED/);
  s.approvedPos[0].cancelledAt=null;
  s.denyProject='p';
  await assert.rejects(recheckCanonicalSyntheticAp(f.prisma,f.access,s.auth,'p','inv',evidence,facts),/PROJECT_ACCESS_DENIED/);
 }finally{if(before===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=before;}
});
test('ACC02 synthetic recheck remains unavailable outside the test-only slice',async()=>{
 const {s,facts}=exactSyntheticFixture(),f=fake(s),before=process.env.NODE_ENV;process.env.NODE_ENV='production';
 try{await assert.rejects(recheckCanonicalSyntheticAp(f.prisma,f.access,s.auth,'p','inv',{},facts),/ACC02_SYNTHETIC_ACTIVATION_HOLD/);assert.deepEqual(f.calls,[]);}
 finally{if(before===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=before;}
});
