// Executes the existing deployment smoke command in a private, disposable Git
// checkout. No caller paths, URLs, commands, credentials or real deployments.
import {createHash} from 'node:crypto';
import {mkdtempSync,realpathSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawnSync,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:https';
import {verifyDisposableReleaseTransport} from './r11-release-transport.mjs';
const exec=promisify(execFile);
const sourceDir=fileURLToPath(new URL('../production/',import.meta.url));
const pins={'smoke.sh':'af295ae066ff74a75666868905ef5753cc1a46c6','write-web-release.sh':'098eb710b5454616b6384d7409eea01b3be8a81c','common.sh':'e0bebec78a39219319bd4315fe2e42fcebe8531d','load-env.mjs':'2ce0cbbb45a9b6914dc7eb762d46757ba3120fc1','validate-env.mjs':'c7ef8ef694f94b3f2e7bc93300fcc7ab4b3e88e1'};
const scenarios=new Set(['healthy','wrong-release','unsafe-config','untrusted-tls','health-http','health-json','wrong-web','redirect','pinned-healthy','pinned-stale-asset','pinned-stale-marker','pinned-timeout','pinned-health-failure']);
const flags={productionAuthorized:false,hostExecutionVerified:false,databaseVerified:false,rtoVerified:false};
const blob=b=>createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');
const need=(ok,code)=>{if(!ok)throw Error(code);};
const hold=(code,requests=[])=>({status:'HOLD',code,requests,...flags});
export async function rehearseDeploymentSmoke(scenario='healthy'){
 if(!scenarios.has(scenario))return hold('FIXTURE_SCENARIO_INVALID');
 let root,server,result,assetWorkspace;const requests=[];
 const pinned=scenario.startsWith('pinned-'),sha256=b=>createHash('sha256').update(b).digest('hex');
 try{
  root=mkdtempSync(join(realpathSync(tmpdir()),'erp-infra-r10-smoke-'));
  const repo=join(root,'repo'),prod=join(repo,'deploy','production'),scratch=join(root,'tmp');
  mkdirSync(prod,{recursive:true,mode:0o700});mkdirSync(scratch,{mode:0o700});mkdirSync(join(root,'documents'),{mode:0o700});
  const env={PATH:dirname(process.execPath)+':/usr/bin:/bin:/usr/local/bin',HOME:root,CURL_HOME:root,TMPDIR:scratch,LC_ALL:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',NO_PROXY:'*'};
  const run=(cmd,args,cwd=repo)=>{const r=spawnSync(cmd,args,{cwd,env,encoding:'utf8',timeout:8000,maxBuffer:65536});need(r.status===0,'FIXTURE_SETUP_HOLD');return r.stdout.trim();};
  for(const [name,pin] of Object.entries(pins)){
   const b=readFileSync(join(sourceDir,name));need(blob(b)===pin,'OPERATOR_SOURCE_PIN_HOLD');writeFileSync(join(prod,name),b,{mode:0o600,flag:'wx'});
  }
  run('git',['init','-q','--object-format=sha1']);run('git',['add','deploy']);
  run('git',['-c','user.name=Fixture','-c','user.email=fixture@invalid','-c','commit.gpgsign=false','commit','-qm','synthetic smoke scripts']);
  const release=run('git',['rev-parse','HEAD']);
  let manifestBytes,assets;
  const observedSource={commit:release,tree:run('git',['rev-parse','HEAD^{tree}'])};
  if(pinned){
   assets={'release.json':Buffer.from(JSON.stringify(observedSource)+'\n'),'index.html':Buffer.from('<title>Construction ERP</title><div id="root"></div><script type="module" src="/assets/app.js"></script>'),'assets/app.js':Buffer.from('console.log("fixture release A");'),'assets/app.css':Buffer.from('body { color: black; }')};
   assetWorkspace=mkdtempSync(join(realpathSync(tmpdir()),'erp-infra-r11-synthetic-'));
   const dist=join(assetWorkspace,'dist');mkdirSync(dist,{mode:0o700});mkdirSync(join(dist,'assets'),{mode:0o700});
   for(const [path,b] of Object.entries(assets))writeFileSync(join(dist,path),b,{mode:0o600,flag:'wx'});
   manifestBytes=Buffer.from(JSON.stringify({source:observedSource,files:Object.entries(assets).map(([path,b])=>({path,bytes:b.length,sha256:sha256(b)}))}));
  }
  const localDist=join(repo,'apps','web','dist');mkdirSync(localDist,{recursive:true,mode:0o700});
  const localIndex=pinned?assets['index.html']:Buffer.from('<title>Construction ERP</title><div id="root"></div><script type="module" src="/assets/app.js"></script>');
  // The hardened smoke reads a complete prepared bundle, so the fixture has one.
  const localAssets=pinned?Object.fromEntries(Object.entries(assets).filter(([path])=>path.startsWith('assets/'))):{'assets/app.js':Buffer.from('console.log("fixture release");')};
  mkdirSync(join(localDist,'assets'),{mode:0o700});
  for(const [path,b] of Object.entries(localAssets))writeFileSync(join(localDist,path),b,{mode:0o600,flag:'wx'});
  writeFileSync(join(localDist,'index.html'),localIndex,{mode:0o600,flag:'wx'});
  run('bash',[join(prod,'write-web-release.sh'),localDist,observedSource.commit,observedSource.tree]);
  const localMarker=readFileSync(join(localDist,'release.json'));
  const cert=join(root,'fixture-cert.pem'),key=join(root,'fixture-key.pem');
  // Ephemeral self-signed TLS material is fixture-only, not a real secret or
  // production key. No external trust-store changes; deleted in finally.
  run('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert]);
  server=createServer({key:readFileSync(key),cert:readFileSync(cert)},(q,s)=>{
   requests.push(q.url);
   if(q.url==='/api/v1/health'){
    if(scenario==='health-http'||scenario==='pinned-health-failure'){s.writeHead(503).end();return;}
    if(scenario==='redirect'){s.writeHead(302,{location:'/unexpected'}).end();return;}
    s.setHeader('content-type','application/json');s.end(scenario==='health-json'?'not-json':JSON.stringify({status:'ok',database:'ok',documentStorage:'ok',release:observedSource}));return;
   }
   if(pinned){
    const path=q.url==='/'?'index.html':q.url.slice(1);
    if(Object.hasOwn(assets,path)){
     let b=assets[path];
     // Asset faults start after smoke has read the asset once, so the pinned
     // transport check must detect the later drift on its own.
     const afterSmoke=requests.filter(url=>url===q.url).length>1;
     if(scenario==='pinned-timeout'&&afterSmoke&&path==='assets/app.js'){s.writeHead(200,{'content-type':'text/javascript'});s.write(b.subarray(0,1));return;}
     if(scenario==='pinned-stale-asset'&&afterSmoke&&path==='assets/app.js')b=Buffer.from(b.toString().replace('release A','release B'));
     if(scenario==='pinned-stale-marker'&&path==='release.json')b=Buffer.from(b.toString().replace(release,'0'.repeat(40)));
     s.writeHead(200,{'content-type':path.endsWith('.json')?'application/json':path.endsWith('.html')?'text/html':path.endsWith('.css')?'text/css':'text/javascript','content-length':b.length});s.end(b);return;
    }
   }
   if(q.url==='/release.json'){s.end(localMarker);return;}
   if(q.url==='/assets/app.js'){s.end(localAssets['assets/app.js']);return;}
   if(q.url==='/'){s.end(scenario==='wrong-web'?'not the ERP':localIndex);return;}
   s.writeHead(404).end();
  });
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
  const port=server.address().port,origin='https://127.0.0.1:'+port;
  const values={NODE_ENV:'production',RELEASE_COMMIT:scenario==='wrong-release'?'0'.repeat(40):release,DEPLOYMENT_MODE:'upgrade',UPGRADE_SITE_OFFLINE_CONFIRMED:scenario==='unsafe-config'?'NO':'YES',RECOVERY_POINT_VERIFIED:'YES',RECOVERY_POINT_REFERENCE:'synthetic-only',API_HOST:'127.0.0.1',API_PORT:String(port),WEB_ORIGIN:origin,VITE_API_BASE_URL:'/api/v1',DATABASE_URL:'postgresql://fixture@127.0.0.1:1/never_connected',STORAGE_ROOT:join(root,'documents'),STORAGE_DEPLOYMENT_ID:'synthetic-fixture'};
  const envFile=join(root,'fixture.env');writeFileSync(envFile,Object.entries(values).map(([k,v])=>k+'='+JSON.stringify(v)).join('\n')+'\n',{mode:0o600,flag:'wx'});
  // The production smoke script now owns its curl deadlines and ignores .curlrc.
  const childEnv={...env,PRODUCTION_ENV_FILE:envFile,...(scenario==='untrusted-tls'?{}:{CURL_CA_BUNDLE:cert})};
  try{
   const r=await exec('bash',[join(prod,'smoke.sh')],{cwd:repo,env:childEnv,timeout:50000,maxBuffer:65536});
   need(r.stdout.includes('Production transport/process smoke checks passed.')&&requests.join(',')===['/api/v1/health','/','/release.json',...Object.keys(localAssets).sort().map(path=>'/'+path)].join(','),'SMOKE_READBACK_HOLD');
   if(pinned){
    const ca=readFileSync(cert),transport=await verifyDisposableReleaseTransport({workspace:assetWorkspace,origin,manifestBytes,manifestSha256:sha256(manifestBytes),observedSource,ca,caSha256:sha256(ca),timeoutMs:scenario==='pinned-timeout'?500:3000});
    result=transport.status==='DISPOSABLE_RELEASE_TRANSPORT_PASS'?{status:'DISPOSABLE_HTTPS_PINNED_SMOKE_PASS',requests:[...requests],operatorBlobs:{...pins},legacySmokePassed:true,transport,...flags}:{...hold('PINNED_TRANSPORT_HOLD',[...requests]),legacySmokePassed:true,transport};
   }else result={status:'DISPOSABLE_HTTPS_SMOKE_PASS',requests:[...requests],operatorBlobs:{...pins},...flags};
  }catch(e){result=hold(Number.isInteger(e.code)?'OPERATOR_SMOKE_HOLD':'SMOKE_EXECUTION_HOLD',[...requests]);}
 }catch(e){result=hold(e.message==='OPERATOR_SOURCE_PIN_HOLD'?'OPERATOR_SOURCE_PIN_HOLD':'FIXTURE_SETUP_HOLD',[...requests]);}
 finally{
  if(server)try{server.closeAllConnections();await new Promise((ok,fail)=>server.close(e=>e?fail(e):ok()));}catch{result=hold('FIXTURE_CLEANUP_HOLD',[...requests]);}
  if(assetWorkspace)try{rmSync(assetWorkspace,{recursive:true,force:true});}catch{result=hold('FIXTURE_CLEANUP_HOLD',[...requests]);}
  if(root)try{rmSync(root,{recursive:true,force:true});}catch{result=hold('FIXTURE_CLEANUP_HOLD',[...requests]);}
 }
 return result;
}
