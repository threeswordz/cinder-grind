import test from 'node:test';
import assert from 'node:assert/strict';
import {freshPaymentRead as fresh,scopedPaymentRead as scoped,paymentActionContext as action} from './payment-action-context.ts';
const row={id:'A',projectId:'P',state:'DRAFT',cancelledAt:null,amount:'90071992547409.93'};
const query=(extra={})=>({isSuccess:true,isFetching:false,isPaused:false,data:{data:row},...extra});
test('fresh authorized detail preserves exact decimal and identity',()=>{assert.equal(scoped(query(),true,'P','A'),row);assert.equal(scoped(query(),true,'P','A').amount,'90071992547409.93');});
test('retained data is not exposed while authorization absent, denied, fetching or paused',()=>{for(const q of [query({isSuccess:false}),query({isFetching:true}),query({isPaused:true})]){assert.equal(fresh(q,true),undefined);assert.equal(scoped(q,true,'P','A'),undefined);}assert.equal(scoped(query(),false,'P','A'),undefined);assert.equal(fresh(query({data:undefined}),true),undefined);});
test('foreign record, Project or empty selection cannot be read or used for an action',()=>{for(const [p,id] of [['P','B'],['Q','A'],['','A'],['P','']]){const r=scoped(query(),true,p,id);assert.equal(r,undefined);assert.equal(action({projectId:p,paymentId:id,row:r,fresh:!!r,busy:false,permissions:['finance.payment.view','finance.payment.edit']},'edit'),false);}});
test('fresh lists remain available and denied refresh hides retained choices',()=>{const data=[{id:'A'},{id:'B'}];assert.equal(fresh(query({data:{data}}),true),data);assert.equal(fresh(query({data:{data},isSuccess:false}),true),undefined);});
