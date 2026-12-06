// XP-D01 CHECK-01 focused actual migration test on representative disposable
// tables. No ERP database, host mounts, published ports or network access.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const migration = (name) => readFileSync(new URL(
  '../../apps/api/prisma/migrations/'+name+'/migration.sql', import.meta.url), 'utf8');
const epochSql = migration('20261130010000_xp_authority_epoch_foundation');
const originSql = migration('20261130020000_xp_receiving_check_origin');
const image = 'docker.io/library/postgres:17.11-alpine';
const name = 'xp-check-origin-'+randomUUID();
const options = { encoding:'utf8', timeout:30000, stdio:['pipe','pipe','pipe'] };
const pod = (args,input) => execFileSync('podman',args,{...options,input});
const begin = 'BEGIN ISOLATION LEVEL SERIALIZABLE;';
const uuid = (n) => '00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const [a,b,u,v,e,f,p,q,s,t,w,x,c1,c2,c3,c4,r1,r2,event1,event2,event3] =
  Array.from({length:21},(_,i)=>uuid(i+1));
let id, removed=false;
const checks=[];
const sql = (source,user='postgres') => pod([
  'exec','-i',id,'psql','-X','-qAt','--no-password','-v','ON_ERROR_STOP=1',
  '-v','VERBOSITY=verbose','-U',user,'-d','xp_check'
],source).trim();
const runtime = 'xp_check_runtime';
const tx = (statement,user=runtime) => sql(begin+'\n'+statement+'\nCOMMIT;',user);
const shared = (cid=a) => "SELECT public.xp_authority_epoch_shared('"+cid+"');";
const advance = (cid=a) => "SELECT public.xp_authority_epoch_advance('"+cid+"');";
const record = (key,session=s,company=a,user=u,project=p,revision=r1) =>
  "SELECT public.xp_check_origin_record('"+company+"','"+user+"','"+session+"','"+key+"','"+revision+
  "',ARRAY['CHECKER'],ARRAY['receiving.check'],ARRAY['"+project+"'::uuid]);";
const invalidate = (event,session=s,company=a,user=u) =>
  "SELECT public.xp_check_security_invalidate('"+company+"','"+user+"',"+
  (session?"'"+session+"'":"NULL")+",'"+event+"','"+(session?'SESSION':'USER')+"');";
const expectState = (source,state,user=runtime) => {
  let failure;
  try { tx(source,user); } catch(error) { failure=error; }
  assert(failure && String(failure.stderr).includes(' '+state+':'),'Expected '+state);
};
const invalidated = (key) => sql("SELECT count(*) FROM xp_receiving_check_invalidations WHERE check_id='"+key+"';");
const origin = (key) => sql("SELECT count(*) FROM xp_receiving_check_origins WHERE check_id='"+key+"';");

