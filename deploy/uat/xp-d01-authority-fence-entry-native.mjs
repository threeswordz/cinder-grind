// XP-D01 E03 entry proof: fresh disposable PostgreSQL only; no ERP DB, no CI.
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';

const image = 'docker.io/library/postgres:17.11-alpine';
const name = 'xp-fence-proof-' + randomUUID();
const a = '00000000-0000-4000-8000-000000000001';
const b = '00000000-0000-4000-8000-000000000002';
const missing = '00000000-0000-4000-8000-000000000003';
const runtime = 'xp_gate_runtime';
let id, cleaned = false;
const children = new Set(), passed = [];
const options = {encoding:'utf8', timeout:30000, stdio:['pipe','pipe','pipe']};
const pod = (args, input) => execFileSync('podman',args,{...options,input});
const args = (user, app) => ['exec','-i','--env','PGAPPNAME='+app,id,'psql','-X','-qAt','--no-password','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose','-U',user,'-d','xp_gate'];
const sql = (s,user='postgres') => pod(args(user,'xp_gate_control'),s).trim();
const lock = (company=a) => "SELECT public.xp_gate_shared('"+company+"');";
const bump = (company=a) => "SELECT public.xp_gate_exclusive('"+company+"');";
const mark = (label) => passed.push(label);
const expectSqlState = (s,state) => {
  let failure;
  try { sql(s,runtime); } catch(e) { failure=e; }
  assert(failure && String(failure.stderr).includes(' '+state+':'), 'Expected SQLSTATE '+state);
};
const wait = async (predicate,label) => {
  for(let i=0;i<150;i++){if(predicate())return;await sleep(100);}
  throw Error('Timed out: '+label);
};
function session(app){
  const child=spawn('podman',args(runtime,app),{stdio:['pipe','pipe','pipe']});
  children.add(child);
  let out='',err='',done=false,code=null,serial=0;
  child.stdout.on('data',d=>{out+=String(d);});
  child.stderr.on('data',d=>{err+=String(d);});
  child.on('error',e=>{err+=String(e);done=true;});
  child.on('close',c=>{code=c;done=true;children.delete(child);});
  child.stdin.on('error',()=>{});
  function send(s){assert(!done,'Session exited: '+app);child.stdin.write(s+'\n');}
  async function step(s){
    const marker='XP_MARK_'+app+'_'+(++serial);
    send(s+'\n\\echo '+marker);
    await wait(()=>out.split(/\r?\n/).includes(marker)||done,marker);
    assert(out.split(/\r?\n/).includes(marker),'SQL step failed: '+app+' '+err);
  }
  async function fail(s,state){
    send(s);
    await wait(()=>done,app+' expected failure');
    assert(code!==0&&err.includes(' '+state+':'),'Expected '+state+' in '+app+'; '+err);
  }
  async function finish(){send('\\q');await wait(()=>done,app+' exit');assert.equal(code,0);}
  return {send,step,fail,finish,done:()=>done,err:()=>err,code:()=>code};
}
const waitBlocked = (app) => wait(()=>sql("SELECT count(*) FROM pg_stat_activity WHERE application_name='"+app+"' AND wait_event_type='Lock';")==='1',app+' actual lock wait');
const begin = 'BEGIN ISOLATION LEVEL SERIALIZABLE;';
const setup = [
"CREATE ROLE xp_gate_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;",
"REVOKE CREATE ON SCHEMA public FROM PUBLIC;",
"CREATE TABLE public.companies(id uuid PRIMARY KEY);",
"INSERT INTO public.companies VALUES ('"+a+"'),('"+b+"');",
"CREATE TABLE public.xp_company_authority_epoch(company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE RESTRICT, epoch bigint NOT NULL DEFAULT 0 CHECK(epoch>=0));",
"INSERT INTO public.xp_company_authority_epoch(company_id) SELECT id FROM public.companies;",
"CREATE TABLE public.xp_gate_authority(company_id uuid PRIMARY KEY REFERENCES public.companies(id), active boolean NOT NULL);",
"INSERT INTO public.xp_gate_authority VALUES ('"+a+"',true),('"+b+"',true);",
"CREATE FUNCTION public.xp_gate_shared(cid uuid) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$ DECLARE n bigint; BEGIN IF current_setting('transaction_isolation') <> 'serializable' THEN RAISE EXCEPTION USING ERRCODE='25001', MESSAGE='serializable required'; END IF; SELECT epoch INTO n FROM public.xp_company_authority_epoch WHERE company_id=cid FOR SHARE; IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='missing authority epoch'; END IF; RETURN n; END $$;",
"CREATE FUNCTION public.xp_gate_exclusive(cid uuid) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$ DECLARE n bigint; BEGIN UPDATE public.xp_company_authority_epoch SET epoch=epoch+1 WHERE company_id=cid RETURNING epoch INTO n; IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='missing authority epoch'; END IF; RETURN n; END $$;",
"CREATE FUNCTION public.xp_gate_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$ BEGIN IF NEW.company_id IS DISTINCT FROM OLD.company_id THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='immutable company'; END IF; BEGIN PERFORM 1 FROM public.xp_company_authority_epoch WHERE company_id=OLD.company_id FOR UPDATE NOWAIT; IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='missing authority epoch'; END IF; UPDATE public.xp_company_authority_epoch SET epoch=epoch+1 WHERE company_id=OLD.company_id; EXCEPTION WHEN lock_not_available THEN RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='retry from authority fence'; END; RETURN NEW; END $$;",
"CREATE TRIGGER xp_gate_guard BEFORE UPDATE ON public.xp_gate_authority FOR EACH ROW EXECUTE FUNCTION public.xp_gate_guard();",
"REVOKE ALL ON FUNCTION public.xp_gate_shared(uuid),public.xp_gate_exclusive(uuid),public.xp_gate_guard() FROM PUBLIC;",
"GRANT EXECUTE ON FUNCTION public.xp_gate_shared(uuid),public.xp_gate_exclusive(uuid) TO xp_gate_runtime;",
"GRANT SELECT,UPDATE(active) ON public.xp_gate_authority TO xp_gate_runtime;"
].join('\n');
const setActive = (active,company=a) => "UPDATE public.xp_gate_authority SET active="+active+" WHERE company_id='"+company+"';";
const readActive = (company=a) => "SELECT active FROM public.xp_gate_authority WHERE company_id='"+company+"';";
try {
  pod(['image','inspect',image]);
  id=pod(['run','--detach','--rm','--pull=never','--network=none','--name',name,'--label','erp.xp-gate='+name,'-e','POSTGRES_PASSWORD='+randomUUID(),'-e','POSTGRES_DB=xp_gate',image]).trim();
  assert(/^[0-9a-f]{64}$/.test(id),'Unexpected container identifier');
  await wait(()=>{try{return pod(['exec',id,'pg_isready','-h','127.0.0.1','-U','postgres','-d','xp_gate']).includes('accepting connections');}catch{return false;}},'disposable PostgreSQL TCP ready');
  assert.equal(sql('SHOW server_version_num;'),'170011');
  sql(setup);
  assert.equal(sql("SELECT current_user;",runtime),runtime);
  assert.equal(sql("SELECT rolsuper OR rolcreaterole OR rolcreatedb FROM pg_roles WHERE rolname=current_user;",runtime),'f');
  expectSqlState("UPDATE public.xp_company_authority_epoch SET epoch=0;",'42501');
  expectSqlState("ALTER TABLE public.xp_gate_authority DISABLE TRIGGER xp_gate_guard;",'42501');
  expectSqlState("SET session_replication_role=replica;",'42501');
  expectSqlState(lock(),'25001');
  expectSqlState(begin+lock(missing),'55000');
  mark('restricted login; epoch write, trigger bypass, wrong isolation and missing epoch denied');
  // Writer wins: first reader statement must wait on changed epoch, then fail 40001.
  const w=session('xp_writer_first'), r=session('xp_reader_wait');
  await w.step(begin+bump()+setActive(false));
  r.send(begin+lock());
  await waitBlocked('xp_reader_wait');
  await w.step('COMMIT;');await w.finish();
  await wait(r.done,'stale reader abort');
  assert(r.code()!==0&&r.err().includes(' 40001:'),'Expected stale snapshot 40001');
  assert.equal(sql(begin+lock()+readActive()+'COMMIT;',runtime).split('\n').at(-1),'f');
  mark('writer-first actual wait, 40001 and fresh denial');
  // Reader wins: concurrent authority writer must wait; reader observes prior authority.
  sql(begin+bump()+setActive(true)+'COMMIT;',runtime);
  const r2=session('xp_reader_first'),w2=session('xp_writer_wait');
  await r2.step(begin+lock());
  w2.send(begin+bump()+setActive(false)+'COMMIT;\\echo XP_WRITER_DONE');
  await waitBlocked('xp_writer_wait');
  assert.equal(sql(readActive(),runtime),'t');
  await r2.step('COMMIT;');await r2.finish();
  await w2.step('SELECT 1;');await w2.finish();
  assert.equal(sql(begin+lock()+readActive()+'COMMIT;',runtime).split('\n').at(-1),'f');
  mark('reader-first actual wait and later fresh denial');
  // A direct row-first runtime authority update cannot wait on earlier Company fence.
  const r3=session('xp_row_guard_reader');
  await r3.step(begin+lock());
  expectSqlState(begin+setActive(true),'40001');
  assert.equal(sql(readActive(),runtime),'f');
  // Independent Company remains usable.
  sql(begin+bump(b)+setActive(false,b)+'COMMIT;',runtime);
  assert.equal(sql(readActive(b),runtime),'f');
  await r3.step('COMMIT;');await r3.finish();
  sql(begin+setActive(true)+'ROLLBACK;',runtime);
  assert.equal(sql(readActive(),runtime),'f');
  mark('row-first NOWAIT fails closed; Company B independent; rollback preserved');
} finally {
  for(const child of children)child.kill();
  if(id&&/^[0-9a-f]{64}$/.test(id)){
    pod(['rm','--force','--volumes',id]);
    cleaned=true;
  }
}
assert(cleaned&&passed.length===4);
console.log(JSON.stringify({status:'XP_D01_AUTHORITY_FENCE_PRIMITIVE_PASS',postgres:'17.11',checks:passed,disposableContainerRemoved:cleaned,actualERPDatabaseTouched:false,fullCallerOrSecurityAdmission:false}));
