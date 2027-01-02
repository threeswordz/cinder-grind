import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,copyFileSync,readFileSync,writeFileSync,rmSync,readdirSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:https';
import {performance} from 'node:perf_hooks';
const source=fileURLToPath(new URL('../production/',import.meta.url)), exec=promisify(execFile);
const index='<title>Construction ERP</title><div id="root"></div><script type="module" src="/assets/index-A.js"></script><link rel="stylesheet" href="/assets/index-B.css">';
const assets={'/assets/index-A.js':'import("./lazy/chunk-C.js");','/assets/index-B.css':'body{color:#222}','/assets/lazy/chunk-C.js':'export const loaded=true;'};
const baseRequests=['/api/v1/health','/','/release.json'], assetRequests=Object.keys(assets).sort();
async function exercise(scenario){
 const root=mkdtempSync(join(tmpdir(),'erp-r12-operator-'));let server;
 try{
  const repo=join(root,'repo'),prod=join(repo,'deploy','production'),dist=join(repo,'apps','web','dist'),tmp=join(root,'tmp');
  mkdirSync(prod,{recursive:true});mkdirSync(dist,{recursive:true});mkdirSync(tmp);
  const env={PATH:dirname(process.execPath)+':/usr/bin:/bin:/usr/local/bin',HOME:root,CURL_HOME:root,TMPDIR:tmp,LC_ALL:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',NO_PROXY:'*'};
  const run=(cmd,args)=>execFileSync(cmd,args,{cwd:repo,env,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:8000}).trim();
  for(const f of ['smoke.sh','write-web-release.sh','common.sh','load-env.mjs','validate-env.mjs'])copyFileSync(join(source,f),join(prod,f));
  run('git',['init','-q','--object-format=sha1']);run('git',['add','deploy']);run('git',['-c','user.name=Fixture','-c','user.email=fixture@invalid','-c','commit.gpgsign=false','commit','-qm','disposable']);
  const commit=run('git',['rev-parse','HEAD']),tree=run('git',['rev-parse','HEAD^{tree}']);
  writeFileSync(join(dist,'index.html'),index);
  for(const [asset,body] of Object.entries(assets)){const file=join(dist,asset.slice(1));mkdirSync(dirname(file),{recursive:true});writeFileSync(file,body);}
  const writer=()=>run('bash',[join(prod,'write-web-release.sh'),dist,commit,tree]);
  writer();const marker=readFileSync(join(dist,'release.json'));assert.equal(marker.toString(),JSON.stringify({commit,tree})+'\n');
  assert.throws(writer);assert.deepEqual(readFileSync(join(dist,'release.json')),marker);assert.deepEqual(readdirSync(dist).sort(),['assets','index.html','release.json']);
  if(scenario==='missing-local')rmSync(join(dist,'release.json'));
  if(scenario==='missing-bundle')rmSync(join(dist,'assets'),{recursive:true});
  if(scenario==='missing-entry')rmSync(join(dist,'assets/index-A.js'));
  if(scenario==='symlink-bundle'){const file=join(dist,'assets/index-A.js');rmSync(file);symlinkSync(join(dist,'index.html'),file);}
  if(scenario==='unsafe-bundle')writeFileSync(join(dist,'assets','not safe.js'),'invalid');
  const cert=join(root,'cert.pem'),key=join(root,'key.pem');run('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert]);
  const requests=[];server=createServer({cert:readFileSync(cert),key:readFileSync(key)},(q,s)=>{
   requests.push(q.url);
   if(q.method!=='GET'){s.writeHead(405).end();return;}
   if(q.url==='/api/v1/health'){
    if(scenario==='stall'){s.writeHead(200);s.write('{');return;}
    if(scenario==='redirect'){s.writeHead(302,{location:'/unexpected'}).end();return;}
    if(scenario==='oversize'){s.writeHead(200,{'content-length':65537});s.end('x'.repeat(65537));return;}
    s.end(JSON.stringify({status:'ok',database:'ok',documentStorage:'ok',release:{commit,tree}}));return;
   }
   if(q.url==='/'){s.end(scenario==='stale-index'?index+'old':index);return;}
   if(q.url==='/release.json'){s.end(scenario==='stale-marker'?'{}':marker);return;}
   if(Object.hasOwn(assets,q.url)){
    if(q.url==='/assets/lazy/chunk-C.js'){
     if(scenario==='stale-asset'){s.end('export const loaded=null;');return;}
     if(scenario==='missing-asset'){s.writeHead(404).end();return;}
     if(scenario==='redirect-asset'){s.writeHead(302,{location:'/unexpected'}).end();return;}
    }
    s.end(assets[q.url]);return;
   }
   s.writeHead(404).end();
  });
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
  const port=server.address().port,envFile=join(root,'fixture.env');
  const values={NODE_ENV:'production',RELEASE_COMMIT:commit,DEPLOYMENT_MODE:'upgrade',UPGRADE_SITE_OFFLINE_CONFIRMED:'YES',RECOVERY_POINT_VERIFIED:'YES',RECOVERY_POINT_REFERENCE:'fixture-only',API_HOST:'127.0.0.1',API_PORT:String(port),WEB_ORIGIN:'https://127.0.0.1:'+port,VITE_API_BASE_URL:'/api/v1',DATABASE_URL:'postgresql://fixture@127.0.0.1:1/never_connected',STORAGE_ROOT:root,STORAGE_DEPLOYMENT_ID:'synthetic-fixture'};
  writeFileSync(envFile,Object.entries(values).map(([k,v])=>k+'='+JSON.stringify(v)).join('\n')+'\n',{mode:0o600});
  writeFileSync(join(root,'.curlrc'),'insecure\nlocation\nmax-time = 1\n',{mode:0o600});
  const before=performance.now();let code=0,stdout='',stderr='';
  try{({stdout,stderr}=await exec('bash',[join(prod,'smoke.sh')],{cwd:repo,env:{...env,PRODUCTION_ENV_FILE:envFile,...(scenario==='untrusted'?{}:{CURL_CA_BUNDLE:cert})},timeout:23000,maxBuffer:65536}));}
  catch(e){assert.equal(e.killed,false);assert.equal(typeof e.code,'number');({code,stdout,stderr}=e);}
  const elapsed=performance.now()-before;assert.deepEqual(readdirSync(tmp),[]);return {code,stdout,stderr,requests,elapsed};
 }finally{if(server){server.closeAllConnections();await new Promise(ok=>server.close(ok));}rmSync(root,{recursive:true,force:true});}
}
test('actual writer and smoke bind served web index, marker and bundle to fixture Git identity',async()=>{const r=await exercise('healthy');assert.equal(r.code,0);assert.deepEqual(r.requests,[...baseRequests,...assetRequests]);assert.match(r.stdout,/API reported the expected compiled release identity/);});
for(const [scenario,requests] of [['missing-local',[]],['stale-index',['/api/v1/health','/']],['stale-marker',['/api/v1/health','/','/release.json']],['untrusted',[]],['redirect',['/api/v1/health']],['oversize',['/api/v1/health']],['missing-bundle',[]],['missing-entry',[]],['symlink-bundle',[]],['unsafe-bundle',[]],['stale-asset',[...baseRequests,...assetRequests]],['missing-asset',[...baseRequests,...assetRequests]],['redirect-asset',[...baseRequests,...assetRequests]]])test(scenario+' fails closed',async()=>{const r=await exercise(scenario);assert.notEqual(r.code,0);assert.deepEqual(r.requests,requests);assert.doesNotMatch(r.stdout,/smoke checks passed/);});
test('stalled HTTPS request terminates at intrinsic curl deadline',async()=>{const r=await exercise('stall');assert.equal(r.code,28);assert.match(r.stderr,/curl: \(28\)/);assert.ok(r.elapsed>=14000&&r.elapsed<22000);assert.deepEqual(r.requests,['/api/v1/health']);});
