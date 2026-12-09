import assert from 'node:assert/strict';
import test from 'node:test';
import {currentClientInvoiceRegister as register,currentClientInvoiceDetail as detail,clientInvoiceAction as action,requireClientInvoiceReceipt as receipt,sameClientInvoiceReview as sameReview} from './client-invoice-scope.ts';
const row={id:'I',companyId:'C',projectId:'P',customerId:'U',customer:{id:'U'},state:'DRAFT'};
const line={id:'L',companyId:'C',projectId:'P',clientInvoiceId:'I'};
const full={...row,project:{id:'P'},items:[line]};
const query=data=>({isSuccess:true,isFetching:false,isPaused:false,data:{data}});
test('fresh register rejects mixed scope, duplicate identities and retained failed or paused reads',()=>{
 assert.deepEqual(register(query([row]),true,'P'),[row]);assert.deepEqual(register(query([]),true,'P'),[]);
 for(const rows of [[row,row],[row,{...row,id:'B',companyId:'D'}],[{...row,projectId:'Q'}],[{...row,customer:{id:'X'}}]])assert.equal(register(query(rows),true,'P'),undefined);
 for(const patch of [{isSuccess:false},{isFetching:true},{isPaused:true}])assert.equal(register({...query([row]),...patch},true,'P'),undefined);
 assert.equal(register(query([row]),false,'P'),undefined);
});
test('detail must match currently listed invoice and every retained line',()=>{
 assert.equal(detail(query(full),true,'P','I',row),full);
 for(const changed of [{...full,companyId:'D'},{...full,customerId:'X',customer:{id:'X'}},{...full,project:{id:'Q'}},{...full,items:[line,line]},{...full,items:[{...line,clientInvoiceId:'OTHER'}]},{...full,items:[{...line,projectId:'Q'}]}]){
 assert.equal(detail(query(changed),true,'P','I',row),undefined);assert.throws(()=>receipt({data:changed},row),/SCOPE_MISMATCH/);}
 assert.equal(detail(query(full),true,'P','I',undefined),undefined);assert.equal(detail(query(full),false,'P','I',row),undefined);
});
test('action permissions and state are checked separately; valid later receipt remains readable',()=>{
 const permissions=['finance.client_invoice.view','finance.client_invoice.edit','finance.client_invoice.approve'];
 assert.equal(action(row,permissions,'edit'),true);assert.equal(action(row,permissions,'submit'),false);assert.equal(action(row,permissions,'approve'),false);
 assert.equal(action({...row,state:'SUBMITTED'},permissions,'approve'),true);assert.equal(action(undefined,permissions,'edit'),false);
 assert.equal(action(row,['finance.client_invoice.edit'],'edit'),false);
 const response={data:{...full,state:'APPROVED'}};assert.equal(receipt(response,row),response);
});

test('unchanged background read preserves the same reviewed draft without granting actions while evidence is unavailable',()=>{
 const saved={...full,reviewPin:'a'.repeat(64)};
 const next={...saved,items:[{...line}]};
 assert.equal(sameReview(saved,detail({...query(next),isFetching:true},true,'P','I',row)),false);
 assert.equal(sameReview(saved,detail(query(next),true,'P','I',row)),true);
 for(const changed of [{...next,reviewPin:'b'.repeat(64)},{...next,reviewPin:undefined},{...next,reviewPin:'bad'},{...next,id:'J'},{...next,companyId:'D'},{...next,projectId:'Q'},{...next,customerId:'V'},{...next,state:'SUBMITTED'}])assert.equal(sameReview(saved,changed),false);
 assert.equal(sameReview(null,next),false);
});

import {currentSupplierInvoice as supplierDetail,currentSupplierInvoiceRegister as supplierRegister,sameSupplierInvoiceReview as sameSupplierReview} from './supplier-invoice-scope.ts';
test('supplier detail requires current authorized scope; equivalent refreshed pin retains draft identity',()=>{
 const listed={id:'S',companyId:'C',projectId:'P',supplierId:'V',supplier:{id:'V'},state:'DRAFT'};
 const item={id:'L',companyId:'C',projectId:'P',supplierInvoiceId:'S'};
 const first={...listed,project:{id:'P'},items:[item],reviewPin:'a'.repeat(64)};
 const read=(value,patch={})=>supplierDetail({...query(value),...patch},true,'P','S',listed);
 assert.equal(read(first),first);
 assert.equal(sameSupplierReview(first,read({...first,items:[{...item}]})),true);
 for(const patch of [{isFetching:true},{isPaused:true},{isSuccess:false}]){assert.equal(read(first,patch),undefined);assert.equal(sameSupplierReview(first,read(first,patch)),false);}
 assert.equal(supplierDetail(query(first),false,'P','S',listed),undefined);
 assert.equal(supplierDetail(query(first),true,'P','S',undefined),undefined);
 for(const row of [{...first,companyId:'other'},{...first,projectId:'other'},{...first,supplierId:'other'},{...first,items:[{...item,supplierInvoiceId:'other'}]},{...first,items:[item,item]}])assert.equal(read(row),undefined);
 for(const row of [{...first,reviewPin:'b'.repeat(64)},{...first,reviewPin:undefined},{...first,state:'SUBMITTED'}])assert.equal(sameSupplierReview(first,read(row)),false);
});

 test('supplier register withholds stale, unauthorized, duplicate and mixed Company or Project rows',()=>{
 const row={id:'S',companyId:'C',projectId:'P',supplierId:'V',supplier:{id:'V'},state:'DRAFT'};
 const read=(rows,patch={})=>supplierRegister({...query(rows),...patch},true,'P');
 assert.deepEqual(read([row,{...row,id:'S2'}]),[row,{...row,id:'S2'}]);
 assert.deepEqual(read([]),[]);
 for(const patch of [{isFetching:true},{isPaused:true},{isSuccess:false}])assert.equal(read([row],patch),undefined);
 assert.equal(supplierRegister(query([row]),false,'P'),undefined);
 for(const bad of [null,{...row,id:''},{...row,companyId:''},{...row,projectId:'Q'},{...row,supplierId:'X'}])assert.equal(read([bad]),undefined);
 assert.equal(read([row,row]),undefined);
 assert.equal(read([row,{...row,id:'S2',companyId:'D'}]),undefined);
 });
