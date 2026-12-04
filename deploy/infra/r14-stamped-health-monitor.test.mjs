// Run after the API build. Exercise the actual compiled HealthService and the
// actual build stamper, with explicit disposable database/storage seams only.
// No real Nest application, PostgreSQL connection, host or release admission.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,copyFileSync,writeFileSync,rmSync,symlinkSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {probeLocalHealth} from '../monitoring/local-health-probe.mjs';
const api=fileURLToPath(new URL('../../apps/api/',import.meta.url));
const require=createRequire(import.meta.url),apiRequire=createRequire(join(api,'package.json'));
async function exercise(stamped,work){
 const root=mkdtempSync(join(realpathSync(tmpdir()),'erp-r14-health-'));let server;
 try{
  const repo=join(root,'repo'),fixtureApi=join(repo,'apps/api'),dist=join(fixtureApi,'dist');
  for(const dir of ['health','documents','prisma'])mkdirSync(join(dist,dir),{recursive:true});
  mkdirSync(join(fixtureApi,'scripts'),{recursive:true});mkdirSync(join(fixtureApi,'node_modules/@nestjs'),{recursive:true});
  for(const f of ['health.service.js','release-build-identity.js'])copyFileSync(join(api,'dist/health',f),join(dist,'health',f));
  // Only the DI constructor tokens are replaced; methods under test are the
  // actual compiled health implementation and receive explicit collaborators.
  writeFileSync(join(dist,'documents/document-storage.js'),'exports.DocumentStorage=class DocumentStorage {};\n');
  writeFileSync(join(dist,'prisma/prisma.service.js'),'exports.PrismaService=class PrismaService {};\n');
  symlinkSync(dirname(apiRequire.resolve('@nestjs/common/package.json')),join(fixtureApi,'node_modules/@nestjs/common'),'dir');
  copyFileSync(join(api,'scripts/stamp-release-build.mjs'),join(fixtureApi,'scripts/stamp-release-build.mjs'));
  writeFileSync(join(repo,'.gitignore'),'dist/\nnode_modules/\n');
  const env={PATH:dirname(process.execPath)+':/usr/bin:/bin:/usr/local/bin',HOME:root,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',LC_ALL:'C'};
  const run=(cmd,args)=>execFileSync(cmd,args,{cwd:repo,env,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:5000}).trim();
  run('git',['init','-q','--object-format=sha1']);run('git',['add','.']);run('git',['-c','user.name=Fixture','-c','user.email=fixture@invalid','-c','commit.gpgsign=false','commit','-qm','fixture']);
  const commit=run('git',['rev-parse','HEAD']),tree=run('git',['rev-parse','HEAD^{tree}']);
  if(stamped)run(process.execPath,[join(fixtureApi,'scripts/stamp-release-build.mjs'),commit,tree]);
  const {HealthService}=require(join(dist,'health/health.service.js'));
  const state={database:true,storage:true,databaseCalls:0,storageCalls:0};
  const service=new HealthService({$queryRaw:async()=>{state.databaseCalls++;if(!state.database)throw Error('PRIVATE_DATABASE');return [{one:1}];}},{assertReady:async()=>{state.storageCalls++;if(!state.storage)throw Error('PRIVATE_STORAGE');}});
  const requests=[];server=createServer(async(q,res)=>{
   requests.push(q.url);
   res.setHeader('content-type','application/json');
   try{if(q.url==='/api/v1/health/live')res.end(JSON.stringify(service.live()));else if(q.url==='/api/v1/health/ready')res.end(JSON.stringify(await service.ready()));else res.writeHead(404).end();}
   catch{res.writeHead(503).end('{}');}
  });
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
  await work({service,state,requests,origin:'http://127.0.0.1:'+server.address().port,source:{commit,tree}});
 }finally{if(server){server.closeAllConnections();await new Promise(ok=>server.close(ok));}rmSync(root,{recursive:true,force:true});}
}
for(const stamped of [false,true])test('R14 actual compiled '+(stamped?'stamped':'unstamped')+' HealthService interoperates with loopback monitor',()=>exercise(stamped,async({service,state,requests,origin,source})=>{
 const ready=await service.ready();assert.deepEqual(ready.release,stamped?source:undefined);assert.equal(Object.hasOwn(service.live(),'release'),false);
 const result=await probeLocalHealth({origin});assert.equal(result.status,'LOCAL_HEALTH_PASS');assert.equal(result.productionAuthorized,false);assert.equal(state.databaseCalls,2);assert.equal(state.storageCalls,2);assert.deepEqual(requests.sort(),['/api/v1/health/live','/api/v1/health/ready']);
}));
test('R14 stamped identity cannot mask actual HealthService database or storage failure',()=>exercise(true,async({state,origin})=>{
 state.database=false;let result=await probeLocalHealth({origin});assert.equal(result.status,'HOLD');assert.equal(result.liveness.ok,true);assert.equal(result.readiness.code,'HEALTH_HTTP_FAILURE');assert.equal(state.storageCalls,0);
 state.database=true;state.storage=false;result=await probeLocalHealth({origin});assert.equal(result.status,'HOLD');assert.equal(result.liveness.ok,true);assert.equal(result.readiness.code,'HEALTH_HTTP_FAILURE');assert.equal(state.storageCalls,1);assert.equal(result.productionAuthorized,false);assert.doesNotMatch(JSON.stringify(result),/PRIVATE_/);
}));
