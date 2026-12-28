// Native-only health integration; PB9 provisions and owns the fresh PG17.11 DB.
// No production configuration/role admission, deployment, real data or grants.
import assert from 'node:assert/strict';
import {execFileSync,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {createServer} from 'node:https';
import {cpSync,copyFileSync,existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {probeLocalHealth} from '../monitoring/local-health-probe.mjs';
const exec=promisify(execFile),oid=v=>typeof v==='string'&&v.length===40&&/^[a-f0-9]{40}$/u.test(v);
const hold=code=>{throw Error('ERP_R15_HEALTH_'+code+'_HOLD');};
const need=(ok,code)=>{if(!ok)hold(code);};
export function admitHealthFixture(env){
 need(env.NODE_ENV==='test'&&env.ERP_HEALTH_NATIVE_CONFIRMED==='YES'&&env.GITHUB_ACTIONS==='true'&&env.RUNNER_ENVIRONMENT==='github-hosted'&&env.GITHUB_EVENT_NAME==='push'&&env.GITHUB_REF==='refs/heads/work-native-validation-r15-20261205'&&env.GITHUB_RUN_ATTEMPT==='1','RUNNER');
 need(!Object.keys(env).some(k=>/^(PG|POSTGRES_|DIRECT_URL$|XP_MIGRATION_DATABASE_URL$|DATABASE_(?!URL$)|BASH_ENV$|ENV$)/u.test(k)),'AMBIENT');
 const identity=env.ERP_PG_EXPECTED_ID,db=env.ERP_PG_EXPECTED_DB,commit=env.ERP_HEALTH_CANDIDATE_COMMIT,tree=env.ERP_HEALTH_CANDIDATE_TREE;
 need(typeof identity==='string'&&identity.length===32&&/^[a-f0-9]{32}$/u.test(identity)&&db==='erp_health_r15_'+identity&&oid(commit)&&oid(tree),'PIN');
 const url=env.DATABASE_URL;
 need(typeof url==='string'&&url.length<200&&/^postgresql:\/\/erp_ci:[a-f0-9]{48}@127\.0\.0\.1:55432\/erp_health_r15_[a-f0-9]{32}\?schema=public$/u.test(url)&&url.endsWith('/'+db+'?schema=public'),'URL');
 return {identity,db,commit,tree};
}
const git=(root,...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:30000,maxBuffer:1048576}).trim();
export function assertHealthCandidate(root,pin){
 need(realpathSync(root)===root&&git(root,'rev-parse','--show-toplevel')===root&&git(root,'rev-parse','HEAD')===pin.commit&&git(root,'rev-parse','HEAD^{tree}')===pin.tree&&!git(root,'status','--porcelain'),'CANDIDATE');
 for(const dir of ['','apps/api','apps/web'])for(const f of ['.env','.env.local','.env.test','.env.test.local','.env.production','.env.production.local','.env.development','.env.development.local']){
  try{lstatSync(join(root,dir,f));hold('ENV_FILE');}catch(e){if(e.code!=='ENOENT')throw e;}
 }
}
async function assertOwnedDatabase(client,pin){
 const rows=await client.$queryRaw`SELECT current_database() AS db, current_user AS role, current_setting('erp_ci.identity',true) AS identity, current_setting('server_version_num') AS version, host(inet_server_addr()) AS address, inet_server_port() AS port`;
 const row=rows[0];need(rows.length===1&&row.db===pin.db&&row.role==='erp_ci'&&row.identity===pin.identity&&row.version==='170011'&&row.address==='127.0.0.1'&&row.port===55432,'DATABASE_IDENTITY');
 need(await client.company.count()===0&&await client.user.count()===0,'DATABASE_CENSUS');
}
const markerFiles=['smoke.sh','write-web-release.sh','common.sh','load-env.mjs','validate-env.mjs'];
const index='<title>Construction ERP</title><div id="root"></div><script type="module" src="/assets/app.js"></script>';
const asset='export const fixture=true;';
async function native(){
 const pin=admitHealthFixture(process.env),root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
 assertHealthCandidate(root,pin);
 const api=join(root,'apps/api'),candidateRequire=createRequire(join(api,'package.json'));
 need(lstatSync(join(api,'dist')).isDirectory()&&realpathSync(join(api,'dist'))===join(api,'dist')&&lstatSync(join(api,'dist/health/release-build-identity.js')).isFile(),'BUILD');
 // No SQL outside the already admitted loopback URL; verify the independently
 // runner-pinned marker and empty migrated census before starting the app.
 const {PrismaClient}=candidateRequire('@prisma/client');
 const preflight=new PrismaClient();
 try{await assertOwnedDatabase(preflight,pin);}finally{await preflight.$disconnect();}
 const temp=mkdtempSync(join(realpathSync(tmpdir()),'erp-health-r15-'));
 const worktree=join(temp,'candidate'),wrong=join(temp,'wrong'),storage=join(temp,'docs'),saved=join(temp,'docs-offline'),scratch=join(temp,'scratch');
 let app,server,worktreeAdded=false,stage='worktree';
 const env={PATH:dirname(process.execPath)+':/usr/bin:/bin:/usr/local/bin',HOME:temp,TMPDIR:scratch,LC_ALL:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0',NO_PROXY:'*'};
 const run=(cwd,cmd,args)=>execFileSync(cmd,args,{cwd,env,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:30000,maxBuffer:65536}).trim();
 const identity=cwd=>({commit:git(cwd,'rev-parse','HEAD'),tree:git(cwd,'rev-parse','HEAD^{tree}')});
 function prepareWeb(cwd,source){
  const dist=join(cwd,'apps/web/dist');mkdirSync(dist,{recursive:true});writeFileSync(join(dist,'index.html'),index,{flag:'wx',mode:0o600});
  mkdirSync(join(dist,'assets'));writeFileSync(join(dist,'assets/app.js'),asset,{flag:'wx',mode:0o600});
  run(cwd,'bash',[join(cwd,'deploy/production/write-web-release.sh'),dist,source.commit,source.tree]);
  return readFileSync(join(dist,'release.json'));
 }
 try{
  mkdirSync(scratch,{mode:0o700});mkdirSync(storage,{mode:0o700});
  // Exact candidate Git tree in a private checkout. Preserve original build,
  // do not stamp shared dist or replace anything in the running candidate.
  git(root,'worktree','add','--detach','--quiet',worktree,pin.commit);worktreeAdded=true;
  assertHealthCandidate(worktree,pin);
  stage='worktree-dependencies';
  const fixtureApi=join(worktree,'apps/api'),dist=join(fixtureApi,'dist');
  cpSync(join(api,'dist'),dist,{recursive:true,errorOnExist:true,force:false});
  // Directory-only node_modules/ ignore rules do not ignore a directory symlink.
  // Keep the private checkout clean without changing ignore rules or the shared install.
  const modules=join(fixtureApi,'node_modules');
  mkdirSync(modules,{mode:0o700});
  for(const entry of readdirSync(join(api,'node_modules')))symlinkSync(join(api,'node_modules',entry),join(modules,entry));
  assertHealthCandidate(worktree,pin);
  stage='worktree-stamp';
  run(worktree,process.execPath,[join(fixtureApi,'scripts/stamp-release-build.mjs'),pin.commit,pin.tree]);
  const expected={commit:pin.commit,tree:pin.tree};
  stage='worktree-web-marker';
  const goodMarker=prepareWeb(worktree,expected);
  stage='worktree-wrong-pin';
  // A separate synthetic expected checkout, never a real prior release.
  // Its web marker is valid for that checkout; the real running stamped API
  // must be rejected for the mismatched commit/tree before any web request.
  mkdirSync(join(wrong,'deploy/production'),{recursive:true});
  for(const f of markerFiles)copyFileSync(join(worktree,'deploy/production',f),join(wrong,'deploy/production',f));
  run(wrong,'git',['init','-q','--object-format=sha1']);run(wrong,'git',['add','.']);
  run(wrong,'git',['-c','user.name=Fixture','-c','user.email=fixture@invalid','-c','commit.gpgsign=false','commit','-qm','mismatched expected release fixture']);
  const wrongSource=identity(wrong);need(wrongSource.commit!==pin.commit&&wrongSource.tree!==pin.tree,'WRONG_PIN');
  const wrongMarker=prepareWeb(wrong,wrongSource);
  stage='application';
  process.env.STORAGE_ROOT=storage;process.env.DOCUMENT_UPLOAD_TEMP_ROOT=join(temp,'uploads');
  // Runtime configuration deliberately disagrees with the immutable stamp.
  process.env.RELEASE_COMMIT=wrongSource.commit;
  const require=createRequire(join(fixtureApi,'package.json'));require('reflect-metadata');
  const {NestFactory}=require('@nestjs/core'),{AppModule}=require(join(dist,'app.module.js'));
  const {PrismaService}=require(join(dist,'prisma/prisma.service.js'));
  const {DocumentStorage}=require(join(dist,'documents/document-storage.js'));
  const {LocalDocumentStorage}=require(join(dist,'documents/local-document-storage.service.js'));
  const {ProblemDetailsFilter}=require(join(dist,'common/problem-details.filter.js'));
  const {securityHeadersMiddleware}=require(join(dist,'common/security-headers.js'));
  app=await NestFactory.create(AppModule,{logger:false,abortOnError:false});
  app.setGlobalPrefix('api/v1');app.use(securityHeadersMiddleware(false));app.useGlobalFilters(new ProblemDetailsFilter());
  await app.listen(0,'127.0.0.1');
  const db=app.get(PrismaService);await assertOwnedDatabase(db,pin);
  need(app.get(DocumentStorage) instanceof LocalDocumentStorage,'STORAGE_PROVIDER');
  const origin='http://127.0.0.1:'+app.getHttpServer().address().port;
  async function read(path,status){const res=await fetch(origin+'/api/v1/health'+path,{redirect:'error',signal:AbortSignal.timeout(10000)});assert.equal(res.status,status,'health status');return res.json();}
  async function healthy(){
   for(const path of ['','/ready']){const row=await read(path,200);assert.equal(row.status,'ok');assert.equal(row.database,'ok');assert.equal(row.documentStorage,'ok');assert.deepEqual(row.release,expected);}
   assert.equal(Object.hasOwn(await read('/live',200),'release'),false);
   const monitor=await probeLocalHealth({origin});assert.equal(monitor.status,'LOCAL_HEALTH_PASS');assert.equal(monitor.productionAuthorized,false);
   assert.deepEqual(readdirSync(storage),[],'storage readiness must remove probe bytes');
  }
  await healthy();
  stage='storage-denial';
  renameSync(storage,saved);writeFileSync(storage,'not a directory',{mode:0o600,flag:'wx'});
  const failed=await read('/ready',503);assert.equal(failed.code,'DOCUMENT_STORAGE_UNAVAILABLE');assert.equal(Object.hasOwn(failed,'release'),false);
  assert.equal((await read('/live',200)).status,'ok');
  const down=await probeLocalHealth({origin});assert.equal(down.status,'HOLD');assert.equal(down.liveness.ok,true);assert.equal(down.readiness.code,'HEALTH_HTTP_FAILURE');
  rmSync(storage);renameSync(saved,storage);await healthy();
  stage='smoke';
  const cert=join(temp,'cert.pem'),key=join(temp,'key.pem');
  run(temp,'openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert]);
  const requests=[];let webMarker=goodMarker;
  // Transport forwards the actual Nest health body/status without replacing
  // identity or health fields. Web bytes are small synthetic fixture artifacts.
  server=createServer({cert:readFileSync(cert),key:readFileSync(key)},async(q,s)=>{
   requests.push(q.url);
   try{
    if(q.method!=='GET'){s.writeHead(405).end();return;}
    if(q.url==='/api/v1/health'){const upstream=await fetch(origin+q.url,{redirect:'error',signal:AbortSignal.timeout(10000)});s.writeHead(upstream.status,{'content-type':'application/json'}).end(Buffer.from(await upstream.arrayBuffer()));return;}
    if(q.url==='/'){s.writeHead(200,{'content-type':'text/html'}).end(index);return;}
    if(q.url==='/assets/app.js'){s.writeHead(200,{'content-type':'text/javascript'}).end(asset);return;}
    if(q.url==='/release.json'){s.writeHead(200,{'content-type':'application/json'}).end(webMarker);return;}
    s.writeHead(404).end();
   }catch{s.writeHead(502).end();}
  });
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
  const port=server.address().port;
  async function smoke(cwd,source){
   const envFile=join(temp,'smoke.env');
   // Smoke's config only; it does not connect to DB or activate production.
   // Never copy the real disposable database credential to this file.
   const values={NODE_ENV:'production',RELEASE_COMMIT:source.commit,DEPLOYMENT_MODE:'upgrade',UPGRADE_SITE_OFFLINE_CONFIRMED:'YES',RECOVERY_POINT_VERIFIED:'YES',RECOVERY_POINT_REFERENCE:'synthetic-health-fixture-only',API_HOST:'127.0.0.1',API_PORT:String(port),WEB_ORIGIN:'https://127.0.0.1:'+port,VITE_API_BASE_URL:'/api/v1',DATABASE_URL:'postgresql://fixture@127.0.0.1:1/never_connected',STORAGE_ROOT:storage,STORAGE_DEPLOYMENT_ID:'synthetic-health-fixture'};
   writeFileSync(envFile,Object.entries(values).map(([k,v])=>k+'='+JSON.stringify(v)).join('\n')+'\n',{mode:0o600});
   requests.length=0;
   try{const result=await exec('bash',[join(cwd,'deploy/production/smoke.sh')],{cwd,env:{...env,PRODUCTION_ENV_FILE:envFile,CURL_CA_BUNDLE:cert},timeout:50000,maxBuffer:65536});return {code:0,stdout:result.stdout};}
   catch(e){need(Number.isInteger(e.code)&&!e.killed,'SMOKE_EXECUTION');return {code:e.code,stderr:e.stderr};}
  }
  const good=await smoke(worktree,expected);assert.equal(good.code,0);assert.match(good.stdout,/API reported the expected compiled release identity/);assert.deepEqual(requests,['/api/v1/health','/','/release.json','/assets/app.js']);
  webMarker=wrongMarker;
  const bad=await smoke(wrong,wrongSource);assert.notEqual(bad.code,0);assert.match(bad.stderr,/Running API release identity is missing or does not match/);assert.deepEqual(requests,['/api/v1/health']);
  await assertOwnedDatabase(db,pin);assert.deepEqual(readdirSync(storage),[]);assert.deepEqual(readdirSync(scratch),[]);
  stage='readback';assertHealthCandidate(root,pin);assertHealthCandidate(worktree,pin);
 }catch{hold(stage.toUpperCase().replaceAll('-','_'));}
 finally{
  // Cleanup the owned checkout and local sockets before emitting success.
  try{if(server){server.closeAllConnections();await new Promise((ok,fail)=>server.close(e=>e?fail(e):ok()));}}
  finally{try{if(app)await app.close();}finally{try{if(worktreeAdded)git(root,'worktree','remove','--force',worktree);}finally{rmSync(temp,{recursive:true,force:true});}}}
 }
 assertHealthCandidate(root,pin);
 console.log('ERP_R15_STAMPED_HEALTH_NATIVE_PASS; productionAuthorized=false; restrictedRoleVerified=false; hostExecutionVerified=false; actualPriorReleaseVerified=false; fullSuiteExecuted=false; releaseAdmission=false');
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 try{need(process.argv.length===2,'ARGUMENT');await native();}
 catch(e){console.error(/^ERP_R15_HEALTH_[A-Z_]+_HOLD$/u.test(e?.message)?e.message:'ERP_R15_HEALTH_NATIVE_HOLD');process.exitCode=1;}
}
