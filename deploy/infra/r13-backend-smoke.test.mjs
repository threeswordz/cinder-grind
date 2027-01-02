import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,copyFileSync,readFileSync,writeFileSync,rmSync,readdirSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:https';
import {createRequire} from 'node:module';
const source=fileURLToPath(new URL('../production/',import.meta.url)),stamp=fileURLToPath(new URL('../../apps/api/scripts/stamp-release-build.mjs',import.meta.url)),exec=promisify(execFile),require=createRequire(import.meta.url);
const index='<title>Construction ERP</title><div id="root"></div><script type="module" src="/assets/app.js"></script>';
const asset='export const fixture=true;';
async function exercise(scenario){
 const root=mkdtempSync(join(realpathSync(tmpdir()),'erp-r13-backend-'));let server;
 try{
  const repo=join(root,'repo'),prod=join(repo,'deploy/production'),dist=join(repo,'apps/web/dist'),api=join(repo,'apps/api'),tmp=join(root,'tmp');
  mkdirSync(prod,{recursive:true});mkdirSync(dist,{recursive:true});mkdirSync(join(api,'scripts'),{recursive:true});mkdirSync(join(api,'dist/health'),{recursive:true});mkdirSync(tmp);
  const env={PATH:dirname(process.execPath)+':/usr/bin:/bin:/usr/local/bin',HOME:root,CURL_HOME:root,TMPDIR:tmp,LC_ALL:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',NO_PROXY:'*'};
  const run=(cmd,args)=>execFileSync(cmd,args,{cwd:repo,env,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:8000}).trim();
  for(const f of ['smoke.sh','write-web-release.sh','common.sh','load-env.mjs','validate-env.mjs'])copyFileSync(join(source,f),join(prod,f));
  copyFileSync(stamp,join(api,'scripts/stamp-release-build.mjs'));writeFileSync(join(repo,'.gitignore'),'dist/\n');
  run('git',['init','-q','--object-format=sha1']);run('git',['add','.']);run('git',['-c','user.name=Fixture','-c','user.email=fixture@invalid','-c','commit.gpgsign=false','commit','-qm','disposable']);
  const commit=run('git',['rev-parse','HEAD']),tree=run('git',['rev-parse','HEAD^{tree}']);
  // Fixture compiled CommonJS placeholder; use the actual Coordinator stamper.
  // HTTP server simulates health response shape, not Nest or real database/storage.
  const identityPath=join(api,'dist/health/release-build-identity.js');writeFileSync(identityPath,'exports.RELEASE_BUILD_IDENTITY = null;\n');
  run('node',[join(api,'scripts/stamp-release-build.mjs'),commit,tree]);
  const stamped=require(identityPath).RELEASE_BUILD_IDENTITY;assert.deepEqual(stamped,{commit,tree});
  writeFileSync(join(dist,'index.html'),index);mkdirSync(join(dist,'assets'));writeFileSync(join(dist,'assets/app.js'),asset);run('bash',[join(prod,'write-web-release.sh'),dist,commit,tree]);const marker=readFileSync(join(dist,'release.json'));
  const cert=join(root,'cert.pem'),key=join(root,'key.pem');run('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert]);
  const requests=[];server=createServer({cert:readFileSync(cert),key:readFileSync(key)},(q,s)=>{
   requests.push(q.url);
   if(q.url==='/api/v1/health'){
    const release=scenario==='missing-backend'?undefined:scenario==='stale-commit'?{...stamped,commit:'0'.repeat(40)}:scenario==='stale-tree'?{...stamped,tree:'0'.repeat(40)}:scenario==='malformed-backend'?[stamped]:scenario==='extra-backend'?{...stamped,unexpected:true}:stamped;
    s.end(JSON.stringify({status:'ok',database:'ok',documentStorage:scenario==='storage-down'?'unavailable':'ok',release}));return;
   }
   if(q.url==='/'){s.end(index);return;}
   if(q.url==='/assets/app.js'){s.end(asset);return;}
   if(q.url==='/release.json'){s.end(scenario==='stale-web'?'{}':marker);return;}
   s.writeHead(404).end();
  });
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
  const port=server.address().port,envFile=join(root,'fixture.env');
  const values={NODE_ENV:'production',RELEASE_COMMIT:commit,DEPLOYMENT_MODE:'upgrade',UPGRADE_SITE_OFFLINE_CONFIRMED:'YES',RECOVERY_POINT_VERIFIED:'YES',RECOVERY_POINT_REFERENCE:'fixture-only',API_HOST:'127.0.0.1',API_PORT:String(port),WEB_ORIGIN:'https://127.0.0.1:'+port,VITE_API_BASE_URL:'/api/v1',DATABASE_URL:'postgresql://fixture@127.0.0.1:1/never_connected',STORAGE_ROOT:root,STORAGE_DEPLOYMENT_ID:'synthetic-fixture'};
  writeFileSync(envFile,Object.entries(values).map(([k,v])=>k+'='+JSON.stringify(v)).join('\n')+'\n',{mode:0o600});
  let code=0,stdout='',stderr='';
  try{({stdout,stderr}=await exec('bash',[join(prod,'smoke.sh')],{cwd:repo,env:{...env,PRODUCTION_ENV_FILE:envFile,CURL_CA_BUNDLE:cert},timeout:23000,maxBuffer:65536}));}
  catch(e){assert.equal(e.killed,false);assert.equal(typeof e.code,'number');({code,stdout,stderr}=e);}
  assert.deepEqual(readdirSync(tmp),[]);return {code,stdout,stderr,requests};
 }finally{if(server){server.closeAllConnections();await new Promise(ok=>server.close(ok));}rmSync(root,{recursive:true,force:true});}
}
test('actual stamped fixture module and separate web marker both match HTTPS smoke',async()=>{const r=await exercise('healthy');assert.equal(r.code,0,r.stderr);assert.deepEqual(r.requests,['/api/v1/health','/','/release.json','/assets/app.js']);assert.match(r.stdout,/API reported the expected compiled release identity/);});
for(const scenario of ['missing-backend','stale-commit','stale-tree','malformed-backend','extra-backend','storage-down'])test(scenario+' holds before any web request despite matching web marker',async()=>{const r=await exercise(scenario);assert.notEqual(r.code,0);assert.deepEqual(r.requests,['/api/v1/health']);assert.doesNotMatch(r.stdout,/smoke checks passed/);assert.match(r.stderr,scenario==='storage-down'?/documentStorage=ok/:/Running API release identity/);});
test('matching API alone cannot admit stale web marker',async()=>{const r=await exercise('stale-web');assert.notEqual(r.code,0);assert.deepEqual(r.requests,['/api/v1/health','/','/release.json']);assert.doesNotMatch(r.stdout,/smoke checks passed/);});
