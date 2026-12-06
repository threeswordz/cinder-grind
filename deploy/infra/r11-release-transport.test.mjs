import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:https';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,readFileSync,rmSync,symlinkSync,chmodSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {verifyDisposableReleaseTransport} from './r11-release-transport.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
let setup,ca,key,otherCa,source;
before(()=>{
 setup=mkdtempSync(join(realpathSync(tmpdir()),'erp-r11-test-'));
 const repo=join(setup,'repo');mkdirSync(repo);
 const env={PATH:process.env.PATH,HOME:setup,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',LC_ALL:'C'};
 const git=(...args)=>execFileSync('git',args,{cwd:repo,env,encoding:'utf8'}).trim();
 git('init','-q','--object-format=sha1');writeFileSync(join(repo,'fixture.txt'),'synthetic source');git('add','fixture.txt');git('-c','user.name=Fixture','-c','user.email=fixture@invalid','-c','commit.gpgsign=false','commit','-qm','fixture');
 source={commit:git('rev-parse','HEAD'),tree:git('rev-parse','HEAD^{tree}')};
 function cert(n){const cert=join(setup,n+'.pem'),key=join(setup,n+'.key');execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert],{stdio:'ignore'});return {ca:readFileSync(cert),key:readFileSync(key)};}
 ({ca,key}=cert('server'));otherCa=cert('other').ca;
});
after(()=>{if(setup)rmSync(setup,{recursive:true,force:true});});
async function fixture(t,behavior){
 const workspace=mkdtempSync(join(realpathSync(tmpdir()),'erp-infra-r11-synthetic-')),dist=join(workspace,'dist');mkdirSync(dist,{mode:0o700});mkdirSync(join(dist,'assets'),{mode:0o700});
 const files={'release.json':Buffer.from(JSON.stringify(source)+'\n'),'index.html':Buffer.from('<title>Construction ERP</title><div id="root"></div><script type="module" src="/assets/app.js"></script>'),'assets/app.js':Buffer.from('console.log("release A");'),'assets/app.css':Buffer.from('body { color: black; }')};
 for(const [path,b] of Object.entries(files))writeFileSync(join(dist,path),b,{mode:0o600});
 const manifest={source,files:Object.entries(files).map(([path,b])=>({path,bytes:b.length,sha256:hash(b)}))};
 const requests=[],timers=[];
 const server=createServer({key,cert:ca},(q,s)=>{
  requests.push(q.url);const path=q.url==='/'?'index.html':q.url.slice(1),b=files[path];
  if(behavior?.(q,s,b,{dist,timers}))return;
  if(!b){s.writeHead(404).end();return;}
  s.writeHead(200,{'content-type':path.endsWith('.json')?'application/json':path.endsWith('.html')?'text/html':path.endsWith('.css')?'text/css':'text/javascript','content-length':b.length});s.end(b);
 });
 await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
 t.after(async()=>{for(const timer of timers)clearTimeout(timer);server.closeAllConnections();await new Promise(ok=>server.close(ok));rmSync(workspace,{recursive:true,force:true});});
 const input={workspace,origin:'https://127.0.0.1:'+server.address().port,observedSource:source,ca,caSha256:hash(ca),timeoutMs:3000};
 const repin=()=>{input.manifestBytes=Buffer.from(JSON.stringify(manifest));input.manifestSha256=hash(input.manifestBytes);};repin();
 const run=async()=>{const r=await verifyDisposableReleaseTransport(input);for(const k of ['productionAuthorized','hostExecutionVerified','backendIdentityVerified','rtoVerified'])assert.equal(r[k],false);return r;};
 return {workspace,dist,files,manifest,input,requests,run,repin};
}
test('actual fixture Git pin, exact local and served marker, HTML, JS and CSS match',async t=>{const f=await fixture(t),r=await f.run();assert.equal(r.status,'DISPOSABLE_RELEASE_TRANSPORT_PASS');assert.equal(r.verified,4);assert.deepEqual(r.source,source);assert.deepEqual(f.requests,['/release.json','/','/assets/app.js','/assets/app.css']);});
test('independent manifest and certificate pins fail before network',async t=>{const f=await fixture(t);f.input.manifestSha256='0'.repeat(64);assert.equal((await f.run()).code,'INPUT_PIN_HOLD');f.repin();f.input.caSha256='0'.repeat(64);assert.equal((await f.run()).code,'INPUT_PIN_HOLD');assert.deepEqual(f.requests,[]);});
test('source tree mismatch and local tampering hold before network',async t=>{const f=await fixture(t);f.manifest.source={...source,tree:'0'.repeat(40)};f.repin();assert.equal((await f.run()).code,'LOCAL_ARTIFACT_HOLD');f.manifest.source=source;f.repin();writeFileSync(join(f.dist,'assets/app.js'),'tampered');assert.equal((await f.run()).code,'LOCAL_ARTIFACT_HOLD');assert.deepEqual(f.requests,[]);});
test('bad marker and ambiguous or traversal paths fail before network',async t=>{const f=await fixture(t);f.manifest.files[0].sha256='0'.repeat(64);f.repin();assert.equal((await f.run()).code,'RELEASE_MARKER_HOLD');f.manifest.files[0].sha256=hash(f.files['release.json']);f.manifest.files[2].path='assets/../escape.js';f.repin();assert.equal((await f.run()).code,'MANIFEST_INVALID');assert.deepEqual(f.requests,[]);});
test('nonloopback, credentials and HTTP origin rejected before network',async t=>{const f=await fixture(t);for(const origin of ['https://192.0.2.1:443','https://user:pass@127.0.0.1:443','http://127.0.0.1:8080']){f.input.origin=origin;assert.equal((await f.run()).code,'NON_LOOPBACK_TARGET');}assert.deepEqual(f.requests,[]);});
test('wrong TLS trust anchor cannot reach HTTP',async t=>{const f=await fixture(t);f.input.ca=otherCa;f.input.caSha256=hash(otherCa);assert.equal((await f.run()).code,'TLS_OR_TRANSPORT_HOLD');assert.deepEqual(f.requests,[]);});
test('stale release marker with same length holds before HTML',async t=>{const f=await fixture(t,(q,s,b)=>{if(q.url==='/release.json'){s.writeHead(200,{'content-type':'application/json'}).end(Buffer.from(b.toString().replace(source.commit,'0'.repeat(40))));return true;}});assert.equal((await f.run()).code,'HTTP_DIGEST_HOLD');assert.deepEqual(f.requests,['/release.json']);});
test('valid ERP markers do not admit a stale same-length JS asset',async t=>{const f=await fixture(t,(q,s,b)=>{if(q.url==='/assets/app.js'){s.writeHead(200,{'content-type':'text/javascript'}).end(Buffer.from(b.toString().replace('release A','release B')));return true;}});const r=await f.run();assert.equal(r.code,'HTTP_DIGEST_HOLD');assert.equal(r.verified,2);});
test('redirect is not followed',async t=>{const f=await fixture(t,(q,s)=>{if(q.url==='/'){s.writeHead(302,{location:'/unexpected'}).end();return true;}});assert.equal((await f.run()).code,'HTTP_STATUS_HOLD');assert.deepEqual(f.requests,['/release.json','/']);});
test('wrong JS MIME and content encoding hold',async t=>{let encoding=false;const f=await fixture(t,(q,s,b)=>{if(q.url==='/assets/app.js'){s.writeHead(200,encoding?{'content-type':'text/javascript','content-encoding':'gzip'}:{'content-type':'text/html'}).end(b);return true;}});assert.equal((await f.run()).code,'HTTP_MIME_HOLD');encoding=true;assert.equal((await f.run()).code,'HTTP_ENCODING_HOLD');});
test('oversized chunked body and truncated body hold',async t=>{let short=false;const f=await fixture(t,(q,s,b)=>{if(q.url==='/assets/app.js'){s.writeHead(200,{'content-type':'text/javascript'});s.write(short?b.subarray(0,3):Buffer.concat([b,Buffer.from('x')]));s.end();return true;}});assert.equal((await f.run()).code,'HTTP_SIZE_HOLD');short=true;assert.equal((await f.run()).code,'HTTP_INCOMPLETE_HOLD');});
test('one total deadline holds even when server drips bytes',async t=>{const f=await fixture(t,(q,s,b,{timers})=>{if(q.url==='/release.json'){s.writeHead(200,{'content-type':'application/json'});s.write(b.subarray(0,1));timers.push(setTimeout(()=>s.end(b.subarray(1)),1000));return true;}});f.input.timeoutMs=150;const r=await f.run();assert.equal(r.code,'TRANSPORT_DEADLINE_HOLD');assert.equal(r.verified,0);});
test('post-transport local artifact mutation invalidates otherwise matching HTTP',async t=>{const f=await fixture(t,(q,s,b,{dist})=>{if(q.url==='/assets/app.css')writeFileSync(join(dist,'assets/app.js'),'changed');});const r=await f.run();assert.equal(r.code,'LOCAL_READBACK_HOLD');assert.equal(r.verified,4);});
test('symlinked artifact directory and non-private workspace hold before network',async t=>{const f=await fixture(t);chmodSync(f.workspace,0o755);assert.equal((await f.run()).code,'INPUT_OR_WORKSPACE_HOLD');chmodSync(f.workspace,0o700);rmSync(f.dist,{recursive:true});symlinkSync(f.workspace,f.dist);assert.equal((await f.run()).code,'INPUT_OR_WORKSPACE_HOLD');assert.deepEqual(f.requests,[]);});
