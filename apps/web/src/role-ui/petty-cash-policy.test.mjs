import assert from 'node:assert/strict';
import test from 'node:test';
import {emptyStep,isMoney,requestActions as actions,requestKinds as kinds,stateLabel,requestLabel,stepLabel,stepBody as body} from '../finance/petty-cash-policy.ts';
const who=(userId,...names)=>({userId,permissions:['view',...names].map(n=>'finance.petty_cash.'+n)});
const store=who('store','request'),manager=who('manager','request','review'),nancy=who('nancy','request','approve');
const site={kind:'SITE',custodianUserId:'store',limitAmount:'100.00',balance:'0',holdsMainFund:false},main={kind:'MAIN',custodianUserId:'nancy',limitAmount:'500.00',balance:'50',holdsMainFund:true};
const row=(change={})=>({kind:'EXPENSE',state:'SUBMITTED',needsReview:true,requestedBy:{id:'store'},reviewedBy:null,...change});
test('requests come from the custodian, and site limits from the project manager',()=>{
 assert.deepEqual(kinds(site,store),['EXPENSE','TOP_UP']);assert.deepEqual(kinds({...site,limitAmount:null},store),[]);
 assert.deepEqual(kinds(site,manager),['LIMIT']);assert.deepEqual(kinds(site,nancy),[]);assert.deepEqual(kinds(main,nancy),['EXPENSE','TOP_UP','RETURN','LIMIT']);
});
test('a site claim goes store, project manager, approver, then back to the custodian',()=>{
 assert.deepEqual(actions(site,row(),store),['cancel']);assert.deepEqual(actions(site,row(),manager),['review','reject']);assert.deepEqual(actions(site,row(),nancy),['reject']);
 const reviewed=row({state:'REVIEWED',reviewedBy:{id:'manager'}});
 assert.deepEqual(actions(site,reviewed,manager),[]);assert.deepEqual(actions(site,reviewed,nancy),['approve','reject']);
 assert.deepEqual(actions(site,row({state:'APPROVED'}),store),['pay','cancel']);assert.deepEqual(actions(site,row({state:'APPROVED',kind:'TOP_UP'}),store),['receive','cancel']);
 for(const state of ['PAID','RECEIVED','REJECTED','CANCELLED'])assert.deepEqual(actions(site,row({state}),store),[]);
});
test('only the main fund holder approves their own request',()=>{
 const own=row({needsReview:false,requestedBy:{id:'nancy'}});
 assert.deepEqual(actions(main,own,nancy),['approve','cancel']);assert.deepEqual(actions({...site,custodianUserId:'nancy'},own,nancy),['cancel']);
 assert.deepEqual(actions(main,own,{userId:'nancy',permissions:['finance.petty_cash.approve']}),['cancel']);
});
test('a payment needs its amount, voucher and receipt or certificate reason',()=>{
 const pay={...emptyStep,amount:'5.50',date:'2026-01-05',recipientName:'Shop',voucher:'v',receipt:'r'};
 assert.equal(body('pay',1,pay).evidence[1].kind,'RECIPIENT_RECEIPT');assert.equal(body('pay',1,{...pay,noReceipt:true}),null);
 assert.equal(body('pay',1,{...pay,noReceipt:true,missingReason:'none'}).evidence[1].kind,'EXPENSE_CERTIFICATE');
 for(const change of [{amount:'0.00'},{amount:'1.234'},{voucher:''},{receipt:''},{date:''},{recipientName:' '}])assert.equal(body('pay',1,{...pay,...change}),null);
 assert.equal(body('reject',1,emptyStep),null);assert.deepEqual(body('approve',3,emptyStep),{expectedVersion:3});assert.equal(isMoney('1e3'),false);
 assert.equal(stateLabel(row()),'Waiting for project manager review');
});
test('unused cash is returned by the holder and confirmed only by the main fund holder',()=>{
 const cash={...site,balance:'12.50'},back=row({kind:'RETURN',needsReview:false}),seen={...cash,holdsMainFund:true};
 assert.deepEqual(kinds(cash,store),['EXPENSE','TOP_UP','RETURN']);assert.equal(kinds({...main,balance:'0.00'},nancy).includes('RETURN'),false);
 assert.deepEqual(actions(cash,back,store),['cancel']);assert.deepEqual(actions(cash,back,manager),[]);assert.deepEqual(actions(seen,back,nancy),['receive','reject']);
 assert.deepEqual([stateLabel(back),stateLabel(row({kind:'RETURN',state:'RECEIVED'}))],['Waiting for the main fund to confirm the cash','Returned to main fund']);
});
test('surplus main-fund cash is banked and recorded only by its holder',()=>{
 const fund={...main,balance:'50.00'},bank=row({kind:'RETURN',needsReview:false,requestedBy:{id:nancy.userId}}),holder={...fund,custodianUserId:nancy.userId};
 assert.ok(kinds(holder,nancy).includes('RETURN'));assert.ok(actions(holder,bank,nancy).includes('receive'));assert.equal(actions(holder,bank,store).includes('receive'),false);
 assert.deepEqual([requestLabel('MAIN','RETURN'),requestLabel('SITE','RETURN'),stepLabel('MAIN','RETURN','receive'),stateLabel(bank,'MAIN')],['Pay surplus into the bank','Return to main fund','Record bank deposit','To be paid into the bank']);
});
