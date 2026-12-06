import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readCanonicalAp,recheckCanonicalAp,accountingReadTransaction} from '../../apps/api/src/accounting/acc02-canonical-read-adapter.mjs';
import {readCanonicalAsset,recheckCanonicalAsset} from '../../apps/api/src/accounting/acc06-canonical-read-adapter.mjs';

// Disposable relational seam: translates only the specific Prisma queries used by
// these two adapters to bound SQLite SELECTs. It is not a Prisma/PG implementation.
const stamp='2026-12-01T01:02:03.123Z';
const sc={companyId:'c',projectId:'p',supplierId:'s',currencyCode:'THB'};
const auth={companyId:'c',userId:'u',sessionId:'sess',roleCodes:['FINANCE_MANAGER'],permissions:['finance.supplier_invoice.view','equipment.equipment.view']};
const dateFields=new Set(['updatedAt','createdAt','postedAt','reversedAt','assignedFrom','assignedTo']);
const dates=x=>Object.fromEntries(Object.entries(x).map(([k,v])=>[k,dateFields.has(k)&&v!==null?new Date(v):v]));
function fixture(){
 const db=new DatabaseSync(':memory:');
 const tables=['invoice','item','po','pol','gr','gri','equipment','assignment','version','session','membership','user_role','role'];
 for(const t of tables)db.exec(`CREATE TABLE ${t}(id TEXT PRIMARY KEY, doc TEXT NOT NULL CHECK(json_valid(doc)))`);
 const put=(t,o)=>db.prepare(`INSERT INTO ${t} VALUES (?,?)`).run(o.id,JSON.stringify(o));
 const replace=(t,id,patch)=>{const old=JSON.parse(db.prepare(`SELECT doc FROM ${t} WHERE id=?`).get(id).doc);db.prepare(`UPDATE ${t} SET doc=? WHERE id=?`).run(JSON.stringify({...old,...patch}),id)};
 const header={...sc,id:'inv',state:'DRAFT',totalAmount:'5.00',updatedAt:stamp};
 put('invoice',header);put('invoice',{...header,id:'old',state:'APPROVED',totalAmount:'3.75'});put('invoice',{...header,id:'foreign',companyId:'other',totalAmount:'999'});
 const item={id:'i',companyId:'c',projectId:'p',supplierInvoiceId:'inv',purchaseOrderLineId:'pl',goodsReceiptItemId:'r1',amount:'5',updatedAt:stamp};
 put('item',item);put('item',{...item,id:'old-i',supplierInvoiceId:'old',purchaseOrderLineId:null,goodsReceiptItemId:'r2',amount:'3.75'});put('item',{...item,id:'foreign-i',companyId:'other',supplierInvoiceId:'foreign',amount:'999'});
 put('po',{...sc,id:'po',scopeKind:'SINGLE_PROJECT',revisionNo:2,updatedAt:stamp});put('pol',{id:'pl',purchaseOrderId:'po',materialId:'m',uomId:'u',quantity:'5',unitPrice:'2.5',amount:'12.5',updatedAt:stamp});
 const gr={...sc,id:'g1',purchaseOrderId:'po',updatedAt:stamp,postedAt:stamp,reversedAt:null};
 put('gr',gr);put('gr',{...gr,id:'g2'});put('gr',{...gr,id:'gforeign',companyId:'other'});
 const gri={id:'r1',goodsReceiptId:'g1',purchaseOrderLineId:'pl',materialId:'m',uomId:'u',quantity:'2',createdAt:stamp};
 put('gri',gri);put('gri',{...gri,id:'r2',goodsReceiptId:'g2',quantity:'1.5'});put('gri',{...gri,id:'rforeign',goodsReceiptId:'gforeign',quantity:'999'});
 put('equipment',{id:'e',companyId:'c',equipmentCode:'CG12345'});put('equipment',{id:'ef',companyId:'other',equipmentCode:'CG54321'});
 put('assignment',{id:'a1',companyId:'c',equipmentId:'e',projectId:'p',assignedFrom:'2020-01-01',assignedTo:null,updatedAt:stamp});put('assignment',{id:'a2',companyId:'c',equipmentId:'e',projectId:'historic',assignedFrom:'2019-01-01',assignedTo:'2019-12-31',updatedAt:stamp});
 const v={id:'v1',companyId:'c',equipmentId:'e',equipmentCode:'CG12345',version:1,previousVersionId:null,purchaseDate:'2026-01-01',acquisitionValueTHB:'100.01',evidenceReference:'doc',recordedBaseLocation:null,reason:'initial',recordedByUserId:'u',createdAt:stamp,createdAtExact:'2026-12-01T01:02:03.123456Z'};
 put('version',v);put('version',{...v,id:'vf',companyId:'other',equipmentId:'ef',equipmentCode:'CG54321'});
 put('session',{id:'sess',userId:'u',companyId:'c',revokedAt:null,expiresAt:'9999-12-31T00:00:00.000Z',active:true});
 put('role',{id:'fin-role',companyId:'c',isActive:true,roleCode:'FINANCE_MANAGER',permissions:[...auth.permissions]});
 put('user_role',{id:'ur',companyId:'c',userId:'u',roleId:'fin-role'});
 put('membership',{id:'mp',companyId:'c',userId:'u',projectId:'p'});put('membership',{id:'mh',companyId:'c',userId:'u',projectId:'historic'});
 const calls=[];let settingsOverride=null, rejectGuard=false;
 // Only known tables and JSON keys are interpolated; all data values are bound.
 const fields=new Set(['id','companyId','projectId','supplierId','currencyCode','scopeKind','supplierInvoiceId','purchaseOrderLineId','goodsReceiptItemId','equipmentId','assignedFrom','assignedTo','version','userId','revokedAt','expiresAt','active']);
 const field=(alias,k)=>{assert.ok(fields.has(k),k);return k==='id'?`${alias}.id`:`json_extract(${alias}.doc,'$.${k}')`};
 function predicate(w,alias,relation,params){
  const clauses=[];
  for(const [k,v] of Object.entries(w)){
   if(k==='OR'){assert.ok(v.length);clauses.push('('+v.map(x=>predicate(x,alias,relation,params)).join(' OR ')+')');continue}
   if(relation&&k===relation.key){clauses.push(predicate(v,'b',null,params));continue}
   const f=field(alias,k);
   if(v===null){clauses.push(`${f} IS NULL`);continue}
   if(typeof v==='object'&&!(v instanceof Date)){
    if('in' in v){assert.ok(v.in.length);clauses.push(`${f} IN (${v.in.map(()=>'?').join(',')})`);params.push(...v.in);continue}
    const op=Object.keys(v)[0];assert.ok(['not','lte','gte','gt'].includes(op));clauses.push(`${f} ${{not:'<>',lte:'<=',gte:'>=',gt:'>'}[op]} ?`);const val=v[op];params.push(val instanceof Date?val.toISOString().slice(0,10):val);continue;
   }
   clauses.push(`${f} = ?`);params.push(typeof v==='boolean'?Number(v):v);
  }
  return clauses.join(' AND ')||'1';
 }
 function select(t,arg,relation=null){
  calls.push(t);const params=[];const where=predicate(arg.where,'a',relation,params);
  const join=relation?` JOIN ${relation.table} b ON b.id=json_extract(a.doc,'$.${relation.fk}')`:'';
  const columns=relation?'a.doc AS a,b.doc AS b':'a.doc AS a';
  const order=arg.orderBy?.projectId?' ORDER BY '+field('a','projectId'):' ORDER BY a.id';
  const rows=db.prepare(`SELECT ${columns} FROM ${t} a${join} WHERE ${where}${order} LIMIT ?`).all(...params,arg.take??1);
  const mapped=rows.map(r=>({...dates(JSON.parse(r.a)),...(relation?{[relation.key]:dates(JSON.parse(r.b))}:{})}));
  if(arg.distinct){assert.deepEqual(arg.distinct,['projectId']);return [...new Map(mapped.map(r=>[r.projectId,{projectId:r.projectId}])).values()]}
  return mapped;
 }
 const tx={
  $executeRaw:async(strings,...values)=>{assert.deepEqual(values,[]);assert.equal(strings.join(''),'SET TRANSACTION READ ONLY');calls.push('set-read-only');if(rejectGuard)throw Error('guard rejected');db.exec('PRAGMA query_only=ON');return 0},
  $queryRaw:async(strings,...values)=>{const sql=strings.join('?');if(sql.startsWith('SELECT current_setting')){calls.push('check-read-only');assert.deepEqual(values,[]);return settingsOverride??[{readOnly:db.prepare('PRAGMA query_only').get().query_only===1?'on':'off',isolation:'repeatable read'}]}
   calls.push('versions');assert.match(sql,/FROM equipment_asset_register_versions\s+WHERE company_id=\?::uuid AND equipment_id=\?::uuid\s+ORDER BY version DESC LIMIT 101/);assert.equal(values.length,2);
   return db.prepare("SELECT doc FROM version WHERE json_extract(doc,'$.companyId')=? AND json_extract(doc,'$.equipmentId')=? ORDER BY json_extract(doc,'$.version') DESC LIMIT 101").all(...values).map(r=>dates(JSON.parse(r.doc)))},
  userSession:{findFirst:async({where})=>{calls.push('session');assert.deepEqual(where.user,{companyId:'c',isActive:true,company:{isActive:true}});const row=db.prepare("SELECT doc FROM session WHERE id=? AND json_extract(doc,'$.userId')=? AND json_extract(doc,'$.companyId')=? AND json_extract(doc,'$.revokedAt') IS NULL AND json_extract(doc,'$.expiresAt')>? AND json_extract(doc,'$.active')=1").get(where.id,where.userId,where.user.companyId,where.expiresAt.gt.toISOString());if(!row)return null;const roles=db.prepare("SELECT a.doc AS a,b.doc AS b FROM user_role a JOIN role b ON b.id=json_extract(a.doc,'$.roleId') WHERE json_extract(a.doc,'$.userId')=? ORDER BY a.id").all(where.userId).map(r=>{const a=JSON.parse(r.a),b=JSON.parse(r.b);return {companyId:a.companyId,role:{companyId:b.companyId,isActive:b.isActive,roleCode:b.roleCode,rolePermissions:b.permissions.map(permissionCode=>({permission:{permissionCode}}))}}});return {user:{employee:{companyId:'c',isActive:true},userRoles:roles}}}},
  supplierInvoice:{findFirst:async a=>select('invoice',a)[0]??null},
  supplierInvoiceItem:{findMany:async a=>select('item',a,a.where.supplierInvoice?{key:'supplierInvoice',table:'invoice',fk:'supplierInvoiceId'}:null)},
  purchaseOrderLine:{findMany:async a=>select('pol',a,{key:'purchaseOrder',table:'po',fk:'purchaseOrderId'})},
  goodsReceiptItem:{findMany:async a=>select('gri',a,{key:'goodsReceipt',table:'gr',fk:'goodsReceiptId'})},
  equipment:{findFirst:async a=>select('equipment',a)[0]??null},equipmentAssignment:{findMany:async a=>select('assignment',a)}
 };
 const prisma={$transaction:async(fn,opts)=>{assert.deepEqual(opts,{isolationLevel:'RepeatableRead'});calls.push('begin');db.exec('BEGIN');try{const out=await fn(tx);db.exec('COMMIT');calls.push('commit');return out}catch(e){db.exec('ROLLBACK');calls.push('rollback');throw e}finally{db.exec('PRAGMA query_only=OFF')}}};
 const access={canAccessAll:()=>false,assertAccess:async(a,p,t)=>{assert.equal(t,tx);calls.push('access:'+p);const r=db.prepare("SELECT id FROM membership WHERE json_extract(doc,'$.companyId')=? AND json_extract(doc,'$.userId')=? AND json_extract(doc,'$.projectId')=?").get(a.companyId,a.userId,p);if(!r)throw Error('PROJECT_ACCESS_DENIED')}};
 const digest=()=>JSON.stringify(tables.map(t=>db.prepare(`SELECT * FROM ${t} ORDER BY id`).all()));
 return {db,put,replace,v,calls,prisma,access,digest,setGuard:x=>{settingsOverride=x},rejectGuard:()=>{rejectGuard=true},ap:()=>readCanonicalAp(prisma,access,auth,'p','inv'),asset:()=>readCanonicalAsset(prisma,access,auth,'e')};
}
function use(name,fn){test(name,async()=>{const f=fixture();try{await fn(f)}finally{f.db.close()}})}
use('AP reads populated current and earlier GR-linked invoices, excludes foreign rows, no mutation',async f=>{const before=f.digest(),e=await f.ap();assert.deepEqual(f.calls.slice(0,4),['begin','set-read-only','check-read-only','session']);assert.equal(e.current.invoiceTotal,'5.00');assert.equal(e.current.comparisons[0].invoiceMinusLinkedValue,'0.00000000');assert.deepEqual(e.prior.rows.map(r=>r.id),['old-i']);assert.deepEqual(e.priorReceiptEvidence.map(r=>r.receiptItemId),['r1','r2']);assert.equal(e.matchApproved,false);assert.equal(f.digest(),before);assert.equal(f.calls.at(-1),'commit')});
use('asset reads scoped full register through actual bound relational query, no mutation',async f=>{const before=f.digest(),e=await f.asset();assert.equal(e.current.id,'v1');assert.equal(e.current.acquisitionValueTHB,'100.01');assert.equal(e.sourceTimestampPins[0].createdAtExact,'2026-12-01T01:02:03.123456Z');assert.ok(f.calls.indexOf('access:historic')<f.calls.indexOf('versions'));assert.equal(f.digest(),before);assert.equal(e.journalPosted,false)});
use('actual SQLite write denied within guarded transaction and rollback leaves all rows intact',async f=>{const before=f.digest();await assert.rejects(accountingReadTransaction(f.prisma,async()=>f.db.prepare("DELETE FROM invoice WHERE id='inv'").run()),/readonly/i);assert.equal(f.digest(),before);assert.equal(f.calls.at(-1),'rollback');assert.equal(f.db.prepare('PRAGMA query_only').get().query_only,0)});
use('wrong database read-only setting aborts before any session or source query',async f=>{f.setGuard([{readOnly:'off',isolation:'repeatable read'}]);const before=f.digest();await assert.rejects(f.ap(),/READ_TRANSACTION_INVALID/);assert.deepEqual(f.calls,['begin','set-read-only','check-read-only','rollback']);assert.equal(f.digest(),before)});
use('wrong isolation setting aborts asset before reading',async f=>{f.setGuard([{readOnly:'on',isolation:'read committed'}]);await assert.rejects(f.asset(),/READ_TRANSACTION_INVALID/);assert.deepEqual(f.calls,['begin','set-read-only','check-read-only','rollback'])});
use('failed read-only setting never falls back to unguarded read',async f=>{f.rejectGuard();await assert.rejects(f.ap(),/guard rejected/);assert.deepEqual(f.calls,['begin','set-read-only','rollback'])});
use('actual persisted GR reversal changes evidence and fresh recheck rejects',async f=>{const old=await f.ap();f.replace('gr','g1',{reversedAt:'2026-12-02T00:00:00.000Z'});const before=f.digest();await assert.rejects(recheckCanonicalAp(f.prisma,f.access,auth,'p','inv',old),/EVIDENCE_CHANGED/);assert.equal((await f.ap()).current.comparisons[0].linkedPostedQuantity,'0.0000');assert.equal(f.digest(),before)});
use('actual prior amount edit changes recheck without inferred liability',async f=>{const old=await f.ap();f.replace('item','old-i',{amount:'3.76'});await assert.rejects(recheckCanonicalAp(f.prisma,f.access,auth,'p','inv',old),/EVIDENCE_CHANGED/);assert.equal((await f.ap()).prior.rows[0].amount,'3.76')});
use('actual session revocation denies AP recheck before source reads',async f=>{const old=await f.ap();f.replace('session','sess',{revokedAt:stamp});f.calls.length=0;await assert.rejects(recheckCanonicalAp(f.prisma,f.access,auth,'p','inv',old),/READ_DENIED/);assert.deepEqual(f.calls,['begin','set-read-only','check-read-only','session','rollback'])});
use('actual historical Project removal denies asset recheck before register SQL',async f=>{const old=await f.asset();f.db.prepare("DELETE FROM membership WHERE id='mh'").run();f.calls.length=0;const before=f.digest();await assert.rejects(recheckCanonicalAsset(f.prisma,f.access,auth,'e',old),/PROJECT_ACCESS_DENIED/);assert.ok(!f.calls.includes('versions'));assert.equal(f.digest(),before)});
use('actual asset append changes version evidence; exact old snapshot stays intact',async f=>{const old=await f.asset(),before=JSON.stringify(old);f.put('version',{...f.v,id:'v2',version:2,previousVersionId:'v1',acquisitionValueTHB:'101.00'});await assert.rejects(recheckCanonicalAsset(f.prisma,f.access,auth,'e',old),/EVIDENCE_CHANGED/);assert.equal(JSON.stringify(old),before);assert.equal((await f.asset()).current.id,'v2')});
use('current invoice dangling source link fails and transaction rolls back',async f=>{f.replace('item','i',{goodsReceiptItemId:'rforeign'});const before=f.digest();await assert.rejects(f.ap(),/ACC02_CANONICAL_SOURCE_INVALID/);assert.equal(f.calls.at(-1),'rollback');assert.equal(f.digest(),before)});

