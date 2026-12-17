// One isolated representative PG17.11 fixture. No retained database, port,
// credentials, deployment or operational role/grant is used.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {createInterface} from 'node:readline';
import {tables,ids,uuid,quote,row,insert,ddl,fixtureSeed,extraSeed,extras,company,a,b,c,foreign,other} from './xp-budget-writer-guard-fixtures.mjs';
const engine=process.argv.length===2?'docker':process.argv.length===4&&process.argv[2]==='--engine'?process.argv[3]:null;
assert.ok(['docker','podman'].includes(engine));
const source=n=>readFileSync(new URL(n,import.meta.url),'utf8');
const blob=s=>createHash('sha1').update(`blob ${Buffer.byteLength(s)}\0`).update(s).digest('hex');
const version=source('./xp-budget-version-store-candidate.sql'),guard=source('./xp-budget-writer-guard-candidate.sql');
assert.equal(blob(version),'b1da083fdb802874666ef97e11b8cdad37b33b87');
assert.equal(blob(guard),'35715855f88fcfcc78c3cfc3926696bfab441939');
const ending='ROLLBACK;\n';
for(const s of [version,guard])assert.ok(s.endsWith(ending));
const token=randomBytes(16).toString('hex'), db='erp_xp_budget_'+token, name='xp-budget-guard-'+token;
const label='erp.xp.budget.fixture='+token, runtime='xp_budget_fixture_runtime';
const run=(args,input)=>execFileSync(engine,args,{encoding:'utf8',timeout:30000,stdio:['pipe','pipe','pipe'],input}).trim();
let id,session;
const owns=()=>assert.equal(run(['inspect','--format','{{index .Config.Labels "erp.xp.budget.fixture"}}',id]),token);
const args=user=>['exec','-i',id,'psql','-X','-qAt','--no-password','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose','-v','fixture_identity='+token,'-U',user,'-d',db];
const sql=(s,user='postgres')=>run(args(user),s);
const begin='BEGIN ISOLATION LEVEL SERIALIZABLE;\n';
const tx=(s,user='postgres')=>sql(begin+s+'\nCOMMIT;',user);
const expect=(s,state,user=runtime,transaction=true)=>{
 let error;try{transaction?tx(s,user):sql(s,user)}catch(e){error=e;}
 assert.ok(error&&String(error.stderr).includes(' '+state+':'),`expected ${state}: ${String(error?.stderr??'UNEXPECTED ACCEPT').slice(0,400)}`);
};
const rd=(co,p)=>`SELECT version FROM public.xp_project_budget_version_read(${quote(co)},${quote(p)});`;
const current=(co,p)=>BigInt(tx(rd(co,p)));
const advance=(co,p,v)=>`SELECT version FROM public.xp_project_budget_version_advance(${quote(co)},${quote(p)},${v});`;
const advanceLive=(co,p)=>`SELECT a.version FROM public.xp_project_budget_version_read(${quote(co)},${quote(p)}) r
 CROSS JOIN LATERAL public.xp_project_budget_version_advance(${quote(co)},${quote(p)},r.version) a;`;
const open=(co,ps)=>`SELECT "transactionId" FROM public.xp_budget_writer_scope_open(${quote(co)},ARRAY[${ps.map(quote).join(',')}]::uuid[]);`;
const fence=(ps,co=company)=>[...ps.map(p=>advanceLive(co,p)),open(co,ps)].join('\n');
const upd=(t,rid=ids[t])=>`UPDATE public.${t} SET payload=payload+1 WHERE id=${quote(rid)};`;
const del=(t,rid=ids[t])=>`DELETE FROM public.${t} WHERE id=${quote(rid)};`;
const payload=(t,rid=ids[t])=>sql(`SELECT payload FROM public.${t} WHERE id=${quote(rid)};`);
const receiptCount=()=>Number(sql('SELECT count(*) FROM public.xp_budget_writer_scopes;'));
const block=(commands)=>'DO $checks$ BEGIN\n'+commands.map(s=>
 `BEGIN ${s} RAISE EXCEPTION 'UNEXPECTED_UNFENCED_WRITE'; EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;`).join('\n')+'\nEND; $checks$;';
