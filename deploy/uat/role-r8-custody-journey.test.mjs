import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {runCustodyJourney} from './role-r8-custody-journey.mjs';
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const candidateSha='8f1686643a6541a31e186c664e7178760a0a2cd3',treeSha='ecd41a4075227291b3db02c3e76cf46671f34dc9';
const m={purpose:'DISPOSABLE_SYNTHETIC_CUSTODY',candidateSha,treeSha,fixtureKey:'SYN_CUSTODY',companyId:uuid(1),projectId:uuid(2),equipmentId:uuid(3),borrowerEmployeeId:uuid(4),storeUserId:uuid(5),issuedOn:'2026-11-01',dueOn:'2026-11-03',returnedOn:'2026-11-02'};
const root='/equipment/custody';
async function fixture(fault={},patch={},override={}){
 let row=fault.initial?{id:uuid(9)}:null,read=0;const requests=[];const ok=(data,status=200)=>({status,body:{data}}),denial=code=>({status:409,body:{code}});
 const call=async req=>{requests.push(structuredClone(req));assert.equal(req.role,'STORE');assert.equal(req.candidateSha,candidateSha);assert.equal(req.treeSha,treeSha);assert.equal(req.fixtureKey,m.fixtureKey);
  if(req.path==='/auth/me')return ok({id:fault.actor?uuid(90):m.storeUserId,companyId:m.companyId,permissions:['equipment.custody.view','equipment.custody.manage']});
  if(req.method==='GET'&&req.path===root+'?projectId='+m.projectId+'&equipmentId='+m.equipmentId){read++;const out=row?structuredClone(row):null;if(out&&fault.scope)out.projectId=uuid(99);if(out&&fault.history&&read>=4)out.issuedByUserId=uuid(99);return ok(out?[out]:[]);}
  if(req.method==='POST'&&req.path===root){if(row){if(fault.duplicate)row.conditionOut='ALTERED';return denial('EQUIPMENT_ALREADY_CHECKED_OUT');}row={id:uuid(6),companyId:m.companyId,...req.body,issuedByUserId:m.storeUserId,returnedOn:null,conditionIn:null,returnedByUserId:null};return ok({id:row.id},201);}
  if(req.method==='POST'&&req.path===root+'/'+uuid(6)+'/return'){if(row.returnedOn){if(fault.replay)row.conditionIn='ALTERED';return denial('EQUIPMENT_CUSTODY_ALREADY_RETURNED');}Object.assign(row,req.body,{returnedByUserId:m.storeUserId});return ok({id:row.id,...req.body},201);}
  throw Error('UNEXPECTED');};
 const manifestBytes=Buffer.from(JSON.stringify({...m,...patch}));const result=await runCustodyJourney({manifestBytes,expectedManifestSha256:createHash('sha256').update(manifestBytes).digest('hex'),candidateSha,treeSha,call,...override});return {result,requests,row};
}
const reject=async(fault,code,started)=>{const {result}=await fixture(fault);assert.equal(result.status,'BLOCKED');assert.equal(result.reason,'ROLE_R8_CUSTODY_'+code);assert.equal(result.cleanupRequired,started);assert.deepEqual(result.observed,[]);};
test('synthetic checkout, duplicate conflict, return, replay conflict with exact retained row',async()=>{const {result,row,requests}=await fixture();assert.equal(result.status,'SYNTHETIC_CUSTODY_JOURNEY_OBSERVED');assert.equal(result.calls,10);assert.equal(requests.length,10);assert.equal(row.returnedByUserId,m.storeUserId);assert.equal(result.cleanupRequired,true);assert.equal(result.auditVerified,false);assert.equal(result.acceptedRequirements,0);});
test('candidate mismatch and invalid calendar stop before calls',async()=>{for(const [patch,override] of [[{}, {candidateSha:'f'.repeat(40)}],[{issuedOn:'2026-02-30'},{}],[{purpose:'PRODUCTION'},{}]]){const {result,requests}=await fixture({},patch,override);assert.equal(result.status,'BLOCKED');assert.equal(requests.length,0);assert.equal(result.cleanupRequired,false);}});
test('wrong actor and pre-existing loan stop before writes',async()=>{await reject({actor:true},'ACTOR',false);await reject({initial:true},'NOT_EMPTY',false);});
test('wrong scope after checkout blocks and requires fixture cleanup',async()=>{await reject({scope:true},'READBACK',true);});
test('duplicate conflict must preserve original open record',async()=>{await reject({duplicate:true},'READBACK',true);});
test('return must retain original issuer and loan data',async()=>{await reject({history:true},'READBACK',true);});
test('repeat return must not change returned condition',async()=>{await reject({replay:true},'RETURN_STATE',true);});
