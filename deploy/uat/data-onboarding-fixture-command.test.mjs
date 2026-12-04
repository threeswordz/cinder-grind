import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp,realpath,rm,symlink,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readOnboardingFixtureInput,runOnboardingFixtureInput} from './data-onboarding-fixture-command.mjs';
const pin='a'.repeat(64);
const envelope=()=>({authority:{bindings:[{},{}],scopes:[{},{}],source:[{},{}],expectedMappingFingerprint:pin,expectedSourceFingerprint:pin,expectedPhysicalMappingFingerprint:pin},documents:{scopes:[{},{}],source:[],mapping:[],expectedSourceFingerprint:pin,expectedMappingFingerprint:pin,expectedScopeFingerprint:pin},expectedIntegratedFingerprint:pin});
const stream=x=>Readable.from([Buffer.from(JSON.stringify(x))]);
async function fixture(fn){
 const identity=randomBytes(16).toString('hex'),url='postgresql://fixture:secret@127.0.0.1:5432/data_intake_'+identity,root=await realpath(tmpdir()),workspace=await mkdtemp(join(root,'erp-syn-doc-tieout-'+identity+'-'));
 const env={NODE_ENV:'test',DATA_INTAKE_FIXTURE_DATABASE_URL:url,DATA_INTAKE_FIXTURE_IDENTITY:identity,DATA_INTAKE_DOCUMENT_WORKSPACE:workspace};const old=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env);
 try{await fn({identity,url,workspace,env});}finally{for(const [k,v] of Object.entries(old))v===undefined?delete process.env[k]:process.env[k]=v;await rm(workspace,{recursive:true,force:true});}
}
test('bounded stream binds both projections to runner-owned identity and private workspace',()=>fixture(async f=>{const x=envelope(),bytes=Buffer.from(JSON.stringify(x));const r=await readOnboardingFixtureInput(Readable.from([bytes.subarray(0,31),bytes.subarray(31)]));assert.deepEqual(r,{authority:{...x.authority,url:f.url,identity:f.identity},documents:{...x.documents,url:f.url,identity:f.identity,workspace:f.workspace},expectedIntegratedFingerprint:pin});}));
test('input cannot override connection, workspace, identity, pin mode or scope count',()=>fixture(async()=>{for(const mutate of [x=>x.authority.url='postgresql://retained',x=>x.documents.workspace='/tmp/real',x=>x.documents.identity='b'.repeat(32),x=>x.mode='fingerprint',x=>x.authority.scopes.pop(),x=>delete x.documents.expectedScopeFingerprint,x=>x.expectedIntegratedFingerprint=7,x=>x.documents.mapping=Array(101).fill({})]){const x=envelope();mutate(x);await assert.rejects(readOnboardingFixtureInput(stream(x)));assert.equal((await runOnboardingFixtureInput(stream(x))).status,'HOLD');}}));
test('malformed UTF8, BOM, malformed JSON, non-byte chunks and oversized streams hold',()=>fixture(async()=>{for(const chunks of [[Buffer.from([0xff])],[Buffer.from('\ufeff'+JSON.stringify(envelope()))],[Buffer.from('{')],['{}'],[Buffer.alloc(1024*1024),Buffer.from('x')]]){assert.equal((await runOnboardingFixtureInput(Readable.from(chunks))).status,'HOLD');}}));
test('non-test, retained database, wrong identity and non-private workspace hold',()=>fixture(async f=>{for(const [key,value] of [['NODE_ENV','production'],['DATA_INTAKE_FIXTURE_DATABASE_URL',f.url.replace('data_intake_','retained_')],['DATA_INTAKE_FIXTURE_IDENTITY','b'.repeat(32)],['DATA_INTAKE_DOCUMENT_WORKSPACE',join(f.workspace,'missing')]]){process.env[key]=value;assert.equal((await runOnboardingFixtureInput(stream(envelope()))).status,'HOLD');process.env[key]=f.env[key];}await chmod(f.workspace,0o755);assert.equal((await runOnboardingFixtureInput(stream(envelope()))).status,'HOLD');}));
test('symlink workspace cannot select other custody',()=>fixture(async f=>{const link=f.workspace+'-link';try{await symlink(f.workspace,link);process.env.DATA_INTAKE_DOCUMENT_WORKSPACE=link;assert.equal((await runOnboardingFixtureInput(stream(envelope()))).status,'HOLD');}finally{await rm(link,{force:true});}}));
test('actual CLI rejects unsafe envelope and extra arguments without leaking source or connection',()=>fixture(async()=>{const cli=fileURLToPath(new URL('./data-onboarding-fixture-command.mjs',import.meta.url));for(const args of [['--compare'],['--compare','extra'],['--fingerprint']]){const x=envelope();x.documents.workspace='PRIVATE_SOURCE_STRING';const p=spawnSync(process.execPath,[cli,...args],{input:JSON.stringify(x),encoding:'utf8',timeout:5000});assert.equal(p.status,1);assert.equal(JSON.parse(p.stdout).status,'HOLD');assert.doesNotMatch(p.stdout+p.stderr,/PRIVATE_SOURCE_STRING|postgresql:|secret/);}}));
