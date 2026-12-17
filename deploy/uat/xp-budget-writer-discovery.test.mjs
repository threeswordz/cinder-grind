import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,writeFileSync,mkdirSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {execFileSync} from 'node:child_process';
import {gitBlob} from './xp-budget-writer-inventory.mjs';
import {detectXpBudgetWriterSignals as detect,discoverXpBudgetWriterCandidates as scan,readXpBudgetTrackedTree as tracked} from './xp-budget-writer-discovery.mjs';
const ref='a'.repeat(40);
const entry=(path,source)=>({path,mode:'100644',type:'blob',blob:gitBlob(Buffer.from(source)),source});
const scanEntries=entries=>scan(ref,entries,e=>Buffer.from(e.source));
test('direct Prisma changes and shared approval calls are both candidates',()=>{
 const found=detect("await tx.purchaseOrder\n .updateMany({}); await tx['budgetRevisionLine'].delete({}); await this.approvals.approve(id);");
 assert.deepEqual(found.directModels,['budgetRevisionLine','purchaseOrder']);
 assert.ok(found.signals.includes('DIRECT_MODEL_MUTATION'));
 assert.ok(found.signals.includes('SHARED_APPROVAL_CALL'));
 assert.deepEqual(detect("tx.approvalInstance?.update({})").directModels,['approvalInstance']);
 assert.deepEqual(detect("db.purchaseOrderLine.createManyAndReturn({})").directModels,['purchaseOrderLine']);
});
test('client invoice header and line writes are direct candidates, not merely shared approval calls',()=>{
 assert.deepEqual(detect('tx.clientInvoice.update({}); tx.clientInvoiceItem.createMany({});').directModels,['clientInvoice','clientInvoiceItem']);
 assert.ok(detect('UPDATE public.client_invoice_items SET amount=0').signals.includes('POSSIBLE_SQL_MUTATION_OR_DDL'));
});
test('raw SQL, historical DDL, generic execution and nested mutations are distinct signals',()=>{
 assert.ok(detect('UPDATE public.approval_instances SET approval_state=1').signals.includes('POSSIBLE_SQL_MUTATION_OR_DDL'));
 assert.ok(detect('ALTER TABLE public.budget_revision_lines ADD COLUMN x int').signals.includes('POSSIBLE_SQL_MUTATION_OR_DDL'));
 assert.ok(detect('await tx.$queryRawUnsafe(dynamicSql)').signals.includes('RAW_EXECUTION_CHANNEL'));
 assert.ok(detect('await tx.$queryRaw`SELECT 1`').signals.includes('RAW_EXECUTION_CHANNEL'));
 assert.ok(detect('const x={purchaseOrder:{update:{data}}};').signals.includes('MODEL_REFERENCE_WITH_MUTATION'));
 assert.deepEqual(detect('const amount = 20;').signals,[]);
});
test('report distinguishes test paths, SQL and runtime candidates, never claims admission',()=>{
 const rows=[entry('apps/api/src/approval/approval.service.ts','tx.approvalInstance.update({})'),
 entry('apps/api/prisma/migrations/20261216/migration.sql','UPDATE public.purchase_orders SET id=id'),
 entry('apps/api/src/approval/approval.spec.ts','tx.approvalInstance.create({})'),
 entry('apps/api/src/health/health.ts','const ok=true'),entry('README.md','UPDATE public.purchase_orders')];
 const r=scanEntries(rows);
 assert.equal(r.treeEntries,5);assert.equal(r.sourceFilesScanned,4);assert.equal(r.excludedNonSource,1);
 assert.equal(r.candidateCount,3);assert.deepEqual(r.candidates.map(x=>x.kind),['DDL_OR_SQL','SOURCE_OR_SCRIPT','TEST_OR_FIXTURE']);
 assert.equal(r.coverageComplete,false);assert.equal(r.runtimeAdmission,false);
});
test('malformed or incomplete inputs fail closed rather than reporting a partial match',()=>{
 const e=entry('apps/api/src/x.ts','tx.purchaseOrder.update({})');
 for(const rows of [[e,e],[{...e,path:'../x.ts'}],[{...e,blob:'b'.repeat(40)}],[{...e,type:'commit'}],[{...e,mode:'120000'}],[]]){
  assert.throws(()=>scanEntries(rows),/HOLD/);
 }
 assert.throws(()=>scan(ref,[e],()=>undefined),/HOLD/);
 assert.throws(()=>scan(ref,[{...e,blob:gitBlob(Buffer.from([0xff]))}],()=>Buffer.from([0xff])),/HOLD/);
});
test('real Git tree is pinned to exact commit and ignores dirty-file substitution',()=>{
 const cwd=mkdtempSync(join(tmpdir(),'xp-budget-discovery-'));
 const git=(...args)=>execFileSync('git',args,{cwd,stdio:['ignore','pipe','ignore']}).toString().trim();
 try{
  git('init','-q');git('config','user.name','XP synthetic');git('config','user.email','xp-fixture@example.invalid');
  const p=join(cwd,'apps/api/src/approval/approval.service.ts');
  mkdirSync(dirname(p),{recursive:true});writeFileSync(p,'tx.approvalInstance.update({})');
  git('add','.');git('commit','-qm','fixture');
  const commit=git('rev-parse','HEAD');
  writeFileSync(p,'const harmless = true;');
  const r=tracked(commit,cwd);assert.equal(r.candidateCount,1);assert.equal(r.sourceFilesScanned,1);
  assert.equal(r.candidates[0].blob,git('rev-parse',commit+':apps/api/src/approval/approval.service.ts'));
  assert.throws(()=>tracked('HEAD',cwd),/HOLD/);
  symlinkSync('approval.service.ts',join(dirname(p),'linked.ts'));
  git('add','.');git('commit','-qm','symlink');
  assert.throws(()=>tracked(git('rev-parse','HEAD'),cwd),/HOLD/);
 }finally{rmSync(cwd,{recursive:true,force:true});}
});
