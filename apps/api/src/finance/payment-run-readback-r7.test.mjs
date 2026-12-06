import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {paymentRunMemberKey} from './payment-run-submit.ts';
import {parseRunAudit,projectRunReadback} from './payment-run-readback.ts';
import {verifyPaymentRunReplay} from './payment-run-replay-evidence.ts';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const scope={companyId:id(1),projectId:id(2),actorUserId:id(3)};
const audit=parseRunAudit({actionKey:'run-private',workflowCode:'PAY',members:[{paymentId:id(4),approvalInstanceId:id(6)},{paymentId:id(5),approvalInstanceId:id(7)}]});
const makePayment=(m,state)=>({id:m.paymentId,companyId:scope.companyId,projectId:scope.projectId,paymentNumber:'PAY-'+m.paymentId.at(-1),paymentDirection:'OUTBOUND',currencyCode:'THB',amount:'90071992547409.93',state,approvalInstanceId:m.approvalInstanceId,submittedByUserId:scope.actorUserId,approvalInstance:{companyId:scope.companyId,entityType:'PAYMENT',entityId:m.paymentId,workflow:{workflowCode:audit.workflowCode}}});
async function fixture(fn){
 const db=new DatabaseSync(':memory:');
 try{
  db.exec('CREATE TABLE replay(companyId TEXT,userId TEXT,actionKey TEXT,actionType TEXT,entityType TEXT,entityId TEXT,payloadHash TEXT,PRIMARY KEY(companyId,userId,actionKey)); CREATE TABLE payment(id TEXT PRIMARY KEY,companyId TEXT,projectId TEXT,facts TEXT);');
  const insert=db.prepare('INSERT INTO replay VALUES(?,?,?,?,?,?,?)');
  insert.run(scope.companyId,scope.actorUserId,audit.actionKey,'PAYMENT_RUN_SUBMIT','PROJECT',scope.projectId,'a'.repeat(64));
  for(const m of audit.members){const k=paymentRunMemberKey(audit.actionKey,m.paymentId);insert.run(scope.companyId,scope.actorUserId,k,'PAYMENT_SUBMIT','PAYMENT',m.paymentId,'b'.repeat(64));insert.run(id(9),scope.actorUserId,k,'PAYMENT_APPROVE','PAYMENT',m.paymentId,'c'.repeat(64));insert.run(scope.companyId,id(9),k,'PAYMENT_APPROVE','PAYMENT',m.paymentId,'d'.repeat(64));}
  for(const [i,m] of audit.members.entries()){const p=makePayment(m,i?'CANCELLED':'APPROVED');db.prepare('INSERT INTO payment VALUES(?,?,?,?)').run(p.id,p.companyId,p.projectId,JSON.stringify(p));}
  const read=q=>{const w=q.where,keys=w.actionKey.in;return Promise.resolve(db.prepare('SELECT companyId,userId,actionKey,actionType,entityType,entityId,payloadHash FROM replay WHERE companyId=? AND userId=? AND actionKey IN ('+keys.map(()=>'?').join(',')+') ORDER BY actionKey DESC LIMIT ?').all(w.companyId,w.userId,...keys,q.take));};
  const readback=async()=>{await verifyPaymentRunReplay(scope,audit,paymentRunMemberKey,read);const rows=db.prepare('SELECT facts FROM payment WHERE companyId=? AND projectId=? ORDER BY id DESC').all(scope.companyId,scope.projectId).map(r=>JSON.parse(r.facts));return projectRunReadback(scope.companyId,scope.projectId,scope.actorUserId,audit,rows);};
  await fn(db,readback);
 }finally{db.close();}
}
test('canonical member key, actual scoped SQL read and projection agree; foreign decoys excluded',()=>fixture(async(db,readback)=>{const before=db.prepare('SELECT count(*) n FROM replay').get().n;const rows=await readback();assert.deepEqual(rows.map(r=>r.state),['APPROVED','CANCELLED']);assert.equal(rows[0].amount,'90071992547409.93');assert(!JSON.stringify(rows).includes(audit.actionKey));assert.equal(db.prepare('SELECT count(*) n FROM replay').get().n,before);}));
test('foreign decoy cannot replace missing scoped member replay',()=>fixture(async(db,readback)=>{db.prepare('DELETE FROM replay WHERE companyId=? AND userId=? AND actionKey=?').run(scope.companyId,scope.actorUserId,paymentRunMemberKey(audit.actionKey,audit.members[0].paymentId));await assert.rejects(readback,/REPLAY_EVIDENCE_INVALID/);}));
test('valid replay does not rescue changed payment approval ancestry',()=>fixture(async(db,readback)=>{const m=audit.members[0],p=makePayment(m,'APPROVED');p.approvalInstance.entityId=id(9);db.prepare('UPDATE payment SET facts=? WHERE id=?').run(JSON.stringify(p),m.paymentId);await assert.rejects(readback,/PAYMENT_RUN_EVIDENCE_INVALID/);}));
