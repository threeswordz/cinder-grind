import assert from 'node:assert/strict';
import test from 'node:test';
import {assertDenialEnvelope} from './sec03-denial-response.mjs';
const path='/projects/00000000-0000-4000-8000-000000000001';
const body={type:'https://construction-erp.local/problems/project-not-found',title:'Not found',status:404,code:'PROJECT_NOT_FOUND',detail:'Project not found.',instance:'/api/v1'+path,correlationId:''};
const reply=(value=body,status=404,contentType='application/problem+json')=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':contentType}});
test('accepts only canonical generic missing Project response',async()=>{assert.equal(await assertDenialEnvelope(reply(),'PROJECT_NOT_FOUND',path),true);});
test('denies confidential payload in extra fields and free-text detail without echoing it',async()=>{for(const patch of [{data:{bank:'PRIVATE_CANARY'}},{errors:['PRIVATE_CANARY']},{detail:'PRIVATE_CANARY'},{instance:'/api/v1'+path+'?secret=PRIVATE_CANARY'},{correlationId:'PRIVATE_CANARY'}])await assert.rejects(assertDenialEnvelope(reply({...body,...patch}),'PROJECT_NOT_FOUND',path),e=>e.message==='DENIAL_DISCLOSURE_CONTRACT_INVALID'&&!e.message.includes('PRIVATE_CANARY'));});
test('wrong status, content type, code or malformed response cannot prove denial',async()=>{for(const r of [reply(body,401),reply(body,404,'text/html'),reply({...body,code:'OTHER'}),new Response('PRIVATE_CANARY',{status:404,headers:{'Content-Type':'application/problem+json'}})])await assert.rejects(assertDenialEnvelope(r,'PROJECT_NOT_FOUND',path),e=>!e.message.includes('PRIVATE_CANARY'));});
