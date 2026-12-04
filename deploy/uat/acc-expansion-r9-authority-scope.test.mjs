import test from 'node:test';
import assert from 'node:assert/strict';
import {accountingReadActor,readCanonicalAp,canonicalAccountingDecimal} from '../../apps/api/src/accounting/acc02-canonical-read-adapter.mjs';
import {readCanonicalAsset,recheckCanonicalAsset} from '../../apps/api/src/accounting/acc06-canonical-read-adapter.mjs';
const perms=['finance.supplier_invoice.view','equipment.equipment.view'];
const auth=()=>({sessionId:'sess',userId:'u',companyId:'c',roleCodes:['FINANCE_MANAGER'],permissions:[...perms]});
const assignment=(companyId='c',roleCompany='c',permissions=perms)=>({companyId,role:{companyId:roleCompany,isActive:true,roleCode:'FINANCE_MANAGER',rolePermissions:permissions.map(permissionCode=>({permission:{permissionCode}}))}});
const assignmentRows=(active,history)=>history.map((a,i)=>({id:'assignment-'+a.projectId,companyId:'c',equipmentId:'e',projectId:a.projectId,assignedFrom:new Date('2000-01-01T00:00:00Z'),assignedTo:active.some(x=>x.projectId===a.projectId)?null:new Date('2001-01-01T00:00:00Z'),updatedAt:new Date('2026-12-01T00:00:00Z')}));
function fixture(){
 const a=auth(),s={user:{employee:{isActive:true,companyId:'c'},userRoles:[assignment()]}};
 const calls=[];let headerAmount='5',itemAmount='5',po=null;let duringGuard=()=>{},duringSession=()=>{},duringAccess=()=>{};
 let active=[{projectId:'p'}],history=[{projectId:'p'}];
 const stamp=new Date('2026-12-01T00:00:00.000Z');
 const tx={userSession:{findFirst:async q=>{calls.push(['session',q]);duringSession();return s}},
  supplierInvoice:{findFirst:async q=>{calls.push(['invoice',q]);return {id:'inv',companyId:'c',projectId:'p',supplierId:'s',currencyCode:'THB',state:'DRAFT',totalAmount:headerAmount,updatedAt:stamp}}},
  supplierInvoiceItem:{findMany:async q=>typeof q.where.supplierInvoiceId==='object'?[]:[{id:'i',companyId:'c',projectId:'p',supplierInvoiceId:'inv',purchaseOrderLineId:po?.id??null,goodsReceiptItemId:null,amount:itemAmount,updatedAt:stamp}]},
  purchaseOrderLine:{findMany:async()=>po?[po]:[]},goodsReceiptItem:{findMany:async()=>[]},
  equipment:{findFirst:async q=>{calls.push(['equipment',q]);return {id:'e',companyId:'c',equipmentCode:'CG12345'}}},
  equipmentAssignment:{findMany:async q=>q.select.id?assignmentRows(active,history):q.where.OR?active:history},
  $executeRaw:async()=>{calls.push(['guard']);duringGuard()},
  $queryRaw:async strings=>strings.join('').startsWith('SELECT current_setting')?[{readOnly:'on',isolation:'repeatable read'}]:[]};
 const prisma={$transaction:async(fn,opts)=>{assert.equal(opts.isolationLevel,'RepeatableRead');return fn(tx)}};
 const access={assertAccess:async(actor,p,t)=>{assert.equal(t,tx);calls.push(['access',p,actor]);duringAccess(actor)},canAccessAll:()=>false};
 return {a,s,calls,tx,prisma,access,amounts:(h,i)=>{headerAmount=h;itemAmount=i},setPo:p=>{po=p},guard:fn=>{duringGuard=fn},session:fn=>{duringSession=fn},accessHook:fn=>{duringAccess=fn},assign:(x,y)=>{active=x;history=y},ap:()=>readCanonicalAp(prisma,access,a,'p','inv'),asset:()=>readCanonicalAsset(prisma,access,a,'e')};
}
test('foreign UserRole assignment cannot confer valid Company role',async()=>{const f=fixture();f.s.user.userRoles=[assignment('other')];await assert.rejects(f.ap(),/READ_DENIED/);assert.deepEqual(f.calls.map(x=>x[0]),['guard','session'])});
test('foreign role Company cannot confer same Company assignment',async()=>{const f=fixture();f.s.user.userRoles=[assignment('c','other')];await assert.rejects(f.asset(),/READ_DENIED/);assert.deepEqual(f.calls.map(x=>x[0]),['guard','session'])});
test('valid Company assignment survives unrelated foreign assignment without added permissions',async()=>{const f=fixture();f.a.permissions.push('projects.access_all');f.s.user.userRoles=[assignment('other','c',['projects.access_all']),assignment()];await f.ap();const actor=f.calls.find(x=>x[0]==='access')[2];assert.deepEqual(actor.permissions,[...perms].sort());assert.equal(actor.permissions.includes('projects.access_all'),false)});
test('actor query selects assignment Company, not only role Company',async()=>{const f=fixture();await f.ap();const q=f.calls.find(x=>x[0]==='session')[1];assert.equal(q.select.user.select.userRoles.select.companyId,true)});
test('caller mutation during transaction guard cannot change authorized Company or principal',async()=>{const f=fixture();f.guard(()=>{f.a.companyId='other';f.a.userId='other';f.a.sessionId='other';f.a.permissions.push('projects.access_all')});const e=await f.ap();assert.equal(e.current.companyId,'c');const w=f.calls.find(x=>x[0]==='session')[1].where;assert.equal(w.user.companyId,'c');assert.equal(w.userId,'u');assert.equal(w.id,'sess');assert.equal(f.calls.find(x=>x[0]==='access')[2].permissions.includes('projects.access_all'),false)});
test('caller permission increase during session query cannot grant missing permission',async()=>{const f=fixture();f.s.user.userRoles=[assignment('c','c',[...perms,'projects.access_all'])];f.session(()=>f.a.permissions.push('projects.access_all'));await f.ap();assert.equal(f.calls.find(x=>x[0]==='access')[2].permissions.includes('projects.access_all'),false)});
test('caller role increase during session query cannot grant role or permission',async()=>{const f=fixture();f.s.user.userRoles=[assignment('c','c',[]),{companyId:'c',role:{companyId:'c',isActive:true,roleCode:'OTHER',rolePermissions:[{permission:{permissionCode:perms[0]}}]}}];f.session(()=>f.a.roleCodes.push('OTHER'));await assert.rejects(f.ap(),/READ_DENIED/)});
test('scope service receives frozen actor and permissions, rejects mutation',async()=>{const f=fixture();f.accessHook(a=>{assert.ok(Object.isFrozen(a));assert.ok(Object.isFrozen(a.roleCodes));assert.ok(Object.isFrozen(a.permissions));a.permissions.push('projects.access_all')});await assert.rejects(f.ap(),TypeError);assert.ok(!f.calls.some(x=>x[0]==='invoice'))});
test('asset pin captured before guard and canonical access uses original actor',async()=>{const f=fixture();f.guard(()=>{f.a.companyId='other';f.a.roleCodes=[]});const e=await f.asset();assert.equal(e.companyId,'c');assert.deepEqual(e.activeProjectIds,['p']);assert.deepEqual(e.historicalProjectIds,['p'])});
test('asset recheck detects newly added historical Project even when both remain accessible',async()=>{const f=fixture(),old=await f.asset();f.assign([{projectId:'p'}],[{projectId:'p'},{projectId:'old'}]);await assert.rejects(recheckCanonicalAsset(f.prisma,f.access,f.a,'e',old),/EVIDENCE_CHANGED/);assert.deepEqual(old.historicalProjectIds,['p'])});
test('asset recheck detects changed active Project without acquisition-version changes',async()=>{const f=fixture();f.assign([{projectId:'p'}],[{projectId:'p'},{projectId:'q'}]);const old=await f.asset();f.assign([{projectId:'q'}],[{projectId:'p'},{projectId:'q'}]);await assert.rejects(recheckCanonicalAsset(f.prisma,f.access,f.a,'e',old),/EVIDENCE_CHANGED/)});
test('asset scope pin order deterministic, all historic Projects checked',async()=>{const f=fixture();f.assign([{projectId:'p'}],[{projectId:'q'},{projectId:'p'}]);const e=await f.asset();assert.deepEqual(e.historicalProjectIds,['p','q']);assert.deepEqual(f.calls.filter(x=>x[0]==='access').map(x=>x[1]),['p','q']);f.assign([{projectId:'p'}],[{projectId:'p'},{projectId:'q'}]);assert.deepEqual(await recheckCanonicalAsset(f.prisma,f.access,f.a,'e',e),e)});
test('actor deduplicates assignments and retains exact prior permissions intersection',async()=>{const f=fixture();f.s.user.userRoles=[assignment(),assignment()];const a=await accountingReadActor(f.tx,f.a,perms[0]);assert.deepEqual(a.roleCodes,['FINANCE_MANAGER']);assert.deepEqual(a.permissions,[...perms].sort())});
test('malformed live role permission fails closed',async()=>{const f=fixture();f.s.user.userRoles[0].role.rolePermissions=[null];await assert.rejects(f.ap(),/READ_DENIED/)});
test('malformed truthy Employee activity fails closed',async()=>{const f=fixture();f.s.user.employee.isActive='true';await assert.rejects(f.asset(),/READ_DENIED/)});

