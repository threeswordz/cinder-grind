import assert from 'node:assert/strict';
import test from 'node:test';
import {matchesXpDispatchEvent as matches,matchesXpDispatchAckSource as ack} from '../../dist/procurement/xp-dispatch-event-integrity.js';
const id=n=>n.toString(16).padStart(8,'0')+'-0000-0000-0000-000000000000';
const pin=()=>({companyId:id(1),purchaseOrderId:id(2),projectIds:[id(3),id(4)],kind:'DISPATCH',channel:'EMAIL',recipient:'supplier@example.invalid',evidenceReference:'Synthetic reported send',pdfFileName:'PO-X.pdf',acknowledgesEventId:null,actorUserId:id(5),originSessionId:id(6),requestKey:id(7),bodyDigest:'a'.repeat(64)});
const row=(p=pin())=>({...p,projectIds:[...p.projectIds],id:id(8),recordedAt:new Date('2026-12-03T00:00:00Z')});
test('exact stored dispatch and acknowledgement receipts match complete command pins',()=>{
 const p=pin();assert.equal(matches(row(p),p),true);
 const a={...p,kind:'ACKNOWLEDGMENT',pdfFileName:null,acknowledgesEventId:id(8)};assert.equal(matches(row(a),a),true);
});
test('even an unchanged digest cannot disguise mutated persisted event columns',()=>{
 const p=pin();for(const [key,value] of Object.entries({companyId:id(99),purchaseOrderId:id(99),kind:'ACKNOWLEDGMENT',channel:'LINE',recipient:'different',evidenceReference:'different',pdfFileName:'wrong.pdf',acknowledgesEventId:id(99),actorUserId:id(99),originSessionId:id(99),requestKey:id(99),bodyDigest:'b'.repeat(64),id:'invalid',recordedAt:new Date(NaN)}))assert.equal(matches({...row(p),[key]:value},p),false,key);
});
test('exact ordered unique Project allocation pins are mandatory',()=>{
 const p=pin();for(const projects of [[id(3)],[id(4),id(3)],[id(3),id(3)],[id(3),id(4),id(9)]])assert.equal(matches({...row(p),projectIds:projects},p),false);
 const bad={...p,projectIds:[id(3),id(3)]};assert.equal(matches(row(bad),bad),false);
});
test('historical acknowledgement binds exact original dispatch PDF and source identity',()=>{
 const p=pin(),r=row(p),expected={id:r.id,companyId:p.companyId,purchaseOrderId:p.purchaseOrderId,projectIds:p.projectIds,pdfFileName:p.pdfFileName};
 assert.equal(ack(r,expected),true);
 for(const patch of [{id:id(99)},{companyId:id(99)},{purchaseOrderId:id(99)},{projectIds:[id(3),id(9)]},{kind:'ACKNOWLEDGMENT'},{acknowledgesEventId:id(9)},{pdfFileName:'other.pdf'},{actorUserId:''},{originSessionId:''},{requestKey:''},{bodyDigest:'bad'},{channel:'OTHER'}])assert.equal(ack({...r,...patch},expected),false);
});
