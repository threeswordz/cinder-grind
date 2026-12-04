import test from 'node:test';
import assert from 'node:assert/strict';
import {matchesXpRootTransition} from './xp-root-transition-readback.ts';
const root={id:'root',companyId:'company',purchaseOrderId:'po',supplierId:'supplier',warehouseId:'warehouse',createdByUserId:'maker',version:7,status:'CHECKED'};
const child=(id,projectId,version)=>({id,companyId:root.companyId,xpRootId:root.id,purchaseOrderId:root.purchaseOrderId,projectId,supplierId:root.supplierId,warehouseId:root.warehouseId,createdByUserId:root.createdByUserId,version,status:'CHECKED',checkedByUserId:'checker',checkedAt:new Date(100),checkNote:'verified',voidReason:null});
const children=[child('a','project-a',2),child('b','project-b',3)];
const returned={...root,status:'HELD',version:8};
const rows=children.map(c=>({...c,status:'HELD',version:c.version+1,checkedByUserId:null,checkedAt:null,checkNote:null}));
const reason='recheck';
const check=(r=returned,cs=rows,b=root,old=children)=>matchesXpRootTransition(b,old,r,cs,'RETURN',reason);
test('return proves exact root and every child with independent versions regardless of row order',()=>{
 assert.equal(check(),true);assert.equal(check(returned,[...rows].reverse()),true);
 assert.equal(check(returned,rows.slice(0,1)),false);assert.equal(check(returned,[rows[0],rows[0]]),false);
 assert.equal(check(returned,[...rows,{...rows[0],id:'extra'}]),false);
});
test('rejects root identity, status, version and overflow drift',()=>{
 assert.equal(check(null),false);
 for(const [k,v] of Object.entries({id:'other',companyId:'other',purchaseOrderId:'other',supplierId:'other',warehouseId:'other',createdByUserId:'other',status:'CHECKED',version:9}))assert.equal(check({...returned,[k]:v}),false,k);
 assert.equal(check({...returned,version:2147483648},rows,{...root,version:2147483647}),false);
});
test('rejects child scope, ancestry, version, check or void reason drift',()=>{
 for(const [k,v] of Object.entries({companyId:'other',xpRootId:'other',purchaseOrderId:'other',projectId:'other',supplierId:'other',warehouseId:'other',createdByUserId:'other',status:'CHECKED',version:7,checkedByUserId:'checker',checkedAt:new Date(),checkNote:'old',voidReason:'other'}))assert.equal(check(returned,[{...rows[0],[k]:v},rows[1]]),false,k);
 assert.equal(check(returned,rows,root,[{...children[0],xpRootId:null},children[1]]),false);
});
test('void proves exact reason and cleared check while retaining each child identity',()=>{
 const r={...root,status:'VOID',version:8};const cs=rows.map(c=>({...c,status:'VOID',voidReason:reason}));
 assert.equal(matchesXpRootTransition(root,children,r,cs,'VOID',reason),true);
 assert.equal(matchesXpRootTransition(root,children,r,[{...cs[0],voidReason:null},cs[1]],'VOID',reason),false);
});