try {
  id=pod(['run','-d','--pull=never','--network=none','--name',name,
    '-e','POSTGRES_PASSWORD='+randomUUID(),'-e','POSTGRES_DB=xp_check',image]).trim();
  assert.match(id,/^[a-f0-9]{12,64}$/);
  let ready=false;
  for(let i=0;i<120;i++){
    try {
      // The image's temporary bootstrap server also reports ready; require
      // successful query against the final listening server on TCP loopback.
      pod(['exec',id,'pg_isready','-h','127.0.0.1','-U','postgres','-d','xp_check']);
      ready=true;break;
    } catch { await sleep(250); }
  }
  assert(ready,'disposable PostgreSQL not ready');
  assert.match(sql('SHOW server_version;'),/^17\.11(?:\s|$)/);
  sql(`
    CREATE ROLE xp_check_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
    REVOKE CREATE ON SCHEMA public FROM PUBLIC;
    CREATE TABLE companies(id uuid PRIMARY KEY,is_active boolean NOT NULL DEFAULT true);
    CREATE TABLE employees(id uuid PRIMARY KEY,company_id uuid NOT NULL REFERENCES companies(id),is_active boolean NOT NULL DEFAULT true);
    CREATE TABLE users(id uuid PRIMARY KEY,company_id uuid NOT NULL REFERENCES companies(id),employee_id uuid REFERENCES employees(id),is_active boolean NOT NULL DEFAULT true,UNIQUE(company_id,id));
    CREATE TABLE projects(id uuid PRIMARY KEY,company_id uuid NOT NULL REFERENCES companies(id));
    CREATE TABLE user_sessions(id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES users(id),revoked_at timestamptz,expires_at timestamptz NOT NULL);
    INSERT INTO companies(id) VALUES ('${a}'),('${b}');
    INSERT INTO employees(id,company_id) VALUES ('${e}','${a}'),('${f}','${b}');
    INSERT INTO users(id,company_id,employee_id) VALUES ('${u}','${a}','${e}'),('${v}','${b}','${f}');
    INSERT INTO projects VALUES ('${p}','${a}'),('${q}','${b}');
    INSERT INTO user_sessions VALUES
      ('${s}','${u}',NULL,clock_timestamp()+interval '1 hour'),
      ('${t}','${u}',NULL,clock_timestamp()+interval '1 hour'),
      ('${w}','${v}',NULL,clock_timestamp()+interval '1 hour'),
      ('${x}','${u}',NULL,clock_timestamp()+interval '1 hour');
  `);
  sql(epochSql);
  sql(originSql);
  // Isolated test-only grants, not the final ERP privilege reconstruction.
  sql(`
    GRANT EXECUTE ON FUNCTION xp_authority_epoch_shared(uuid),xp_authority_epoch_advance(uuid),
      xp_check_origin_record(uuid,uuid,uuid,uuid,uuid,text[],text[],uuid[]),
      xp_check_security_invalidate(uuid,uuid,uuid,uuid,xp_check_security_scope) TO xp_check_runtime;
  `);
  tx(shared()+record(c1)+record(c2,t));
  tx(shared(b)+record(c3,w,b,v,q,r2));
  assert.equal(origin(c1),'1');
  assert.equal(origin(c2),'1');
  assert.equal(origin(c3),'1');
  expectState(shared()+record(c1),'23505');
  expectState(shared()+record(c4,s,a,u,q),'42501');
  expectState(shared()+record(c4,w),'42501');
  checks.push('exact migration applied; live same-Company origin and unique identity; foreign origin/project denied');

  // Normal logout, expiry and session-row cleanup do not erase origin proof.
  sql("UPDATE user_sessions SET revoked_at=clock_timestamp() WHERE id='"+s+"';"+
      "UPDATE user_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE id='"+t+"';");
  expectState(shared()+record(c4,s),'42501');
  expectState(shared()+record(c4,t),'42501');
  sql("DELETE FROM user_sessions WHERE id IN ('"+s+"','"+t+"');");
  assert.equal(origin(c1),'1');
  assert.equal(origin(c2),'1');
  assert.equal(invalidated(c1),'0');
  assert.equal(invalidated(c2),'0');
  checks.push('logout/expiry/cleanup preserve existing proof; invalid sessions cannot issue new proof');

  tx(advance()+invalidate(event1,s));
  assert.equal(invalidated(c1),'1');
  assert.equal(invalidated(c2),'0');
  assert.equal(invalidated(c3),'0');
  tx(advance()+invalidate(event2,null));
  assert.equal(invalidated(c2),'1');
  assert.equal(invalidated(c3),'0');
  assert.equal(sql("SELECT security_event_id FROM xp_receiving_check_invalidations WHERE check_id='"+c1+"';"),event1);
  tx(advance()+invalidate(event3,null));
  assert.equal(sql("SELECT security_event_id FROM xp_receiving_check_invalidations WHERE check_id='"+c2+"';"),event2);
  checks.push('session-specific and user-wide security invalidation survives cleanup; no cross-Company or first-event rewrite');

  tx(shared()+record(c4,x));
  sql(begin+advance()+invalidate(event3,x)+'ROLLBACK;',runtime);
  assert.equal(invalidated(c4),'0');
  expectState("SELECT xp_check_security_invalidate('"+a+"','"+u+"',NULL,'"+event3+"','SESSION');",'22023');
  expectState("UPDATE xp_receiving_check_origins SET authority_epoch=0 WHERE check_id='"+c1+"';",'42501');
  expectState("DELETE FROM xp_receiving_check_invalidations WHERE check_id='"+c1+"';",'42501');
  expectState("UPDATE xp_receiving_check_origins SET authority_epoch=0 WHERE check_id='"+c1+"';",'55000','postgres');
  expectState("DELETE FROM xp_receiving_check_invalidations WHERE check_id='"+c1+"';",'55000','postgres');
  expectState('TRUNCATE xp_receiving_check_invalidations;','55000','postgres');
  checks.push('rollback preserves proof; malformed scope, direct runtime writes and owner mutation/truncate denied');
} finally {
  if(id){pod(['rm','-f',id]);removed=true;}
}
assert(removed);
console.log(JSON.stringify({status:'XP_D01_CHECK_ORIGIN_MIGRATION_PASS',
  postgres:'17.11',checks,disposableContainerRemoved:removed,
  representativeSchema:true,actualERPDatabaseTouched:false,fullSecurityAdmission:false}));
