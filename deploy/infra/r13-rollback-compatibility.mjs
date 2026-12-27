// Exercise the existing rollback compatibility operator against two real Git
// fixture commits. Prisma calls are explicitly simulated: no DB, host or release
// admission. No caller-supplied paths, commands, URLs or environment.
import {createHash} from 'node:crypto';
import {mkdtempSync,realpathSync,mkdirSync,readFileSync,writeFileSync,readdirSync,rmSync,symlinkSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const deploy=fileURLToPath(new URL('../',import.meta.url));
const pins={'recovery/verify-application-rollback.sh':'4c6f20914130a901fb3dd0d2b203da186703b6e0','production/load-env.mjs':'2ce0cbbb45a9b6914dc7eb762d46757ba3120fc1'};
const blob=b=>createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');
const modes=new Set(['normal','dirty','wrong-checkout','missing-current','prisma-validate-fails','prisma-status-fails','schema-changed','schema-replaced-current','schema-missing-both','schema-missing-current','schema-symlink-both','schema-empty-both','migration-tree-missing-both','migration-lock-missing-both']);
const flags={productionAuthorized:false,databaseCompatibilityVerified:false,hostExecutionVerified:false,prismaSimulated:true};
const hold=(code,calls=[])=>({status:'HOLD',code,calls,...flags});
const valid=b=>Buffer.isBuffer(b)&&b.length>0&&b.length<=65536;
const fixtureUrl='postgresql://fixture@127.0.0.1:1/never_connected';
export function rehearseRollbackCompatibility(previous,current,mode='normal'){
 if(!valid(previous)||!valid(current)||!modes.has(mode))return hold('FIXTURE_INPUT_INVALID');
 let root,result;
 try{
  root=mkdtempSync(join(realpathSync(tmpdir()),'erp-infra-r13-compat-'));
  const repo=join(root,'repo'),bin=join(root,'bin'),scratch=join(root,'scratch'),callsFile=join(root,'calls.jsonl'),envFile=join(root,'fixture.env');
  const migration=join(repo,'apps/api/prisma/migrations/0001_fixture/migration.sql');
  mkdirSync(bin,{mode:0o700});mkdirSync(scratch,{mode:0o700});mkdirSync(dirname(migration),{recursive:true,mode:0o700});
  const env={PATH:bin+':'+dirname(process.execPath)+':/usr/bin:/bin:/usr/local/bin',HOME:root,TMPDIR:scratch,LC_ALL:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0'};
  const run=(cmd,args,extra={})=>spawnSync(cmd,args,{cwd:repo,env:{...env,...extra},encoding:'utf8',timeout:5000,maxBuffer:65536});
  const git=(...args)=>{const r=run('git',args);if(r.status!==0)throw Error('FIXTURE_GIT_HOLD');return r.stdout.trim();};
  for(const [path,pin] of Object.entries(pins)){
   const bytes=readFileSync(join(deploy,path));if(blob(bytes)!==pin)throw Error('OPERATOR_SOURCE_PIN_HOLD');
   const dest=join(repo,'deploy',path);mkdirSync(dirname(dest),{recursive:true,mode:0o700});writeFileSync(dest,bytes,{mode:0o600,flag:'wx'});
  }
  const marker=join(repo,'fixture-web.txt'),schema=join(repo,'apps/api/prisma/schema.prisma'),lock=join(repo,'apps/api/prisma/migrations/migration_lock.toml');
  const schemaBytes=Buffer.from('datasource db { provider = "postgresql" }');
  if(mode!=='migration-tree-missing-both'){
   writeFileSync(migration,previous);
   if(mode!=='migration-lock-missing-both')writeFileSync(lock,'provider = "postgresql"\n');
  }else rmSync(dirname(migration),{recursive:true});
  if(mode==='schema-symlink-both'){writeFileSync(join(repo,'schema-fixture.txt'),schemaBytes);symlinkSync('../../../schema-fixture.txt',schema);}
  else if(mode!=='schema-missing-both')writeFileSync(schema,mode==='schema-empty-both'?Buffer.alloc(0):schemaBytes);
  writeFileSync(marker,'previous');
  git('init','-q','--object-format=sha1');git('add','.');
  const commit=label=>git('-c','user.name=Fixture','-c','user.email=fixture@invalid','-c','commit.gpgsign=false','commit','-qm',label);
  commit('previous synthetic release');const rollback=git('rev-parse','HEAD');
  if(mode!=='migration-tree-missing-both')writeFileSync(migration,current);
  if(mode==='schema-changed'||mode==='schema-replaced-current')writeFileSync(schema,Buffer.from('different schema with identical migrations'));
  if(mode==='schema-missing-current')rmSync(schema);
  writeFileSync(marker,'current');git('add','.');commit('current synthetic release');const active=git('rev-parse','HEAD');
  if(mode!=='wrong-checkout')git('checkout','-q','--detach',rollback);
  // A local Git replace ref can otherwise hide a changed schema under the
  // supplied current release SHA. The real operator must ignore it.
  if(mode==='schema-replaced-current')git('replace',active,rollback);
  if(mode==='dirty')writeFileSync(marker,'unexpected modification');
  // Only these two Prisma command shapes may be simulated. The executable is
  // private to this fixture, checks the nonconnecting URL and logs actual calls.
  writeFileSync(join(bin,'pnpm'),`#!/usr/bin/env node\nconst fs=require('node:fs');const a=process.argv.slice(2).join(' ');\nif(process.env.DATABASE_URL!==${JSON.stringify(fixtureUrl)}||!['prisma:validate','--filter @construction-erp/api exec prisma migrate status'].includes(a))process.exit(97);\nfs.appendFileSync(${JSON.stringify(callsFile)},JSON.stringify(a)+'\\n',{mode:0o600});\nif((${JSON.stringify(mode)}==='prisma-validate-fails'&&a==='prisma:validate')||(${JSON.stringify(mode)}==='prisma-status-fails'&&a!=='prisma:validate'))process.exit(42);\n`,{mode:0o700,flag:'wx'});
  writeFileSync(envFile,'NODE_ENV=production\nDATABASE_URL='+fixtureUrl+'\n',{mode:0o600,flag:'wx'});
  const op=run('bash',[join(repo,'deploy/recovery/verify-application-rollback.sh')],{PRODUCTION_ENV_FILE:envFile,ROLLBACK_RELEASE_COMMIT:rollback,CURRENT_RELEASE_COMMIT:mode==='missing-current'?'0'.repeat(40):active});
  let calls=[];if(readdirSync(root).includes('calls.jsonl'))calls=readFileSync(callsFile,'utf8').trim().split('\n').map(JSON.parse);
  if(readdirSync(scratch).length)result=hold('FIXTURE_SCRATCH_HOLD',calls);
  else if(op.error||op.signal||op.status===null)result=hold('OPERATOR_EXECUTION_HOLD',calls);
  else if(op.status!==0){
   const msg=op.stderr;
   const code=msg.includes('Prisma migration history differs')?'MIGRATION_HISTORY_HOLD':msg.includes('Prisma schema contract')?'SCHEMA_CONTRACT_HOLD':msg.includes('Prisma migration tree')?'MIGRATION_TREE_HOLD':msg.includes('exact rollback release checkout')?'ROLLBACK_CHECKOUT_HOLD':msg.includes('clean working tree')?'ROLLBACK_DIRTY_HOLD':msg.includes('not available in the local Git history')?'CURRENT_HISTORY_HOLD':op.status===42?'SIMULATED_PRISMA_HOLD':'OPERATOR_EXIT_HOLD';
   result=hold(code,calls);
  }else if(calls.join(',')!=='prisma:validate,--filter @construction-erp/api exec prisma migrate status'||!op.stdout.includes('Application-only rollback compatibility check PASSED:'))result=hold('OPERATOR_READBACK_HOLD',calls);
  else result={status:'DISPOSABLE_ROLLBACK_OPERATOR_GIT_PASS',calls,fixtureCommits:{rollback,current:active},operatorBlobs:{...pins},...flags};
 }catch(e){result=hold(e.message==='OPERATOR_SOURCE_PIN_HOLD'?'OPERATOR_SOURCE_PIN_HOLD':'FIXTURE_SETUP_HOLD');}
 finally{if(root)try{rmSync(root,{recursive:true,force:true});}catch{result=hold('FIXTURE_CLEANUP_HOLD');}}
 return result;
}