try{
 id=run(['run','-d','--pull=never','--network=none','--name',name,'--label',label,'-e','POSTGRES_PASSWORD='+randomBytes(24).toString('hex'),'-e','POSTGRES_DB='+db,'docker.io/library/postgres:17.11-alpine']);
 assert.match(id,/^[a-f0-9]{12,64}$/);owns();
 let ready=false;for(let i=0;i<120;i++){try{run(['exec',id,'pg_isready','-h','127.0.0.1','-U','postgres','-d',db]);ready=true;break;}catch{await sleep(250);}}
 assert.ok(ready);assert.equal(sql('SHOW server_version_num;'),'170011');
 sql(`ALTER DATABASE ${db} SET xp_budget_fixture.identity='${token}';
 CREATE ROLE ${runtime} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
 REVOKE CREATE ON SCHEMA public FROM PUBLIC;
 CREATE TABLE public.projects(company_id uuid NOT NULL,id uuid NOT NULL,PRIMARY KEY(company_id,id));
 INSERT INTO public.projects VALUES ${[[company,a],[company,b],[company,c],[foreign,other]].map(r=>'('+r.map(quote).join(',')+')').join(',')};
 ${ddl}\n${fixtureSeed}\n${extraSeed}`);
 assert.equal(sql("SELECT current_setting('xp_budget_fixture.identity');"),token);
 // Reuse the exact existing version-store candidate; only this owned database
 // installs temporary durable versions for cross-transaction proof.
 sql(version.slice(0,-ending.length)+'COMMIT;\n');
 sql(guard);
 assert.equal(sql("SELECT to_regclass('public.xp_budget_writer_scopes') IS NULL;"),'t');
 sql(guard.slice(0,-ending.length)+'COMMIT;\n');
 assert.equal(sql("SELECT count(*) FROM pg_trigger WHERE tgname='xp_budget_domain_writer_guard' AND NOT tgisinternal;"),String(tables.length));
 assert.equal(sql("SELECT count(*) FROM pg_trigger WHERE tgname='xp_budget_domain_writer_no_truncate' AND NOT tgisinternal;"),String(tables.length));
 assert.equal(sql("SELECT count(*) FROM pg_trigger WHERE tgname IN('xp_budget_po_line_final_scope_guard','xp_budget_po_final_scope_guard') AND tgdeferrable AND tginitdeferred;"),'2');
 const start=current(company,a), startB=current(company,b);
 // Default ACL denies the protected store, scope open and helper calls.
 expect(open(company,[a]),'42501');
 expect(advance(company,a,start),'42501');
 expect('SELECT * FROM public.xp_budget_writer_scopes;','42501');
 expect(`SELECT public.xp_budget_require_project(${quote(company)},${quote(a)});`,'42501');
 sql(`GRANT SELECT,INSERT,UPDATE,DELETE,TRUNCATE ON ${tables.map(t=>'public.'+t).join(',')} TO ${runtime};
 GRANT EXECUTE ON FUNCTION public.xp_project_budget_version_read(uuid,uuid),public.xp_project_budget_version_advance(uuid,uuid,bigint),
 public.xp_budget_writer_scope_open(uuid,uuid[]) TO ${runtime};`);
 expect('UPDATE public.xp_project_budget_versions SET version=version+1;','42501');
 expect('DELETE FROM public.xp_budget_writer_scopes;','42501');
 expect('SET session_replication_role=replica;','42501');
 // 23 classes x INSERT/UPDATE/DELETE/TRUNCATE: the role has real DML
 // privilege but every attempt without the protected registration must fail.
 const denied=tables.flatMap((t,i)=>[insert(t,row(t,uuid(600+i))),upd(t),del(t),`TRUNCATE public.${t};`]);
 tx(block(denied),runtime);
 for(const t of tables)assert.equal(payload(t),'0');
 assert.equal(receiptCount(),0);
 expect(open(company,[a]),'55000'); // no CAS
 expect(advanceLive(company,a)+open(company,[a,b]),'55000'); // incomplete CAS
 expect(advanceLive(company,a)+advanceLive(company,b)+open(company,[b,a]),'55000');
 expect(advanceLive(company,a)+open(company,[a,a]),'55000');
 expect(advanceLive(company,a)+open(company,[a,null]),'55000');
 expect(advanceLive(company,a)+advanceLive(foreign,other)+open(company,[a]),'55000');
 expect(fence([a])+advanceLive(company,b),'55000'); // frozen union, late CAS
 expect(fence([a])+open(company,[a]),'23505'); // no second opening
 expect(advanceLive(company,a)+upd('budget_revisions'),'55000'); // CAS alone is insufficient
 assert.equal(current(company,a),start);assert.equal(current(company,b),startB);
 // Real protected DML, including each child/approval target. The inserted
 // disposable rows are deleted, while baseline payload updates commit once.
 tx(fence([a])+tables.map((t,i)=>upd(t)+insert(t,row(t,uuid(700+i)))+del(t,uuid(700+i))).join('\n'),runtime);
 for(const t of tables)assert.equal(payload(t),'1');
 assert.equal(receiptCount(),1);assert.equal(current(company,a),start+1n);
 expect(upd('budget_revisions'),'55000'); // stale committed receipt is unusable
 // Both old and new rows must be scoped, including reparented lines/actions.
 expect(fence([a])+`UPDATE public.budget_revisions SET project_id=${quote(b)} WHERE id=${quote(ids.budget_revisions)};`,'55000');
 expect(fence([a])+`UPDATE public.budget_revision_lines SET budget_revision_id=${quote(extras.bBudget)} WHERE id=${quote(ids.budget_revision_lines)};`,'55000');
 expect(fence([a])+`UPDATE public.approval_actions SET approval_instance_id=${quote(extras.otherApproval)} WHERE id=${quote(ids.approval_actions)};`,'55000');
 expect(fence([a,b])+`UPDATE public.supplier_payment_allocations SET supplier_invoice_id=${quote(extras.bInvoice)} WHERE id=${quote(ids.supplier_payment_allocations)};`,'55000');
 expect(fence([a])+`UPDATE public.supplier_payment_allocations SET supplier_invoice_id=${quote(extras.foreignInvoice)} WHERE id=${quote(ids.supplier_payment_allocations)};`,'55000');
 expect(fence([a])+`UPDATE public.approval_instances SET entity_type='UNCLASSIFIED' WHERE id=${quote(ids.approval_instances)};`,'55000');
 expect(fence([a])+`INSERT INTO public.approval_instances(id,company_id,entity_type,entity_id) VALUES (${quote(uuid(799))},${quote(company)},'SUBCONTRACT_AGREEMENT',${quote(ids.subcontract_agreements)});`,'55000');
 // Subcontract agreement approval binds to VERSION identity, not agreement.
 tx(fence([a])+insert('approval_instances',row('approval_instances',uuid(799),{entity_type:'SUBCONTRACT_AGREEMENT',entity_id:ids.subcontract_agreement_versions})),runtime);
 assert.equal(payload('approval_instances',uuid(799)),'0');
 // Prior family allocations participate even when the latest revision does not
 // contain that Project. Full old/new union is required before the write.
 expect(fence([a,b])+upd('purchase_orders',extras.current),'55000');
 tx(fence([a,b,c])+upd('purchase_orders',extras.current),runtime);
 assert.equal(payload('purchase_orders',extras.current),'1');
 const newPo=uuid(800),newLine=uuid(801);
 const header=insert('purchase_orders',row('purchase_orders',newPo,{project_id:null,scope_kind:'CONSOLIDATED',po_number:'NEW'}));
 const line=insert('purchase_order_lines',row('purchase_order_lines',newLine,{purchase_order_id:newPo,allocation_company_id:company,allocation_project_id:b}));
 expect(fence([a,b])+header,'55000'); // deferred, no final scope
 expect(fence([a])+header+line,'55000'); // missing affected Project
 tx(fence([a,b])+header+line,runtime);
 assert.equal(payload('purchase_orders',newPo),'0');
 expect(fence([a,b])+del('purchase_order_lines',newLine),'55000'); // final line cannot silently erase scope
 const before=current(company,a),beforeB=current(company,b),receipts=receiptCount();
 expect(fence([a])+upd('budget_revisions')+upd('payments',extras.otherPayment),'55000');
 assert.equal(payload('budget_revisions'),'1');assert.equal(current(company,a),before);assert.equal(current(company,b),beforeB);assert.equal(receiptCount(),receipts);
 sql(begin+fence([a])+upd('budget_revisions')+'ROLLBACK;',runtime);
 assert.equal(payload('budget_revisions'),'1');assert.equal(current(company,a),before);assert.equal(receiptCount(),receipts);
 // One real stale Serializable transaction versus a winning fenced domain
 // effect. It cannot accept the old CAS; the loser has no domain effect.
 session=spawn(engine,args(runtime),{stdio:['pipe','pipe','pipe']});
 let stderr='';session.stderr.on('data',chunk=>stderr+=chunk);
 const lines=createInterface({input:session.stdout});
 const closed=new Promise((resolve,reject)=>{session.once('error',reject);session.once('close',resolve);});
 const observed=new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error('XP_BUDGET_GUARD_SNAPSHOT_TIMEOUT')),10000);
  lines.on('line',l=>{if(l===String(before)){clearTimeout(timer);resolve();}});
  session.once('close',()=>{clearTimeout(timer);reject(Error('XP_BUDGET_GUARD_SNAPSHOT_CLOSED'));});
 });
 session.stdin.write(begin+rd(company,a)+'\n');await observed;
 tx(fence([a])+upd('budget_revisions'),runtime);
 session.stdin.end(advance(company,a,before)+open(company,[a])+upd('budget_revisions')+'COMMIT;\n');
 let timer;try{assert.notEqual(await Promise.race([closed,new Promise((_,rej)=>{timer=setTimeout(()=>rej(Error('XP_BUDGET_GUARD_RACE_TIMEOUT')),10000);})]),0);}
 finally{clearTimeout(timer);}
 assert.match(stderr,/ 40001:/);session=undefined;lines.close();
 assert.equal(payload('budget_revisions'),'2');assert.equal(current(company,a),before+1n);
 assert.equal(receiptCount(),receipts+1);assert.equal(current(foreign,other),0n);
}finally{
 if(session)session.kill();
 if(id&&/^[a-f0-9]{12,64}$/.test(id)){owns();run(['rm','-f',id]);}
}
console.log(JSON.stringify({status:'XP_BUDGET_WRITER_GUARD_NATIVE_PASS',postgres:'17.11',guardBlob:blob(guard),guardedTables:tables.length,
 rawDenials:tables.length*4,representativeSchema:true,allWriterAdmission:false,completeBudgetAvailability:false,
 retainedDataTouched:false,productionAuthorized:false,disposableContainerRemoved:true}));
