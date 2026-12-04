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
const exec=promisify(execFile);
const sourceDir=fileURLToPath(new URL('../production/',import.meta.url));
const pins={'smoke.sh':'47421a2d2f790f5ece454064c46d18f2e9d1034c','common.sh':'e0bebec78a39219319bd4315fe2e42fcebe8531d','load-env.mjs':'2ce0cbbb45a9b6914dc7eb762d46757ba3120fc1','validate-env.mjs':'c7ef8ef694f94b3f2e7bc93300fcc7ab4b3e88e1'};
const scenarios=new Set(['healthy','wrong-release','unsafe-config','untrusted-tls','health-http','health-json','wrong-web','redirect']);
const flags={productionAuthorized:false,hostExecutionVerified:false,databaseVerified:false,rtoVerified:false};
const blob=b=>createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');
const need=(ok,code)=>{if(!ok)throw Error(code);};
const hold=(code,requests=[])=>({status:'HOLD',code,requests,...flags});
export async function rehearseDeploymentSmoke(scenario='healthy'){
 if(!scenarios.has(scenario))return hold('FIXTURE_SCENARIO_INVALID');
 let root,server,result;const requests=[];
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
  const cert=join(root,'fixture-cert.pem'),key=join(root,'fixture-key.pem');
  // Ephemeral self-signed TLS material is fixture-only, not a real secret or
  // production key. No external trust-store changes; deleted in finally.
  run('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert]);
  server=createServer({key:readFileSync(key),cert:readFileSync(cert)},(q,s)=>{
   requests.push(q.url);
   if(q.url==='/api/v1/health'){
    if(scenario==='health-http'){s.writeHead(503).end();return;}
    if(scenario==='redirect'){s.writeHead(302,{location:'/unexpected'}).end();return;}
    s.setHeader('content-type','application/json');s.end(scenario==='health-json'?'not-json':JSON.stringify({status:'ok',database:'ok'}));return;
   }
   if(q.url==='/'){s.end(scenario==='wrong-web'?'not the ERP':'<title>Construction ERP</title><div id="root"></div>');return;}
   s.writeHead(404).end();
  });
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
  const port=server.address().port,origin='https://127.0.0.1:'+port;
  const values={NODE_ENV:'production',RELEASE_COMMIT:scenario==='wrong-release'?'0'.repeat(40):release,DEPLOYMENT_MODE:'upgrade',UPGRADE_SITE_OFFLINE_CONFIRMED:scenario==='unsafe-config'?'NO':'YES',RECOVERY_POINT_VERIFIED:'YES',RECOVERY_POINT_REFERENCE:'synthetic-only',API_HOST:'127.0.0.1',API_PORT:String(port),WEB_ORIGIN:origin,VITE_API_BASE_URL:'/api/v1',DATABASE_URL:'postgresql://fixture@127.0.0.1:1/never_connected',STORAGE_ROOT:join(root,'documents'),STORAGE_DEPLOYMENT_ID:'synthetic-fixture'};
  const envFile=join(root,'fixture.env');writeFileSync(envFile,Object.entries(values).map(([k,v])=>k+'='+JSON.stringify(v)).join('\n')+'\n',{mode:0o600,flag:'wx'});
  // Bound curl even if an endpoint stalls. No redirects or insecure flags.
  writeFileSync(join(root,'.curlrc'),'max-time = 3\n',{mode:0o600,flag:'wx'});
  const childEnv={...env,PRODUCTION_ENV_FILE:envFile,...(scenario==='untrusted-tls'?{}:{CURL_CA_BUNDLE:cert})};
  try{
   const r=await exec('bash',[join(prod,'smoke.sh')],{cwd:repo,env:childEnv,timeout:10000,maxBuffer:65536});
   need(r.stdout.includes('Production transport/process smoke checks passed.')&&requests.join(',')==='/api/v1/health,/','SMOKE_READBACK_HOLD');
   result={status:'DISPOSABLE_HTTPS_SMOKE_PASS',requests:[...requests],operatorBlobs:{...pins},...flags};
  }catch(e){result=hold(Number.isInteger(e.code)?'OPERATOR_SMOKE_HOLD':'SMOKE_EXECUTION_HOLD',[...requests]);}
 }catch(e){result=hold(e.message==='OPERATOR_SOURCE_PIN_HOLD'?'OPERATOR_SOURCE_PIN_HOLD':'FIXTURE_SETUP_HOLD',[...requests]);}
 finally{
  if(server)try{server.closeAllConnections();await new Promise((ok,fail)=>server.close(e=>e?fail(e):ok()));}catch{result=hold('FIXTURE_CLEANUP_HOLD',[...requests]);}
  if(root)try{rmSync(root,{recursive:true,force:true});}catch{result=hold('FIXTURE_CLEANUP_HOLD',[...requests]);}
 }
 return result;
}