const decimal=s=>({toString:()=>s});
test('exact exponent Decimal object positive expansion at PO precision',()=>{assert.equal(canonicalAccountingDecimal(decimal('9.99999999999999999999999999e+27')),'9999999999999999999999999990');assert.equal(canonicalAccountingDecimal(decimal('1.23456789e+21')),'1234567890000000000000')});
test('negative exponent expands fractional digits without rounding',()=>{assert.equal(canonicalAccountingDecimal(decimal('1.234e-4')),'0.0001234');assert.equal(canonicalAccountingDecimal(decimal('1e-8')),'0.00000001')});
test('Decimal object zero and trailing zeros normalize exactly',()=>{assert.equal(canonicalAccountingDecimal(decimal('0e+20')),'0');assert.equal(canonicalAccountingDecimal(decimal('1.2300e-1')),'0.123')});
test('reject exponent expansion outside canonical bounds',()=>{for(const s of ['1e+39','1e-9','9.99e+38','1e+999','NaN','Infinity','-1e+2','1e+-2'])assert.throws(()=>canonicalAccountingDecimal(decimal(s)),/ACC02_CANONICAL_SOURCE_INVALID/)});
test('reject numeric rather than exact Decimal source',()=>assert.throws(()=>canonicalAccountingDecimal(1e21),/ACC02_CANONICAL_SOURCE_INVALID/));
test('raw string exponent is not silently normalized',()=>assert.equal(canonicalAccountingDecimal('1e+1'),'1e+1'));
test('AP reads exact header and item exponent objects through existing projectors',async()=>{const f=fixture();f.amounts(decimal('1.2345e+2'),decimal('1.2345e+2'));const e=await f.ap();assert.equal(e.current.invoiceTotal,'123.45');assert.equal(e.current.rows[0].invoiceAmount,'123.45')});
test('AP rejects sub-satang precision rather than rounding',async()=>{const f=fixture();f.amounts(decimal('1.23456e+2'),decimal('1.23456e+2'));await assert.rejects(f.ap(),/ACC02_EVIDENCE_INVALID/)});
test('AP accepts a valid large exact PO product expressed as Decimal exponent',async()=>{
 const f=fixture();f.setPo({id:'pl',purchaseOrderId:'po',materialId:'m',uomId:'u',quantity:decimal('10000000000000'),unitPrice:decimal('10000000000000'),amount:decimal('1e+26'),updatedAt:new Date('2026-12-01T00:00:00Z'),purchaseOrder:{id:'po',companyId:'c',projectId:'p',supplierId:'s',currencyCode:'THB',scopeKind:'SINGLE_PROJECT',revisionNo:1,updatedAt:new Date('2026-12-01T00:00:00Z')}});
 const e=await f.ap();assert.equal(e.current.comparisons[0].orderedAmount,'100000000000000000000000000.00000000');assert.equal(e.current.comparisons[0].invoiceAmount,'5.00');assert.equal(e.matchApproved,false);
});
test('AP rejects raw string exponent from a non-Decimal source',async()=>{const f=fixture();f.amounts('5e+0','5e+0');await assert.rejects(f.ap(),/ACC02_EVIDENCE_INVALID/)});
