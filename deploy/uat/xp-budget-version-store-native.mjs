// Exact held SQL proof on an owned, network-isolated representative PG17.11
// fixture. Never connects to a retained database or admits production writers.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {createInterface} from 'node:readline';
const source=readFileSync(new URL('./xp-budget-version-store-candidate.sql',import.meta.url),'utf8');
const blob=createHash('sha1').update(`blob ${Buffer.byteLength(source)}\0`).update(source).digest('hex');
assert.equal(blob,'b1da083fdb802874666ef97e11b8cdad37b33b87','review changed candidate before running');
assert.ok(source.endsWith('ROLLBACK;\n'));
const token=randomBytes(16).toString('hex'), db='erp_xp_budget_'+token, label='erp.xp.budget.fixture='+token;
const name='xp-budget-native-'+token, runtime='xp_budget_fixture_runtime';
const pod=(args,input)=>execFileSync('podman',args,{encoding:'utf8',timeout:30000,stdio:['pipe','pipe','pipe'],input}).trim();
let id,session;
const args=user=>['exec','-i',id,'psql','-X','-qAt','--no-password','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose','-v','fixture_identity='+token,'-U',user,'-d',db];
const sql=(s,user='postgres')=>pod(args(user),s);
const begin='BEGIN ISOLATION LEVEL SERIALIZABLE;\n';
const tx=(s,user='postgres')=>sql(begin+s+'\nCOMMIT;',user);
const expect=(s,state,user=runtime)=>{let e;try{tx(s,user)}catch(error){e=error}assert.ok(e&&String(e.stderr).includes(' '+state+':'),'expected SQLSTATE '+state);};
const uuid=n=>`'00000000-0000-4000-8000-${String(n).padStart(12,'0')}'`;
const [c,p,q,other,r]=[1,2,3,4,5].map(uuid);
const read=(co,project)=>`SELECT version FROM public.xp_project_budget_version_read(${co},${project});`;
const advance=(co,project,version)=>`SELECT version FROM public.xp_project_budget_version_advance(${co},${project},${version});`;
function owns(){assert.equal(pod(['inspect','--format','{{index .Config.Labels "erp.xp.budget.fixture"}}',id]),token);}
try{
 id=pod(['run','-d','--pull=never','--network=none','--name',name,'--label',label,'-e','POSTGRES_PASSWORD='+randomBytes(24).toString('hex'),'-e','POSTGRES_DB='+db,'docker.io/library/postgres:17.11-alpine']);
 assert.match(id,/^[a-f0-9]{12,64}$/);owns();
 let ready=false;
 for(let i=0;i<120;i++){try{pod(['exec',id,'pg_isready','-h','127.0.0.1','-U','postgres','-d',db]);ready=true;break}catch{await sleep(250)}}
 assert.ok(ready);assert.equal(sql('SHOW server_version_num;'),'170011');
 sql(`ALTER DATABASE ${db} SET xp_budget_fixture.identity='${token}';
 CREATE ROLE ${runtime} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
 REVOKE CREATE ON SCHEMA public FROM PUBLIC;
 CREATE TABLE public.projects(company_id uuid NOT NULL,id uuid NOT NULL,PRIMARY KEY(company_id,id));
 INSERT INTO public.projects VALUES (${c},${p}),(${c},${q}),(${other},${p});`);
 assert.equal(sql("SELECT current_setting('xp_budget_fixture.identity');"),token);
 // First run unmodified rollback candidate, then install only inside this owned
 // disposable container for cross-transaction tests. Smoke advances first row.
 sql(source);assert.equal(sql("SELECT to_regclass('public.xp_project_budget_versions') IS NULL;"),'t');
 sql(source.slice(0,-'ROLLBACK;\n'.length)+'COMMIT;\n');
 assert.equal(tx(read(c,p)),'1');assert.equal(tx(read(c,q)),'0');assert.equal(tx(read(other,p)),'0');
 assert.equal(tx(read(other,q)),'');
 expect(read(c,p),'42501');expect(advance(c,p,1),'42501');
 expect('SELECT * FROM public.xp_project_budget_versions;','42501');
 expect('UPDATE public.xp_project_budget_versions SET version=version+1;','42501');
 expect('DELETE FROM public.xp_project_budget_versions;','42501');
 expect('TRUNCATE public.xp_project_budget_versions;','42501');
 expect('UPDATE public.xp_project_budget_versions SET version=version+2;','55000','postgres');
 expect('DELETE FROM public.xp_project_budget_versions;','55000','postgres');
 expect('TRUNCATE public.xp_project_budget_versions;','55000','postgres');
 expect(advance(c,p,-1),'55000','postgres');
 sql(`INSERT INTO public.projects VALUES (${c},${r});`);assert.equal(tx(read(c,r)),'0');
 // Synthetic role only. Never grant privileges outside this container.
 sql(`GRANT EXECUTE ON FUNCTION public.xp_project_budget_version_read(uuid,uuid), public.xp_project_budget_version_advance(uuid,uuid,bigint) TO ${runtime};`);
 expect('UPDATE public.xp_project_budget_versions SET version=version+1;','42501');
 assert.equal(tx(advance(c,p,0),runtime),'');
 sql(begin+advance(c,p,1)+advance(c,q,0)+'ROLLBACK;',runtime);
 assert.equal(tx(read(c,p)),'1');assert.equal(tx(read(c,q)),'0');
 // A second session establishes an actual Serializable snapshot before the
 // winner commits. The older transaction must not accept its stale CAS.
 session=spawn('podman',args(runtime),{stdio:['pipe','pipe','pipe']});
 let stderr='';session.stderr.on('data',chunk=>{stderr+=chunk;});
 const lines=createInterface({input:session.stdout});
 const closed=new Promise((resolve,reject)=>{session.once('error',reject);session.once('close',code=>resolve(code));});
 const snapshot=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('XP_BUDGET_SNAPSHOT_TIMEOUT')),10000);lines.on('line',line=>{if(line==='1'){clearTimeout(timer);resolve();}});session.once('close',()=>{clearTimeout(timer);reject(Error('XP_BUDGET_SNAPSHOT_CLOSED'));});session.once('error',error=>{clearTimeout(timer);reject(error);});});
 session.stdin.write(begin+read(c,p)+'\n');await snapshot;
 assert.equal(tx(advance(c,p,1),runtime),'2');
 session.stdin.end(advance(c,p,1)+'\nCOMMIT;\n');
 let closeTimer;const timeout=new Promise((_,reject)=>{closeTimer=setTimeout(()=>reject(Error('XP_BUDGET_CAS_TIMEOUT')),10000);});
 try{assert.notEqual(await Promise.race([closed,timeout]),0);}finally{clearTimeout(closeTimer);}
 assert.match(stderr,/ 40001:/);session=undefined;lines.close();
 assert.equal(tx(read(c,p)),'2');assert.equal(tx(read(c,q)),'0');assert.equal(tx(read(other,p)),'0');
}finally{
 if(session){session.kill();}
 if(id&&/^[a-f0-9]{12,64}$/.test(id)){owns();pod(['rm','-f',id]);}
}
console.log(JSON.stringify({status:'XP_BUDGET_VERSION_STORE_NATIVE_DELTA_PASS',postgres:'17.11',candidateBlob:blob,representativeSchema:true,retainedDataTouched:false,allWriterAdmission:false,disposableContainerRemoved:true}));