// Round 9 delta: actual persisted role/assignment mutations, not fixed authority arrays.
use('R9 persisted foreign assignment Company denies AP before invoice query',async f=>{f.replace('user_role','ur',{companyId:'other'});const before=f.digest();await assert.rejects(f.ap(),/READ_DENIED/);assert.deepEqual(f.calls,['begin','set-read-only','check-read-only','session','rollback']);assert.equal(f.digest(),before)});
use('R9 persisted foreign role Company denies asset before equipment query',async f=>{f.replace('role','fin-role',{companyId:'other'});const before=f.digest();await assert.rejects(f.asset(),/READ_DENIED/);assert.deepEqual(f.calls,['begin','set-read-only','check-read-only','session','rollback']);assert.equal(f.digest(),before)});
use('R9 persisted permission removal rejects fresh AP evidence and leaves stored rows intact',async f=>{const old=await f.ap();f.replace('role','fin-role',{permissions:['equipment.equipment.view']});const before=f.digest();f.calls.length=0;await assert.rejects(recheckCanonicalAp(f.prisma,f.access,auth,'p','inv',old),/READ_DENIED/);assert.deepEqual(f.calls,['begin','set-read-only','check-read-only','session','rollback']);assert.equal(f.digest(),before)});
use('R9 new accessible historical assignment invalidates asset replay with unchanged acquisition head',async f=>{const old=await f.asset();f.put('membership',{id:'mn',companyId:'c',userId:'u',projectId:'new-historic'});f.put('assignment',{id:'a3',companyId:'c',equipmentId:'e',projectId:'new-historic',assignedFrom:'2018-01-01',assignedTo:'2018-12-31',updatedAt:stamp});const before=f.digest();await assert.rejects(recheckCanonicalAsset(f.prisma,f.access,auth,'e',old),/EVIDENCE_CHANGED/);const e=await f.asset();assert.equal(e.currentVersionId,old.currentVersionId);assert.deepEqual(e.historicalProjectIds,['historic','new-historic','p']);assert.equal(f.digest(),before)});

