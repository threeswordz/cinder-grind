// Actual producer -> R14 consumer on a new Coordinator-owned disposable fixture.
// No retained target, browser mocks, release admission or historical relabeling.
import {randomBytes} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {hash,inspectBrowserArtifacts} from './launch-r14-browser-artifact.mjs';

const root=resolve(fileURLToPath(new URL('../..',import.meta.url)));
const apiRoot=join(root,'apps/api'),webRoot=join(root,'apps/web');
const API='http://127.0.0.1:31365/api/v1',WEB='http://127.0.0.1:44365';
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{safeCode:code});};
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
export function admitTarget(args,env,platform,node){
 need(args.length===2&&args.every(sha),'LAUNCH_R15_EXACT_PINS_REQUIRED');
 need(platform==='linux'&&node==='24.21.0'&&env.GITHUB_ACTIONS==='true'&&env.RUNNER_ENVIRONMENT==='github-hosted'&&env.NODE_ENV==='test'&&env.LAUNCH_R15_NATIVE_CONFIRMED==='YES','LAUNCH_R15_HOSTED_DISPOSABLE_ONLY');
 const id=env.ERP_PG_EXPECTED_ID,db=env.ERP_PG_EXPECTED_DB;
 need(typeof id==='string'&&/^[a-f0-9]{32}$/.test(id)&&db==='launch_r15_'+id,'LAUNCH_R15_OWNED_DB_NAME');
 need(typeof env.DATABASE_URL==='string'&&new RegExp('^postgresql://erp_ci:[a-f0-9]{48}@127\\.0\\.0\\.1:55432/'+db+'\\?schema=public$').test(env.DATABASE_URL),'LAUNCH_R15_OWNED_DB_URL');
 need(!Object.keys(env).some(k=>/^XP_CHECK_|^XP_MIGRATION_DATABASE_URL$|^DIRECT_URL$|^NODE_OPTIONS$|^NODE_PATH$|^PRISMA_|^PG(?:HOST|PORT|DATABASE|USER|PASSWORD|SERVICE|OPTIONS)/.test(k)),'LAUNCH_R15_AMBIENT_OVERRIDE');
 return {candidateSha:args[0],treeSha:args[1],id,db};
}
export function assertDbIdentity(rows,target){
 const r=Array.isArray(rows)&&rows.length===1&&rows[0];
 need(r&&r.db===target.db&&r.role==='erp_ci'&&r.identity===target.id&&r.version==='170011'&&r.address==='127.0.0.1'&&r.port===55432,'LAUNCH_R15_PG_IDENTITY');
}
async function verifyDb(db,target){
 assertDbIdentity(await db.$queryRaw`SELECT current_database() AS db, current_user AS role, current_setting('erp_ci.identity',true) AS identity, current_setting('server_version_num') AS version, host(inet_server_addr()) AS address, inet_server_port() AS port`,target);
}
function verifySource(t){
 const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
 need(git('rev-parse','HEAD')===t.candidateSha&&git('rev-parse','HEAD^{tree}')===t.treeSha&&git('status','--porcelain')==='','LAUNCH_R15_SOURCE_DRIFT');
}
async function exclusive(dir,name,value){
 const path=join(dir,name);await writeFile(path,JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});return readFile(path);
}
async function native(args){
 const t=admitTarget(args,process.env,process.platform,process.versions.node);verifySource(t);
 const req=createRequire(join(apiRoot,'package.json')),webReq=createRequire(join(webRoot,'package.json'));
 const {PrismaClient}=req('@prisma/client');
 const {PasswordService}=req('./dist/auth/password.service.js');
 const {ROLES,provision,initialJourneys,httpClient}=await import('./prototype-actors.mjs');
 const {populatedIdentity,businessFingerprint,summary}=await import('./prototype-browser-operator.mjs');
 const {startBrowser,browserReadback}=await import('./prototype-browser.mjs');
 const bin=['google-chrome','chromium','chromium-browser'].map(name=>({name,result:spawnSync(name,['--version'],{encoding:'utf8',timeout:10000,stdio:['ignore','pipe','ignore']})})).find(x=>x.result.status===0);
 const version=bin?.result.stdout.match(/^(Google Chrome|Chromium) \d+\.\d+\.\d+\.\d+/)?.[0];
 need(version,'LAUNCH_R15_REAL_CHROMIUM_REQUIRED');
 process.umask(0o077);
 const temp=await mkdtemp(join(await realpath(tmpdir()),'erp-launch-r15-'));
 let db,app,vite,browser,result,phase='TARGET';
 try{
  const storage=join(temp,'documents'),uploads=join(temp,'uploads');await mkdir(storage,{mode:0o700});await mkdir(uploads,{mode:0o700});
  Object.assign(process.env,{STORAGE_ROOT:storage,DOCUMENT_UPLOAD_TEMP_ROOT:uploads,WEB_ORIGIN:WEB,VITE_API_BASE_URL:API,HR_PRIVATE_KEYS:JSON.stringify({proto1:randomBytes(32).toString('base64')}),HR_PRIVATE_ACTIVE_KEY_ID:'proto1'});
  db=new PrismaClient({log:[]});await verifyDb(db,t);
  need(await db.company.count()===0&&await db.user.count()===0&&await db.role.count()===0&&await db.employee.count()===0&&await db.document.count()===0&&await db.userSession.count()===0,'LAUNCH_R15_NONEMPTY_DB');
  phase='BOOTSTRAP';
  const password=randomBytes(32).toString('hex');
  const boot=spawnSync(process.execPath,[join(apiRoot,'dist/scripts/bootstrap-admin.js')],{cwd:apiRoot,env:{...process.env,BOOTSTRAP_COMPANY_CODE:'PROTO_A',BOOTSTRAP_COMPANY_NAME:'Synthetic Prototype A',BOOTSTRAP_ADMIN_EMAIL:'proto-admin@example.invalid',BOOTSTRAP_ADMIN_DISPLAY_NAME:'Synthetic Technical Administrator',BOOTSTRAP_ADMIN_PASSWORD:password},stdio:'ignore',timeout:60000});
  need(boot.status===0,'LAUNCH_R15_BOOTSTRAP_FAILED');await verifyDb(db,t);
  const prepared=await provision(db,new PasswordService()),fixture=await prepared.commit();
  const admin={userId:fixture.adminUserId,email:'proto-admin@example.invalid',password,expectedRoleCodes:['SYS_ADMIN']};
  phase='APP';
  req('reflect-metadata');const {NestFactory}=req('@nestjs/core'),{AppModule}=req('./dist/app.module.js');
  const {ProblemDetailsFilter}=req('./dist/common/problem-details.filter.js'),{securityHeadersMiddleware}=req('./dist/common/security-headers.js'),{corsOriginPolicy}=req('./dist/common/cors-origin.js');
  app=await NestFactory.create(AppModule,{logger:false,abortOnError:false});app.setGlobalPrefix('api/v1');app.enableCors({origin:corsOriginPolicy(WEB),credentials:true,methods:['GET','POST','PATCH','PUT','DELETE','OPTIONS']});app.use(securityHeadersMiddleware(false));app.useGlobalFilters(new ProblemDetailsFilter());await app.listen(31365,'127.0.0.1');
  const {createServer}=await import(pathToFileURL(webReq.resolve('vite')).href),{default:react}=await import(pathToFileURL(webReq.resolve('@vitejs/plugin-react')).href);
  vite=await createServer({root:webRoot,configFile:false,envFile:false,logLevel:'silent',plugins:[react()],server:{host:'127.0.0.1',port:44365,strictPort:true,hmr:false}});await vite.listen();
  phase='POPULATED_FIXTURE';
  // Fresh setup only, not new credit for historical initial HTTP journeys.
  const initial=await initialJourneys(db,fixture,prepared.actors,httpClient(API,WEB),admin);
  const adminPermissions=await populatedIdentity(db,prepared.actors,fixture);
  need(await db.userSession.count({where:{revokedAt:null}})===0,'LAUNCH_R15_PREEXISTING_SESSION');
  const actors={...Object.fromEntries(Object.entries(prepared.actors).map(([k,a])=>[k,{...a,permissions:ROLES[k].permissions}])),SYS_ADMIN:{...admin,permissions:adminPermissions}};
  const before=await businessFingerprint(db);await verifyDb(db,t);
  phase='BROWSER';browser=await startBrowser(bin.name,temp);
  const actual=await browserReadback({protocol:browser.protocol,api:API,web:WEB,actors,fixture,initial});
  await browser.stop();browser=undefined;
  need(await businessFingerprint(db)===before&&await db.userSession.count({where:{revokedAt:null}})===0,'LAUNCH_R15_STATE_OR_SESSION_DRIFT');
  await verifyDb(db,t);verifySource(t);
  phase='RECEIPT';
  // Legacy producer field name operatorMainSha means producer checkout here;
  // it is NOT a claim that the candidate is main or independently reviewed.
  const identity={sourceSha:t.candidateSha,operatorMainSha:t.candidateSha};
  const evidence=await exclusive(temp,'browser-evidence-private.json',{...actual,...identity,browserVersion:version,businessFingerprint:before});
  const ready=await exclusive(temp,'browser-ready.json',{...summary('SYNTHETIC_BROWSER_INITIAL_READBACK_VERIFIED'),...identity,functionalActors:8,technicalAdminProbed:true,browserChecks:actual.browserChecks,initialAuthenticatedBrowserVerified:true,businessStateUnchanged:true,browserSessionsRevoked:true,observedAt:new Date().toISOString(),next:'COMPLETE_MATERIAL_PLAN_SUBCONTRACT_DOCUMENT_JOURNEYS_AND_POPULATED_RECOVERY'});
  const pins={candidateSha:t.candidateSha,...identity,readySha256:hash(ready),evidenceSha256:hash(evidence)};
  const report=inspectBrowserArtifacts(ready,evidence,pins);
  need(report.status==='EXACT_SOURCE_ARTIFACTS_REVIEW_PENDING'&&report.coverage.length===9,'LAUNCH_R15_CONSUMER_REJECTED');
  result={candidateSha:t.candidateSha,treeSha:t.treeSha,producerCheckoutSha:t.candidateSha,readySha256:pins.readySha256,evidenceSha256:pins.evidenceSha256,coverage:report.coverage,browserChecks:actual.browserChecks,producerConsumerIntegration:true,independentArtifactProvenanceVerified:false,humanUatCompleted:false,prototypeFrozen:false,productionAuthorized:false,releaseAdmission:false};
 }catch(e){const code=/^(?:LAUNCH_R15_|BROWSER_|PROBE_)[A-Z0-9_]{1,120}$/.test(e?.safeCode??'')?e.safeCode:'LAUNCH_R15_NATIVE_FAILURE';throw Object.assign(Error(code),{safeCode:code,phase});}
 finally{
  let failed=false;for(const close of [()=>browser?.stop(),()=>vite?.close(),()=>app?.close(),()=>db?.$disconnect()])try{await close();}catch{failed=true;}
  if(!failed)await rm(temp,{recursive:true,force:true});
  need(!failed,'LAUNCH_R15_CLEANUP_FAILED');
 }
 // Coordinator transport owns the PG container cleanup; this marker does not
 // certify that outer cleanup or independent evidence admission occurred.
 return result;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{const result=await native(process.argv.slice(2));console.log(JSON.stringify({status:'LAUNCH_R15_DISPOSABLE_PRODUCER_CONSUMER_PASS',...result}));}
 catch(e){console.error(JSON.stringify({status:'LAUNCH_R15_HOLD',code:/^(?:LAUNCH_R15_|BROWSER_|PROBE_)[A-Z0-9_]{1,120}$/.test(e?.safeCode??'')?e.safeCode:'LAUNCH_R15_NATIVE_FAILURE',phase:e?.phase??'PREFLIGHT',releaseAdmission:false}));process.exitCode=1;}
}
