import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { issueXpCheckCapability, verifyXpCheckCapability, xpCheckCapabilityBytes } from './xp-check-capability.mjs';
const uuid=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const hash=v=>createHash('sha256').update(v).digest('hex');
const key=Buffer.alloc(32,7), bytes=Buffer.from('synthetic receipt');
const evidence=[[uuid(11),uuid(12),'DELIVERY_NOTE',hash(bytes),false,uuid(13),'2026-12-02T00:00:00.000Z',null,'LOCAL','synthetic-receipt',bytes.length]];
const proof=()=>({targetId:uuid(1),keyId:uuid(2),transactionId:'4294967297',epoch:'5',companyId:uuid(3),userId:uuid(4),sessionId:uuid(5),rootId:uuid(6),revisionId:uuid(7),checkId:uuid(8),requestKey:uuid(9),rootVersion:2,factsDigest:hash('facts'),evidenceDigest:hash(JSON.stringify(['XP_ROOT_V1','evidence',evidence])),operationDigest:hash('operation'),roleCodes:['PROCUREMENT_OFFICER'],permissionCodes:['documents.document.view','inventory.receipt.view','inventory.receiving.check','inventory.receiving.view'],projectIds:[uuid(14),uuid(15)],issuedAt:1000,expiresAt:1060});
const read=async id=>{assert.equal(id,'synthetic-receipt');return bytes;};
const denied=/XP_CHECK_CAPABILITY_DENIED/;
test('fixed canonical wire tuple and positive actual byte proof',async()=>{
 const p=proof(), canonical=['XP_CHECK_CAPABILITY_V1',p.targetId,p.keyId,'4294967297','5',p.companyId,p.userId,p.sessionId,p.rootId,p.revisionId,p.checkId,p.requestKey,'2',p.factsDigest,p.evidenceDigest,p.operationDigest,'PROCUREMENT_OFFICER',p.permissionCodes.join(','),p.projectIds.join(','),'1000','1060'].join('\n');
 assert.equal(xpCheckCapabilityBytes(p).toString('ascii'),canonical);
 const signature=await issueXpCheckCapability(key,p,evidence,read,1000);
 assert.equal(signature,createHmac('sha256',key).update(canonical,'ascii').digest('hex'));
 verifyXpCheckCapability(key,p,signature,1059);
});
test('every claim is bound; altered transaction, tenant, actor, source, scope, digest or window fails',async()=>{
 const p=proof(), signature=await issueXpCheckCapability(key,p,evidence,read,1000);
 const changes={targetId:uuid(16),keyId:uuid(16),transactionId:'4294967298',epoch:'6',companyId:uuid(16),userId:uuid(16),sessionId:uuid(16),rootId:uuid(16),revisionId:uuid(16),checkId:uuid(16),requestKey:uuid(16),rootVersion:3,factsDigest:hash('other'),evidenceDigest:hash('other'),operationDigest:hash('other'),roleCodes:['EXTRA','PROCUREMENT_OFFICER'],permissionCodes:[...p.permissionCodes,'projects.access_all'],projectIds:[uuid(14),uuid(16)],issuedAt:999,expiresAt:1059};
 for(const [field,value] of Object.entries(changes)) assert.throws(()=>verifyXpCheckCapability(key,{...p,[field]:value},signature,1000),denied,field);
 assert.throws(()=>verifyXpCheckCapability(Buffer.alloc(32,8),p,signature,1000),denied);
 assert.throws(()=>verifyXpCheckCapability(key,p,'0'.repeat(64),1000),denied);
});
test('noncanonical, missing, malformed, duplicate, widened or out-of-range claims denied',()=>{
 const p=proof();
 for(const invalid of [{...p,extra:1},{...p,targetId:'other'},{...p,transactionId:'01'},{...p,transactionId:'18446744073709551616'},{...p,epoch:-1},{...p,projectIds:[uuid(15),uuid(14)]},{...p,projectIds:[uuid(14),uuid(14)]},{...p,projectIds:[uuid(14)]},{...p,roleCodes:['MANAGEMENT']},{...p,roleCodes:['PROCUREMENT_OFFICER','PROCUREMENT_OFFICER']},{...p,permissionCodes:['documents.document.view']},{...p,expiresAt:1061},{...p,rootVersion:1},{...p,factsDigest:p.factsDigest+'\n'},{...p,companyId:p.companyId+'\n'},{...p,projectIds:[uuid(14),,uuid(15)]}]) assert.throws(()=>xpCheckCapabilityBytes(invalid),denied);
});
test('missing, changed, unavailable or substituted evidence and bad key fail closed',async()=>{
 const p=proof();
 for(const [rows,reader] of [[[],read],[evidence,async()=>Buffer.from('tampered')],[evidence,async()=>{throw Error('private storage path');}],[evidence,async()=>Buffer.alloc(bytes.length)],[evidence.map(r=>r.map((v,i)=>i===9?'other':v)),read]]) await assert.rejects(issueXpCheckCapability(key,p,rows,reader,1000),denied);
 await assert.rejects(issueXpCheckCapability(Buffer.alloc(31),p,evidence,read,1000),denied);
});
test('expiry and not-yet-valid boundaries; no mutation across awaited read',async()=>{
 const p=proof(), signature=await issueXpCheckCapability(key,p,evidence,read,1000);
 for(const now of [999,1060,1061,NaN]) assert.throws(()=>verifyXpCheckCapability(key,p,signature,now),denied);
 await assert.rejects(issueXpCheckCapability(key,p,evidence,read,1060),denied);
 await assert.rejects(issueXpCheckCapability(key,p,evidence,async()=>{p.epoch='6';return bytes;},1000),denied);
});