use('R10 full canonical receipts reconcile exact quantities apart from linked invoice',async f=>{
 const before=f.digest(),e=await f.ap(),r=e.receiptReconciliation[0];
 assert.deepEqual(r,{poLineId:'pl',orderedQuantity:'5.0000',observedPostedQuantity:'3.5000',linkedPostedQuantity:'2.0000',otherPostedQuantity:'1.5000',observedUnpostedQuantity:'0.0000',observedReversedQuantity:'0.0000',observedPostedMinusOrderedQuantity:'-1.5000',observedPostedValueAtPoPrice:'8.75000000',postedReceiptItemCount:2,unpostedReceiptItemCount:0,reversedReceiptItemCount:0,basis:'SUPPLIED_SCOPED_RECEIPTS_NOT_CONSUMPTION',availableToInvoiceDetermined:false});
 assert.equal(e.current.invoiceTotal,'5.00');assert.equal(e.matchApproved,false);assert.equal(e.liabilityRecognized,false);assert.equal(f.digest(),before);
});
use('R10 reversed and unposted receipts excluded from posted value with separate totals',async f=>{
 f.replace('gr','g2',{reversedAt:stamp});f.put('gr',{...sc,id:'g3',purchaseOrderId:'po',updatedAt:stamp,postedAt:null,reversedAt:null});f.put('gri',{id:'r3',goodsReceiptId:'g3',purchaseOrderLineId:'pl',materialId:'m',uomId:'u',quantity:'0.1234',createdAt:stamp});
 const r=(await f.ap()).receiptReconciliation[0];assert.equal(r.observedPostedQuantity,'2.0000');assert.equal(r.observedPostedValueAtPoPrice,'5.00000000');assert.equal(r.observedUnpostedQuantity,'0.1234');assert.equal(r.observedReversedQuantity,'1.5000');assert.equal(r.reversedReceiptItemCount,1);assert.equal(r.unpostedReceiptItemCount,1);
});
use('R10 persisted other receipt change invalidates AP replay even when current linked quantity stable',async f=>{
 const old=await f.ap();f.replace('gri','r2',{quantity:'2.9999'});const before=f.digest();await assert.rejects(recheckCanonicalAp(f.prisma,f.access,auth,'p','inv',old),/EVIDENCE_CHANGED/);const e=await f.ap();assert.equal(e.current.comparisons[0].linkedPostedQuantity,'2.0000');assert.equal(e.receiptReconciliation[0].observedPostedQuantity,'4.9999');assert.equal(e.receiptReconciliation[0].observedPostedValueAtPoPrice,'12.49975000');assert.equal(f.digest(),before);
});
use('R10 asset assignment date edit invalidates replay without changing Project population',async f=>{
 const old=await f.asset();f.replace('assignment','a2',{assignedTo:'2019-12-30'});const before=f.digest();await assert.rejects(recheckCanonicalAsset(f.prisma,f.access,auth,'e',old),/EVIDENCE_CHANGED/);const e=await f.asset();assert.deepEqual(e.historicalProjectIds,old.historicalProjectIds);assert.equal(e.currentVersionId,old.currentVersionId);assert.equal(e.assignmentPins[1].assignedTo,'2019-12-30');assert.equal(f.digest(),before);
});
use('R10 asset same Project additional historical assignment is visible',async f=>{
 const old=await f.asset();f.put('assignment',{id:'a3',companyId:'c',equipmentId:'e',projectId:'historic',assignedFrom:'2017-01-01',assignedTo:'2017-12-31',updatedAt:stamp});const e=await f.asset();assert.deepEqual(e.historicalProjectIds,old.historicalProjectIds);assert.equal(e.assignmentPins.length,3);await assert.rejects(recheckCanonicalAsset(f.prisma,f.access,auth,'e',old),/EVIDENCE_CHANGED/);
});
use('R10 malformed historical assignment date range fails before register read',async f=>{
 f.replace('assignment','a2',{assignedTo:'2018-01-01'});const before=f.digest();await assert.rejects(f.asset(),/ACC06_CANONICAL_SOURCE_INVALID/);assert.ok(!f.calls.includes('versions'));assert.equal(f.digest(),before);
});
use('R10 assignment metadata-only update detected without changed version or dates',async f=>{
 const old=await f.asset();f.replace('assignment','a2',{updatedAt:'2026-12-03T00:00:00.000Z'});await assert.rejects(recheckCanonicalAsset(f.prisma,f.access,auth,'e',old),/EVIDENCE_CHANGED/);
});
