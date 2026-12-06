import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,copyFileSync,writeFileSync,readFileSync,renameSync,symlinkSync,existsSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync,execFileSync} from 'node:child_process';
const source=fileURLToPath(new URL('../production/',import.meta.url)),stamp=fileURLToPath(new URL('../../apps/api/scripts/stamp-release-build.mjs',import.meta.url));
const runtime='postgresql://fixture@127.0.0.1:1/runtime',migration='postgresql://fixture@127.0.0.1:1/migration';
function exercise(scenario){
 const home=mkdtempSync(join(realpathSync(tmpdir()),'erp-r13-prepare-'));
 try{
  const releases=join(home,'releases'),stage=join(releases,'stage'),prod=join(stage,'deploy/production'),api=join(stage,'apps/api'),bin=join(home,'bin'),storage=join(home,'storage'),scratch=join(home,'tmp'),log=join(home,'calls.jsonl');
  for(const d of [prod,join(api,'scripts'),bin,storage,scratch])mkdirSync(d,{recursive:true});
  for(const f of ['prepare-release.sh','clean-inactive-api-build.mjs','write-web-release.sh','common.sh','load-env.mjs','validate-env.mjs'])copyFileSync(join(source,f),join(prod,f));
  copyFileSync(stamp,join(api,'scripts/stamp-release-build.mjs'));
  writeFileSync(join(stage,'.gitignore'),'dist/\n*.tsbuildinfo\n');writeFileSync(join(stage,'package.json'),JSON.stringify({engines:{node:process.versions.node},packageManager:'pnpm@0.0.0-fixture'}));
  // Explicit command seams: no actual package installation/build/DB access.
  const record=`import {appendFileSync} from 'node:fs';\nconst record=x=>appendFileSync(${JSON.stringify(log)},JSON.stringify(x)+'\\n');\n`;
  writeFileSync(join(api,'scripts/verify-production-target.mjs'),record+`if(process.env.DATABASE_URL!==${JSON.stringify(migration)}||process.env.XP_MIGRATION_DATABASE_URL)process.exit(91);record('target');\n`);
  writeFileSync(join(api,'scripts/verify-xp-database-pair.mjs'),record+`import {readFileSync} from 'node:fs';\nif(process.env.DATABASE_URL!==${JSON.stringify(runtime)}||process.env.XP_MIGRATION_DATABASE_URL!==${JSON.stringify(migration)})process.exit(92);\nconst {commit,tree}=JSON.parse(readFileSync('apps/web/dist/release.json','utf8'));\nconst identity=await import('../dist/health/release-build-identity.js');\nif(identity.default.RELEASE_BUILD_IDENTITY.commit!==commit||identity.default.RELEASE_BUILD_IDENTITY.tree!==tree||commit!==process.env.RELEASE_COMMIT)process.exit(93);record(process.argv[2]);\n`);
  writeFileSync(join(bin,'pnpm'),`#!/usr/bin/env node\nconst fs=require('node:fs');const a=process.argv.slice(2).join(' ');\nif(a==='--version'){console.log('0.0.0-fixture');process.exit(0);}\nconst commands=['install --frozen-lockfile','prisma:generate','prisma:validate','audit --prod --audit-level=high','typecheck','build','prisma:migrate:deploy','--filter @construction-erp/api exec prisma migrate status'];\nif(!commands.includes(a)||process.env.XP_MIGRATION_DATABASE_URL)process.exit(94);\nconst db=a.includes('migrate')?${JSON.stringify(migration)}:${JSON.stringify(runtime)};if(process.env.DATABASE_URL!==db)process.exit(95);\nfs.appendFileSync(${JSON.stringify(log)},JSON.stringify(a)+'\\n');\nif(a==='typecheck')fs.writeFileSync('apps/api/tsconfig.tsbuildinfo','typecheck cache');\nif(a==='build'){if(['apps/api/dist','apps/api/tsconfig.build.tsbuildinfo','apps/api/tsconfig.tsbuildinfo'].some(fs.existsSync))process.exit(96);if(${JSON.stringify(scenario)}==='build-fail')process.exit(42);fs.mkdirSync('apps/api/dist/health',{recursive:true});fs.writeFileSync('apps/api/dist/health/release-build-identity.js','exports.RELEASE_BUILD_IDENTITY = null;\\n');fs.mkdirSync('apps/web/dist',{recursive:true});fs.writeFileSync('apps/web/dist/index.html','fixture web');}\n`,{mode:0o700});
  const env={PATH:bin+':'+dirname(process.execPath)+':/usr/bin:/bin',HOME:home,TMPDIR:scratch,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',LC_ALL:'C'};
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,env,encoding:'utf8'}).trim();git(stage,'init','-q','--object-format=sha1');git(stage,'add','.');git(stage,'-c','user.name=Fixture','-c','user.email=fixture@invalid','-c','commit.gpgsign=false','commit','-qm','fixture');const commit=git(stage,'rev-parse','HEAD'),tree=git(stage,'rev-parse','HEAD^{tree}'),root=join(releases,commit);renameSync(stage,root);
  const prior=join(releases,'a'.repeat(40));mkdirSync(prior);symlinkSync(scenario==='active'?root:prior,join(home,'current'));
  const dist=join(root,'apps/api/dist');mkdirSync(dist);writeFileSync(join(dist,'old.js'),'old');writeFileSync(join(root,'apps/api/tsconfig.build.tsbuildinfo'),'old cache');
  writeFileSync(join(storage,'.construction-erp-storage-ready'),'construction-erp-production-storage-v1:fixture-storage\n');
  const envFile=join(home,'fixture.env'),values={NODE_ENV:'production',RELEASE_COMMIT:commit,DEPLOYMENT_MODE:'upgrade',UPGRADE_SITE_OFFLINE_CONFIRMED:'YES',RECOVERY_POINT_VERIFIED:'YES',RECOVERY_POINT_REFERENCE:'fixture-only',API_HOST:'127.0.0.1',API_PORT:'3000',WEB_ORIGIN:'https://127.0.0.1:8443',VITE_API_BASE_URL:'/api/v1',DATABASE_URL:runtime,STORAGE_ROOT:storage,STORAGE_DEPLOYMENT_ID:'fixture-storage'};
  writeFileSync(envFile,Object.entries(values).map(([k,v])=>k+'='+JSON.stringify(v)).join('\n')+'\n',{mode:0o600});
  const op=spawnSync('bash',[join(root,'deploy/production/prepare-release.sh')],{cwd:root,env:{...env,PRODUCTION_ENV_FILE:envFile,XP_MIGRATION_DATABASE_URL:migration},encoding:'utf8',timeout:12000,maxBuffer:65536});
  const calls=existsSync(log)?readFileSync(log,'utf8').trim().split('\n').map(JSON.parse):[];
  return {code:op.status,stderr:op.stderr,calls,old:existsSync(join(dist,'old.js')),marker:existsSync(join(root,'apps/web/dist/release.json')),commit,tree};
 }finally{rmSync(home,{recursive:true,force:true});}
}
const beforeBuild=['install --frozen-lockfile','prisma:generate','prisma:validate','target','audit --prod --audit-level=high','typecheck','build'];
test('actual preparation clears inactive build, stamps fresh fixture artifacts before simulated migration',()=>{const r=exercise('healthy');assert.equal(r.code,0,r.stderr);assert.deepEqual(r.calls,[...beforeBuild,'before-migrate','prisma:migrate:deploy','--filter @construction-erp/api exec prisma migrate status','after-migrate']);assert.equal(r.old,false);assert.equal(r.marker,true);});
test('failed build prevents stamps and all simulated migration commands',()=>{const r=exercise('build-fail');assert.equal(r.code,42,r.stderr);assert.deepEqual(r.calls,beforeBuild);assert.equal(r.marker,false);});
test('active checkout stops before any simulated package or migration command',()=>{const r=exercise('active');assert.notEqual(r.code,0);assert.deepEqual(r.calls,[]);assert.equal(r.old,true);assert.equal(r.marker,false);});
