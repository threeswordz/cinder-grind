// Focused delta proof of exact migrations 1-4 on a disposable PostgreSQL
// representative schema. No retained ERP DB or host mounts. Not full admission.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
const names=['20261130010000_xp_authority_epoch_foundation','20261130020000_xp_receiving_check_origin',
 '20261130030000_xp_authority_writer_guards','20261130040000_xp_authority_commit_proof'];
const migrations=names.map(n=>readFileSync(new URL('../../apps/api/prisma/migrations/'+n+'/migration.sql',import.meta.url),'utf8'));
const pod=(args,input)=>execFileSync('podman',args,{encoding:'utf8',timeout:30000,stdio:['pipe','pipe','pipe'],input});
let id,removed=false;
const runtime='xp_guard_runtime';
const sql=(source,user='postgres')=>pod(['exec','-i',id,'psql','-X','-qAt','--no-password','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose','-U',user,'-d','xp_guard'],source).trim();
const begin='BEGIN ISOLATION LEVEL SERIALIZABLE;';
const tx=(s,user=runtime)=>sql(begin+s+'COMMIT;',user);
const expect=(s,state,user=runtime)=>{let failure;try{tx(s,user)}catch(e){failure=e}assert(failure&&String(failure.stderr).includes(' '+state+':'),'Expected '+state)};
const q=n=>"'00000000-0000-4000-8000-"+String(n).padStart(12,'0')+"'";
const [a,b,u,v,e,f,p,s,c,r,event,wrongEvent,actor]=Array.from({length:13},(_,i)=>q(i+1));
const adv=(cid=a)=>'SELECT xp_authority_epoch_advance('+cid+');';
const epoch=()=>sql('SELECT epoch FROM xp_company_authority_epoch WHERE company_id='+a+';');
const clean=()=>assert.equal(sql('SELECT count(*) FROM xp_company_authority_epoch WHERE last_writer_tx IS NOT NULL;'),'0');
const audit=(id=event,target=u)=>'INSERT INTO audit_logs(id,company_id,actor_user_id,entity_type,entity_id,action,new_values) VALUES ('+id+','+a+','+actor+",'USER',"+target+",'XP_SECURITY_REVOCATION',jsonb_build_object('scope','USER','reason','PASSWORD_RESET'));";
const invalidate=(id=event)=>'SELECT xp_check_security_invalidate('+a+','+u+',NULL,'+id+",'USER');";
try{
 id=pod(['run','-d','--pull=never','--network=none','--name','xp-writer-guard-'+randomUUID(),'-e','POSTGRES_PASSWORD='+randomUUID(),'-e','POSTGRES_DB=xp_guard','docker.io/library/postgres:17.11-alpine']).trim();
 assert.match(id,/^[a-f0-9]{12,64}$/);
 let ready=false;
 for(let i=0;i<120;i++){try{pod(['exec',id,'pg_isready','-h','127.0.0.1','-U','postgres','-d','xp_guard']);ready=true;break}catch{await sleep(250)}}
 assert(ready);assert.match(sql('SHOW server_version;'),/^17\.11(?:\s|$)/);
 sql(`
 CREATE ROLE xp_guard_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
 REVOKE CREATE ON SCHEMA public FROM PUBLIC;
 CREATE TABLE companies(id uuid PRIMARY KEY,is_active boolean NOT NULL DEFAULT true);
 CREATE TABLE employees(id uuid PRIMARY KEY,company_id uuid NOT NULL REFERENCES companies(id),is_active boolean NOT NULL DEFAULT true);
 CREATE TABLE users(id uuid PRIMARY KEY,company_id uuid NOT NULL REFERENCES companies(id),employee_id uuid REFERENCES employees(id),email text,password_hash text,is_active boolean NOT NULL DEFAULT true,UNIQUE(company_id,id));
 CREATE TABLE projects(id uuid PRIMARY KEY,company_id uuid NOT NULL REFERENCES companies(id),is_active boolean DEFAULT true);
 CREATE TABLE user_sessions(id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES users(id),token_hash text,csrf_token_hash text,revoked_at timestamptz,expires_at timestamptz NOT NULL);
 CREATE TABLE roles(id uuid PRIMARY KEY,company_id uuid,role_code text,is_active boolean);
 CREATE TABLE user_roles(id uuid PRIMARY KEY,company_id uuid,user_id uuid,role_id uuid);
 CREATE TABLE permissions(id uuid PRIMARY KEY,permission_code text,module_code text);
 CREATE TABLE role_permissions(id uuid PRIMARY KEY,role_id uuid,permission_id uuid);
 CREATE TABLE project_members(id uuid PRIMARY KEY,project_id uuid,employee_id uuid,project_role text,start_date date,end_date date,is_active boolean);
 CREATE TABLE approval_workflows(id uuid PRIMARY KEY,company_id uuid,entity_type text,workflow_code text,is_active boolean);
 CREATE TABLE approval_steps(id uuid PRIMARY KEY,approval_workflow_id uuid,step_no int,required_approvals int);
 CREATE TABLE approval_step_roles(id uuid PRIMARY KEY,approval_step_id uuid,role_id uuid);
 CREATE TABLE audit_logs(id uuid PRIMARY KEY,company_id uuid,actor_user_id uuid,entity_type text,entity_id uuid,action text,new_values jsonb,occurred_at timestamptz DEFAULT now());
 INSERT INTO companies(id) VALUES (${a}),(${b});
 INSERT INTO employees(id,company_id) VALUES (${e},${a}),(${f},${b});
 INSERT INTO users(id,company_id,employee_id) VALUES (${u},${a},${e}),(${v},${b},${f}),(${actor},${a},NULL);
 INSERT INTO projects(id,company_id) VALUES (${p},${a});
 INSERT INTO user_sessions(id,user_id,expires_at) VALUES (${s},${u},clock_timestamp()+interval '1 hour');
 `);
 for(const m of migrations)sql(m);
 sql(`GRANT SELECT,UPDATE ON employees,users,user_sessions TO xp_guard_runtime;
 GRANT INSERT ON audit_logs,project_members TO xp_guard_runtime;
 GRANT EXECUTE ON FUNCTION xp_authority_epoch_shared(uuid),xp_authority_epoch_advance(uuid),
 xp_check_origin_record(uuid,uuid,uuid,uuid,uuid,text[],text[],uuid[]),
 xp_check_security_invalidate(uuid,uuid,uuid,uuid,xp_check_security_scope) TO xp_guard_runtime;`);
 const update='UPDATE employees SET is_active=false WHERE id='+e+';';
 expect(update,'40001');expect(adv(b)+update,'40001');
 const before=BigInt(epoch());tx(adv()+update);assert.equal(BigInt(epoch()),before+1n);clean();
 expect(update,'40001'); // committed marker cannot authorize a later transaction
 tx(adv()+'UPDATE employees SET is_active=true WHERE id='+e+';');clean();
 expect(adv()+'SET CONSTRAINTS ALL IMMEDIATE;'+update,'40001');clean();
 expect('UPDATE xp_company_authority_epoch SET last_writer_tx=pg_current_xact_id()::text;','42501');
 expect(adv()+"INSERT INTO project_members(id,project_id,employee_id) VALUES ("+q(30)+','+p+','+f+');','42501');
 tx('SELECT xp_authority_epoch_shared('+a+');SELECT xp_check_origin_record('+[a,u,s,c,r].join(',')+",ARRAY['CHECKER'],ARRAY['receiving.check'],ARRAY["+p+"::uuid]);");
 tx(adv()+'UPDATE user_sessions SET revoked_at=clock_timestamp() WHERE id='+s+';');
 assert.equal(sql('SELECT count(*) FROM xp_receiving_check_invalidations;'),'0');
 expect(adv()+invalidate(),'42501');
 expect(adv()+audit(wrongEvent,v)+invalidate(wrongEvent),'42501');
 tx(adv()+audit(event)+invalidate());clean();
 assert.equal(sql('SELECT count(*) FROM xp_receiving_check_invalidations WHERE security_event_id='+event+';'),'1');
 expect(adv()+invalidate(),'42501');
 expect('UPDATE audit_logs SET action=\'UPDATE\' WHERE id='+event+';','55000','postgres');
 expect('DELETE FROM audit_logs WHERE id='+event+';','55000','postgres');
 assert.equal(sql('SELECT count(*) FROM xp_receiving_check_origins;'),'1');
 assert.equal(sql('SELECT count(*) FROM xp_receiving_check_invalidations;'),'1');
}finally{if(id){pod(['rm','-f',id]);removed=true}}
assert(removed);
console.log(JSON.stringify({status:'XP_D01_WRITER_GUARD_DELTA_PASS',postgres:'17.11',representativeSchema:true,actualERPDatabaseTouched:false,fullSecurityAdmission:false,disposableContainerRemoved:removed}));
