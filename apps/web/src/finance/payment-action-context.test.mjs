import test from 'node:test';
import assert from 'node:assert/strict';
import {paymentActionContext as allowed} from './payment-action-context.ts';
const input = (extra = {}) => ({projectId:'P',paymentId:'A',row:{id:'A',projectId:'P',state:'DRAFT',cancelledAt:null},fresh:true,busy:false,permissions:['finance.payment.view','finance.payment.edit','finance.payment.submit','finance.payment.approve','finance.payment.reject','finance.payment.cancel'],...extra});
const actions=['edit','submit','approve','reject','cancel'];
test('draft, submitted and approved records expose only their existing lifecycle actions',()=>{
 for(const [state,expected] of [['DRAFT',['edit','submit']],['SUBMITTED',['approve','reject']],['APPROVED',['cancel']],['REJECTED',[]],['CANCELLED',[]]]) {
  const v=input();v.row.state=state;assert.deepEqual(actions.filter(a=>allowed(v,a)),expected);
 }
});
test('stale, fetching, busy, missing and cross-project/record data disable all mutations',()=>{
 for(const extra of [{fresh:false},{busy:true},{paymentId:'B'},{projectId:'Q'},{row:undefined},{paymentId:''},{projectId:''}]) assert(actions.every(a=>!allowed(input(extra),a)));
});
test('view and action permissions are both necessary; cancelled evidence always denies',()=>{
 for(const permissions of [[],['finance.payment.edit'],['finance.payment.view']])assert.equal(allowed(input({permissions}),'edit'),false);
 const v=input();v.row.cancelledAt='2026-12-03';assert(actions.every(a=>!allowed(v,a)));
});
