// Fresh owned hosted PG17.11 only. Actual canonical writers -> actual Nest
// accounting readers, without registering any new operational route/provider.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export function fixtureTarget(env) {
  const identity=env.ERP_PG_EXPECTED_ID;
  assert.ok(env.NODE_ENV==='test' && env.GITHUB_ACTIONS==='true' && env.RUNNER_ENVIRONMENT==='github-hosted' && env.ACC_EXPANSION_NATIVE_TEST==='YES', 'ACC_R15_DISPOSABLE_HOST_REQUIRED');
  assert.ok(typeof identity==='string' && /^[a-f0-9]{32}$/.test(identity), 'ACC_R15_IDENTITY_REQUIRED');
  const db='erp_acc_expansion_'+identity;
  assert.equal(env.ERP_PG_EXPECTED_DB,db,'ACC_R15_DATABASE_REQUIRED');
  assert.ok(env.DATABASE_URL && env.DATABASE_URL===env.ACC_EXPANSION_FIXTURE_DATABASE_URL && !env.DIRECT_URL && !env.XP_MIGRATION_DATABASE_URL,'ACC_R15_URL_PIN_REQUIRED');
  let u;
  try { u=new URL(env.DATABASE_URL); } catch { throw Error('ACC_R15_URL_INVALID'); }
  assert.ok(u.protocol==='postgresql:' && u.hostname==='127.0.0.1' && u.port==='55432' && u.username==='erp_ci' && /^[a-f0-9]{48}$/.test(u.password) && u.pathname==='/'+db && u.search==='?schema=public' && !u.hash,'ACC_R15_URL_INVALID');
  return {identity,db};
}

export async function assertFresh(db,target) {
  const rows=await db.$queryRaw`SELECT current_database() AS db, current_user AS role,
    (current_user=session_user) AS "sameRole", host(inet_server_addr()) AS address, inet_server_port() AS port,
    current_setting('erp_ci.identity',true) AS identity, current_setting('server_version_num') AS version,
    current_setting('session_replication_role') AS replication,
    pg_has_role(session_user,d.datdba,'MEMBER') AS owner,
    EXISTS(SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.user_roles'::regclass
      AND t.tgname='xp_authority_runtime_guard' AND NOT t.tgisinternal AND t.tgenabled IN ('O','A')
      AND t.tgfoid='public.xp_authority_runtime_guard()'::regprocedure) AS "guardEnabled",
    (SELECT count(*)::int FROM public.companies) AS companies,
    (SELECT count(*)::int FROM public.users) AS users,
    (SELECT count(*)::int FROM public.supplier_invoices) AS invoices,
    (SELECT count(*)::int FROM public.equipment_asset_register_versions) AS versions,
    (SELECT count(*)::int FROM public.gl_journals) AS journals
    FROM pg_database d WHERE d.datname=current_database()`;
  assert.deepEqual(rows,[{db:target.db,role:'erp_ci',sameRole:true,address:'127.0.0.1',port:55432,identity:target.identity,version:'170011',replication:'origin',owner:true,guardEnabled:true,companies:0,users:0,invoices:0,versions:0,journals:0}], 'ACC_R15_FRESH_OWNED_DATABASE_REQUIRED');
}

export async function run() {
  const target=fixtureTarget(process.env); // Before dependencies, connections, or writes.
  const require=createRequire(new URL('../../apps/api/package.json',import.meta.url));
  require('reflect-metadata');
  const {NestFactory}=require('@nestjs/core');
  const {Prisma}=require('@prisma/client');
  const {PrismaService}=require('./dist/prisma/prisma.service.js');
  const {AppModule}=require('./dist/app.module.js');
  const {SessionService}=require('./dist/auth/session.service.js');
  const {FinanceService}=require('./dist/finance/finance.service.js');
  const {PaymentService}=require('./dist/finance/payment.service.js');
  const {EquipmentService}=require('./dist/equipment/equipment.service.js');
  const {EquipmentAssetRegisterService}=require('./dist/equipment/equipment-asset-register.service.js');
  const {ApAccountingReadService}=require('./dist/accounting/ap-accounting-read.service.js');
  const {AssetAccountingReadService}=require('./dist/accounting/asset-accounting-read.service.js');
  const {accountingReadTransaction}=require('./dist/accounting/acc02-canonical-read-adapter.js');
  const probe=new PrismaService();
  try { await assertFresh(probe,target); } finally { await probe.$disconnect(); }
  const app=await NestFactory.createApplicationContext(AppModule,{logger:false,abortOnError:false});
  let heldApi;
  try {
    const db=app.get(PrismaService),sessions=app.get(SessionService),finance=app.get(FinanceService),equipment=app.get(EquipmentService),register=app.get(EquipmentAssetRegisterService);
    const ap=app.get(ApAccountingReadService),asset=app.get(AssetAccountingReadService);
    await assertFresh(db,target);
    console.log('ACC_R15_OWNED_PG_IDENTITY_PASS');
    const company=await db.company.create({data:{companyCode:'SYN_ACC_R15',companyName:'Synthetic accounting source fixture'}});
    const foreign=await db.company.create({data:{companyCode:'SYN_ACC_R15_F',companyName:'Synthetic foreign Company'}});
    async function project(c,code) {
      const customer=await db.customer.create({data:{companyId:c.id,customerCode:code,customerName:'Synthetic customer'}});
      return db.project.create({data:{companyId:c.id,customerId:customer.id,projectCode:code,projectName:'Synthetic project',contractValue:'1000.00',plannedStartDate:new Date('2026-01-01'),plannedCompletionDate:new Date('2027-12-31')}});
    }
    const a=await project(company,'A'),b=await project(company,'B'),f=await project(foreign,'F');
    const apView='finance.supplier_invoice.view',assetView='equipment.equipment.view';
    async function actor(c,label,roleCode,codes,projects) {
      const employee=await db.employee.create({data:{companyId:c.id,employeeCode:label,employeeName:'Synthetic '+label}});
      const user=await db.user.create({data:{companyId:c.id,employeeId:employee.id,email:label+'@example.invalid',displayName:label,passwordHash:'synthetic-not-a-login'}});
      const role=await db.role.upsert({where:{companyId_roleCode:{companyId:c.id,roleCode}},update:{},create:{companyId:c.id,roleCode,roleName:roleCode}});
      for (const permissionCode of codes) {
        const permission=await db.permission.findUniqueOrThrow({where:{permissionCode}});
        await db.rolePermission.createMany({data:[{roleId:role.id,permissionId:permission.id}],skipDuplicates:true});
      }
      await db.userRole.create({data:{companyId:c.id,userId:user.id,roleId:role.id}});
      await db.projectMember.createMany({data:projects.map(p=>({projectId:p.id,employeeId:employee.id,projectRole:roleCode}))});
      const issued=await sessions.create(user),auth=await sessions.resolve(issued.sessionToken);
      assert.ok(auth);
      return {user,role,auth,credentials:{sessionToken:issued.sessionToken,csrfToken:issued.csrfToken}};
    }
    const maker=await actor(company,'maker','FINANCE_OFFICER',[apView,'finance.supplier_invoice.create','finance.supplier_invoice.submit'],[a]);
    const checker=await actor(company,'checker','FINANCE_MANAGER',[apView,assetView,'finance.supplier_invoice.approve'],[a]);
    const outsider=await actor(company,'outside','FINANCE_MANAGER',[apView,assetView],[b]);
    const foreignReader=await actor(foreign,'foreign','FINANCE_MANAGER',[apView,assetView],[f]);
    const jai=await actor(company,'jai','PROCUREMENT_OFFICER',[assetView,'equipment.equipment.manage'],[a]);
    const workflow=await db.approvalWorkflow.create({data:{companyId:company.id,workflowCode:'SYN_AP',workflowName:'Synthetic one-step invoice approval',entityType:'SUPPLIER_INVOICE'}});
    const step=await db.approvalStep.create({data:{approvalWorkflowId:workflow.id,stepNo:1,stepName:'Synthetic checker',requiredApprovals:1}});
    await db.approvalStepRole.create({data:{approvalStepId:step.id,roleId:checker.role.id}});
    const supplier=await db.supplier.create({data:{companyId:company.id,supplierCode:'SYN_AP',supplierName:'Synthetic supplier'}});
    const amount='90071992547409.93';
    const invoice=await finance.createInvoice({auth:maker.auth},a.id,{supplierId:supplier.id,supplierReference:'SYN-R15',invoiceDate:new Date('2026-01-01'),createKey:randomUUID(),lines:[{description:'Synthetic unlinked source; no matching claim',amount:new Prisma.Decimal(amount)}]});
    const draft=await ap.readWithApprovalActions(checker.auth,a.id,invoice.id);
    assert.equal(draft.current.invoiceTotal,amount);
    assert.equal(draft.sourceAudit.invoiceState,'DRAFT');
    assert.equal(draft.approvalActionEvidence.status,'HOLD_MISSING_APPROVAL_SOURCE');
    await finance.submit({auth:maker.auth},invoice.id,workflow.workflowCode,randomUUID());
    const submitted=await ap.readWithApprovalActions(checker.auth,a.id,invoice.id);
    assert.equal(submitted.approvalActionEvidence.status,'NOT_APPROVED');
    await assert.rejects(ap.recheckWithApprovalActions(checker.auth,a.id,invoice.id,draft),/ACC_EXPANSION_EVIDENCE_CHANGED/);
    const approvalKey=randomUUID(),privateComment='Synthetic approval comment not for accounting evidence';
    await finance.approve({auth:checker.auth},invoice.id,approvalKey,privateComment);
    const approved=await ap.readWithApprovalActions(checker.auth,a.id,invoice.id);
    const header=await db.supplierInvoice.findUniqueOrThrow({where:{id:invoice.id}});
    const actions=await db.approvalAction.findMany({where:{approvalInstanceId:header.approvalInstanceId}});
    assert.equal(actions.length,1); assert.equal(actions[0].actionByUserId,checker.user.id);
    assert.equal(approved.current.invoiceTotal,amount); assert.equal(approved.sourceAudit.status,'SOURCE_RECORDED');
    assert.equal(approved.approvalActionEvidence.status,'TERMINAL_STEP_ACTOR_CORROBORATED');
    assert.equal(approved.approvalActionEvidence.terminalStepActorActionId,actions[0].id);
    assert.equal(approved.approvalActionEvidence.finalActionUniquelyIdentified,false);
    assert.equal(approved.matchApproved,false); assert.equal(approved.liabilityRecognized,false); assert.equal(approved.journalPosted,false);
    assert.ok(!JSON.stringify(approved).includes(privateComment));
    await assert.rejects(ap.recheckWithApprovalActions(checker.auth,a.id,invoice.id,submitted),/ACC_EXPANSION_EVIDENCE_CHANGED/);
    await finance.approve({auth:checker.auth},invoice.id,approvalKey,privateComment);
    assert.deepEqual(await ap.recheckWithApprovalActions(checker.auth,a.id,invoice.id,approved),approved);
    console.log('ACC_R15_AP_CANONICAL_SOURCE_READ_PASS');
    const type=await equipment.createType({auth:jai.auth},{equipmentTypeCode:'SYN_T',equipmentTypeName:'Synthetic tool'});
    const tool=await equipment.createEquipment({auth:jai.auth},{equipmentTypeId:type.id,equipmentCode:'CG00001',equipmentName:'Synthetic equipment',operationalStatus:'AVAILABLE'});
    await equipment.assign({auth:jai.auth},tool.id,{projectId:a.id,assignedFrom:new Date('2026-01-01')});
    const initial={expectedVersionId:null,purchaseDate:'2026-01-01',acquisitionValueTHB:'90071992547409.91',evidenceReference:'Synthetic register reference; no invoice link',recordedBaseLocation:null,reason:'Synthetic initial register version'};
    const first=await register.set({auth:jai.auth},tool.id,initial);
    const original=await asset.readWithSourceAudit(checker.auth,tool.id);
    assert.equal(original.current.id,first.id); assert.equal(original.current.acquisitionValueTHB,initial.acquisitionValueTHB);
    assert.equal(original.sourceAudit.status,'SOURCE_RECORDED');
    const second=await register.set({auth:jai.auth},tool.id,{...initial,expectedVersionId:first.id,acquisitionValueTHB:null,reason:'Synthetic unknown value correction'});
    const corrected=await asset.readWithSourceAudit(checker.auth,tool.id);
    assert.equal(corrected.current.id,second.id); assert.equal(corrected.current.acquisitionValueTHB,null);
    assert.deepEqual(corrected.history.map(v=>v.id),[first.id,second.id]);
    assert.deepEqual(corrected.sourceAudit.versionAuditPins.map(v=>v.versionId),[first.id,second.id]);
    assert.ok(corrected.sourceAudit.versionAuditPins.every(v=>v.audit?.actorUserId===jai.user.id));
    assert.equal(corrected.invoiceVerified,false); assert.equal(corrected.depreciationCalculated,false); assert.equal(corrected.journalPosted,false);
    await assert.rejects(asset.recheckWithSourceAudit(checker.auth,tool.id,original),/ACC_EXPANSION_EVIDENCE_CHANGED/);
    assert.deepEqual(await asset.recheckWithSourceAudit(checker.auth,tool.id,corrected),corrected);
    console.log('ACC_R15_ASSET_CANONICAL_SOURCE_READ_PASS');
    const census=async()=>({invoice:await db.supplierInvoice.findUniqueOrThrow({where:{id:invoice.id},include:{items:true}}),actions:await db.approvalAction.findMany({where:{approvalInstanceId:header.approvalInstanceId},orderBy:{id:'asc'}}),audit:await db.auditLog.findMany({where:{companyId:company.id},orderBy:{id:'asc'}}),versions:await db.$queryRaw`SELECT id,version,acquisition_value_thb::text AS amount FROM equipment_asset_register_versions WHERE equipment_id=${tool.id}::uuid ORDER BY version`,journals:await db.glJournal.count(),drafts:await db.glJournalDraft.count(),payments:await db.payment.count(),allocations:await db.supplierPaymentAllocation.count(),stock:await db.stockTransaction.count()});
    const before=await census();
    assert.equal(before.journals,0); assert.equal(before.drafts,0); assert.equal(before.payments,0); assert.equal(before.allocations,0); assert.equal(before.stock,0);
    assert.deepEqual(await ap.readWithApprovalActions(checker.auth,a.id,invoice.id),approved);
    assert.deepEqual(await asset.readWithSourceAudit(checker.auth,tool.id),corrected);
    const denied=code=>error=>error?.getResponse?.()?.code===code;
    await assert.rejects(ap.readWithApprovalActions(outsider.auth,a.id,invoice.id),denied('PROJECT_ACCESS_DENIED'));
    await assert.rejects(asset.readWithSourceAudit(outsider.auth,tool.id),denied('PROJECT_ACCESS_DENIED'));
    await assert.rejects(ap.readWithApprovalActions(foreignReader.auth,f.id,invoice.id),/ACC02_CANONICAL_SOURCE_INVALID/);
    await assert.rejects(asset.readWithSourceAudit(foreignReader.auth,tool.id),/ACC06_CANONICAL_SOURCE_INVALID/);
    await sessions.revoke(checker.auth);
    await assert.rejects(ap.readWithApprovalActions(checker.auth,a.id,invoice.id),/ACC_EXPANSION_READ_DENIED/);
    await assert.rejects(asset.readWithSourceAudit(checker.auth,tool.id),/ACC_EXPANSION_READ_DENIED/);
    // Exercise the actual PostgreSQL guard. Unexpected success is rolled back
    // by the explicit throw and cannot be counted as a positive result.
    await assert.rejects(accountingReadTransaction(db,async tx=>{
      await tx.$executeRaw`UPDATE supplier_invoices SET supplier_reference=supplier_reference WHERE id=${invoice.id}::uuid`;
      throw Error('ACC_R15_READ_ONLY_WRITE_UNEXPECTEDLY_SUCCEEDED');
    }),error=>error?.meta?.code==='25006' || /cannot execute UPDATE in a read-only transaction/i.test(String(error?.message)));
    assert.deepEqual(await census(),before);
    console.log('ACC_R15_READ_ONLY_SCOPE_REVOCATION_PASS');
    // R16: an otherwise scoped extra APPROVE audit row with a foreign actor
    // must never expose that actor ID or corroborate approval. This is an
    // offline-owner malformed synthetic source, not a normal writer path.
    // No mutation of the existing immutable receipts or operational source.
    await db.auditLog.create({data:{companyId:company.id,entityType:'SUPPLIER_INVOICE',entityId:invoice.id,action:'APPROVE',actorUserId:foreignReader.user.id}});
    const malformedBefore=await census();
    await assert.rejects(ap.readWithSourceAudit(maker.auth,a.id,invoice.id),/ACC_SOURCE_AUDIT_INVALID/);
    await assert.rejects(ap.readWithApprovalActions(maker.auth,a.id,invoice.id),/ACC_SOURCE_AUDIT_INVALID/);
    assert.equal((await ap.read(maker.auth,a.id,invoice.id)).current.invoiceTotal,amount);
    assert.deepEqual(await census(),malformedBefore);
    console.log('ACC_R16_FOREIGN_AUDIT_ACTOR_DENIAL_PASS');
    // Focused native exercise of concurrent split allocation through the
    // canonical Payment writer (not the disposable GL service). Existing
    // read-only checks above completed before creating these liabilities.
    const payments=app.get(PaymentService);
    const {OperationalGlPostingService}=require('./dist/accounting/operational-gl-posting.service.js');
    const {OPERATIONAL_GL_PREVIEW,OPERATIONAL_GL_POST,PAYMENT_POSTING_SOURCE,paymentPolicyEvidenceReference}=require('./dist/accounting/operational-gl-policy.js');
    const {OperationalGlRuleService,OperationalGlProtectedWriter,GL_RULE_PREPARE,GL_RULE_REVIEW,GL_RULE_APPROVE}=require('./dist/accounting/operational-gl-persistence.js');
    const {ProjectAccessService}=require('./dist/projects/project-access.service.js');
    const {OperationalPaymentHandoffService,OPERATIONAL_PAYMENT_HANDOFF_VIEW}=require('./dist/accounting/operational-payment-handoff.service.js');
    const {OPERATIONAL_TAX_REVIEW}=require('./dist/accounting/acc05-synthetic-tax-source.js');
    const {OPERATIONAL_ASSET_REVIEW}=require('./dist/accounting/acc06-canonical-read-adapter.js');
    const {OPERATIONAL_PAYROLL_REVIEW}=require('./dist/accounting/operational-financial-review.service.js');
    const {OPERATIONAL_CLOSE_REVIEW}=require('./dist/accounting/operational-close-review.js');
    const {INVOICE_RULE_PREPARE,INVOICE_RULE_REVIEW,INVOICE_RULE_APPROVE,INVOICE_VALIDATE}=require('./dist/accounting/operational-invoice-rule.js');
    // Disposable isolated DB only: never seed real permission or posting grants.
    for(const permissionCode of [OPERATIONAL_GL_PREVIEW,OPERATIONAL_GL_POST,GL_RULE_PREPARE,GL_RULE_REVIEW,GL_RULE_APPROVE,OPERATIONAL_PAYMENT_HANDOFF_VIEW,OPERATIONAL_TAX_REVIEW,OPERATIONAL_ASSET_REVIEW,OPERATIONAL_PAYROLL_REVIEW,OPERATIONAL_CLOSE_REVIEW,INVOICE_RULE_PREPARE,INVOICE_RULE_REVIEW,INVOICE_RULE_APPROVE,INVOICE_VALIDATE])
      await db.permission.create({data:{permissionCode,moduleCode:'SYNTHETIC_ACCOUNTING'}});
    const splitMaker=await actor(company,'splitmaker','SYN_SPLIT_MAKER',[
      apView,'finance.supplier_invoice.create','finance.supplier_invoice.submit',
      'finance.payment.view','finance.payment.create','finance.payment.edit','finance.payment.submit','finance.ap.view','finance.ar.view','finance.client_invoice.view','finance.client_invoice.create','finance.client_invoice.submit',OPERATIONAL_GL_PREVIEW,OPERATIONAL_GL_POST,GL_RULE_PREPARE,GL_RULE_REVIEW,GL_RULE_APPROVE,INVOICE_RULE_PREPARE,INVOICE_RULE_REVIEW,INVOICE_RULE_APPROVE,INVOICE_VALIDATE,OPERATIONAL_TAX_REVIEW,
    ],[a]);
    const splitChecker=await actor(company,'splitchecker','FINANCE_MANAGER',[
      'finance.payment.view','finance.payment.approve','finance.ap.view','finance.ar.view','finance.client_invoice.view','finance.client_invoice.approve',GL_RULE_REVIEW,GL_RULE_APPROVE,INVOICE_RULE_REVIEW,INVOICE_RULE_APPROVE,OPERATIONAL_TAX_REVIEW,
    ],[a]);
    const payWorkflow=await db.approvalWorkflow.create({data:{companyId:company.id,workflowCode:'SYN_SPLIT_PAY',workflowName:'Synthetic split approval',entityType:'PAYMENT'}});
    const payStep=await db.approvalStep.create({data:{approvalWorkflowId:payWorkflow.id,stepNo:1,stepName:'Synthetic checker',requiredApprovals:1}});
    await db.approvalStepRole.create({data:{approvalStepId:payStep.id,roleId:splitChecker.role.id}});
    const ids=[];
    for(let i=0;i<2;i++){
      const row=await finance.createInvoice({auth:splitMaker.auth},a.id,{
        supplierId:supplier.id,supplierReference:'SYN-SPLIT-'+i,invoiceDate:new Date('2026-01-02'),createKey:randomUUID(),
        lines:[{description:'Synthetic split liability',amount:new Prisma.Decimal('20.00')}],
      });
      await finance.submit({auth:splitMaker.auth},row.id,workflow.workflowCode,randomUUID());
      await finance.approve({auth:splitChecker.auth},row.id,randomUUID(),'Synthetic split source');
      ids.push(row.id);
    }
    const targets=ids.sort().map(targetId=>({targetType:'SUPPLIER_INVOICE',targetId,amount:'12.00'}));
    const input={direction:'OUTBOUND',supplierId:supplier.id,paymentDate:new Date('2026-01-02'),amount:new Prisma.Decimal('24.00')};
    const cmds=[{...input,createKey:randomUUID()},{...input,createKey:randomUUID()}];
    const send=(cmd,rows=targets,auth=splitMaker.auth,projectId=a.id)=>payments.createAllocatedSplit({auth},projectId,cmd,rows);
    const results=await Promise.allSettled([send(cmds[0]),send(cmds[1],[...targets].reverse())]);
    const winnerIndex=results.findIndex(r=>r.status==='fulfilled');
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    const winner=results[winnerIndex].value, loser=cmds[1-winnerIndex];
    assert.equal(winner.state,'DRAFT'); assert.equal(winner.supplierAllocations.length,2);
    assert.equal(await db.payment.count({where:{companyId:company.id}}),1);
    assert.equal(await db.supplierPaymentAllocation.count({where:{supplierInvoiceId:{in:ids}}}),2);
    assert.equal(await db.auditLog.count({where:{companyId:company.id,entityType:'PAYMENT',action:{in:['CREATE_DRAFT','ADD_ALLOCATION']}}}),3);
    assert.equal((await send(cmds[winnerIndex],[...targets].reverse())).id,winner.id);
    await assert.rejects(send(loser),denied('PAYMENT_TARGET_OUTSTANDING_EXCEEDED'));
    await assert.rejects(send(cmds[winnerIndex],targets,splitMaker.auth,b.id),denied('PROJECT_ACCESS_DENIED'));
    await assert.rejects(send(cmds[winnerIndex],targets,{...splitMaker.auth,permissions:splitMaker.auth.permissions.filter(p=>p!=='finance.payment.edit')}),denied('PERMISSION_DENIED'));
    assert.equal(await db.payment.count({where:{companyId:company.id}}),1);
    await payments.submit({auth:splitMaker.auth},winner.id,payWorkflow.workflowCode,randomUUID());
    await payments.approve({auth:splitChecker.auth},winner.id,randomUUID(),'Synthetic reviewed split');
    const balances=(await finance.accountsPayable(splitChecker.auth,a.id)).filter(r=>ids.includes(r.id));
    assert.equal(balances.length,2);
    for(const row of balances){assert.equal(row.allocatedAmount.toFixed(2),'12.00');assert.equal(row.outstandingAmount.toFixed(2),'8.00');}
    assert.equal(await db.glJournal.count(),0);
    console.log('ACC04_SPLIT_ALLOCATION_CONCURRENCY_NATIVE_PASS');
    // Actual canonical GL journal writer, explicit test policy, source Payment
    // maker/checker approval and unmounted operational service (no real grants).
    const postActor=await actor(company,'glposter','SYN_GL_POSTER',['finance.payment.view','finance.ap.view','finance.ar.view',OPERATIONAL_GL_PREVIEW,OPERATIONAL_GL_POST],[a]);
    const readActor=await actor(company,'glreader','SYN_GL_READER',['finance.payment.view','finance.ap.view','finance.ar.view',OPERATIONAL_GL_PREVIEW,OPERATIONAL_PAYMENT_HANDOFF_VIEW],[a]);
    const wrongProject=await actor(company,'gloutside','SYN_GL_OUTSIDE',['finance.payment.view','finance.ap.view','finance.ar.view',OPERATIONAL_GL_PREVIEW,OPERATIONAL_GL_POST,OPERATIONAL_PAYMENT_HANDOFF_VIEW],[b]);
    const debit=await db.glAccount.create({data:{companyId:company.id,code:'SYN-AP',name:'Disposable AP',accountType:'LIABILITY'}});
    const credit=await db.glAccount.create({data:{companyId:company.id,code:'SYN-CASH',name:'Disposable cash mapping',accountType:'ASSET'}});
    const period=await db.glPeriod.create({data:{companyId:company.id,startDate:new Date('2026-01-01'),endDate:new Date('2026-01-31')}});
    const proposal={direction:'OUTBOUND',revisionId:randomUUID(),ruleCode:'SYN_PAYMENT_POLICY',version:1,
      effectiveFrom:'2026-01-01',effectiveThrough:'2026-01-31',debitAccountId:debit.id,creditAccountId:credit.id};
    const selection={companyId:company.id,projectId:a.id,paymentId:winner.id,direction:'OUTBOUND'};
    const rules=new OperationalGlRuleService(db,app.get(ProjectAccessService));
    const writer=new OperationalGlProtectedWriter();
    const configured=new OperationalGlPostingService(db,app.get(ProjectAccessService),writer);
    // Admit only the isolated HTTP composition, never AppModule. Requests
    // use actual disposable sessions, guard chain and the protected SQL path.
    const {OperationalAccountingHeldModule}=require('./dist/accounting/operational-accounting-held.module.js');
    heldApi=await NestFactory.create(OperationalAccountingHeldModule,{logger:false,abortOnError:false});
    await heldApi.listen(0,'127.0.0.1');
    const base='http://127.0.0.1:'+heldApi.getHttpServer().address().port+'/accounting/operational/';
    const wireScope={companyId:company.id,projectId:a.id};
    async function wire(path,actor,body,status=200,headers={}){
      const response=await fetch(base+path,{method:'POST',headers:{'content-type':'application/json',
        ...(actor?{cookie:'erp_session='+actor.credentials.sessionToken,'x-csrf-token':actor.credentials.csrfToken}:{}),...headers},
        body:JSON.stringify(body)});
      const result=await response.json();
      assert.equal(response.status,status,JSON.stringify({path,status:response.status,code:result.code??result.message??null}));
      if(status===200){assert.equal(response.headers.get('cache-control'),'private, no-store');return result.data;}
      assert.equal(Object.hasOwn(result,'data'),false);
      return result;
    }
    await wire('rules/prepare',null,{scope:wireScope,proposal},401);
    await wire('rules/prepare',splitMaker,{scope:wireScope,proposal},403,{'x-csrf-token':'x'.repeat(43)});
    await wire('rules/prepare',splitMaker,{scope:wireScope,proposal,sessionToken:'untrusted'},422);
    await wire('rules/prepare',splitMaker,{scope:{...wireScope,companyId:foreign.id},proposal},403);
    await wire('rules/prepare',splitMaker,{scope:{...wireScope,projectId:b.id},proposal},403);

    await assert.rejects(configured.preview(postActor.auth,selection,postActor.credentials),/OPERATIONAL_GL_WRITER_HOLD/);
    const prepared=await wire('rules/prepare',splitMaker,{scope:wireScope,proposal});
    assert.equal(prepared.state,'PREPARED');
    assert.deepEqual(await rules.prepare(splitMaker.auth,splitMaker.credentials,a.id,proposal),prepared);
    await assert.rejects(rules.prepare(splitMaker.auth,splitMaker.credentials,a.id,{...proposal,creditAccountId:randomUUID()}),/OPERATIONAL_GL_WRITER_HOLD/);
    const queueQuery={state:'PREPARED',afterId:null,limit:1};
    const initialQueue=await wire('rules/list',splitChecker,{scope:wireScope,query:queueQuery});
    assert.equal(initialQueue.rows.length,1);
    assert.equal(initialQueue.rows[0].revisionId,proposal.revisionId);
    assert.equal(initialQueue.rows[0].proposalPin,prepared.proposalPin);
    assert.equal(initialQueue.nextCursor,null);
    await assert.rejects(rules.list(postActor.auth,postActor.credentials,a.id,queueQuery),/OPERATIONAL_GL_WRITER_HOLD/);
    await assert.rejects(rules.list(splitChecker.auth,splitMaker.credentials,a.id,queueQuery),/OPERATIONAL_GL_WRITER_HOLD/);
    await assert.rejects(rules.list(splitChecker.auth,splitChecker.credentials,b.id,queueQuery),denied('PROJECT_ACCESS_DENIED'));
    const review=await wire('rules/review',splitChecker,{scope:wireScope,revisionId:proposal.revisionId});
    assert.equal(review.proposalPin,prepared.proposalPin);assert.equal(review.debitAccountId,debit.id);
    await assert.rejects(rules.approve(splitMaker.auth,splitMaker.credentials,a.id,proposal.revisionId,prepared.proposalPin,'Disposable self-check'),/OPERATIONAL_GL_WRITER_HOLD/);
    await assert.rejects(rules.approve(splitChecker.auth,splitChecker.credentials,a.id,proposal.revisionId,'0'.repeat(64),'Disposable stale check'),/OPERATIONAL_GL_WRITER_HOLD/);
    await assert.rejects(rules.approve(splitChecker.auth,splitMaker.credentials,a.id,proposal.revisionId,prepared.proposalPin,'Disposable forged session'),/OPERATIONAL_GL_WRITER_HOLD/);
    await assert.rejects(configured.preview(postActor.auth,selection,postActor.credentials),/OPERATIONAL_GL_WRITER_HOLD/);
    const forged={id:proposal.revisionId,companyId:company.id,ruleCode:proposal.ruleCode,version:1,sourceType:PAYMENT_POSTING_SOURCE,evidenceReference:'OPERATIONAL_GL_POLICY_V1:'+'0'.repeat(64)};
    await assert.rejects(db.glRuleRevision.create({data:forged}),/OPERATIONAL_GL_WRITER_HOLD/);
    const reference='DISPOSABLE_NATIVE_GL_POLICY_ONLY';
    const manifest=await wire('rules/approve',splitChecker,{scope:wireScope,revisionId:proposal.revisionId,expectedProposalPin:prepared.proposalPin,reference});
    assert.equal(manifest.preparedByUserId,splitMaker.user.id);assert.equal(manifest.approvedByUserId,splitChecker.user.id);
    const revision=await db.glRuleRevision.findUniqueOrThrow({where:{id:manifest.revisionId}});
    assert.equal(revision.evidenceReference,paymentPolicyEvidenceReference(manifest));
    assert.deepEqual(await rules.approve(splitChecker.auth,splitChecker.credentials,a.id,proposal.revisionId,prepared.proposalPin,reference),manifest);
    await assert.rejects(rules.approve(splitChecker.auth,splitChecker.credentials,a.id,proposal.revisionId,prepared.proposalPin,'changed'),/OPERATIONAL_GL_WRITER_HOLD/);
    const overlapping={...proposal,revisionId:randomUUID(),version:2};
    const overlap=await rules.prepare(splitMaker.auth,splitMaker.credentials,a.id,overlapping);
    const secondPending={...overlapping,revisionId:randomUUID(),version:3};
    await rules.prepare(splitMaker.auth,splitMaker.credentials,a.id,secondPending);
    const page1=await rules.list(splitChecker.auth,splitChecker.credentials,a.id,queueQuery);
    assert.equal(page1.rows.length,1);assert.equal(page1.nextCursor,page1.rows[0].revisionId);
    const page2=await rules.list(splitChecker.auth,splitChecker.credentials,a.id,{...queueQuery,afterId:page1.nextCursor});
    assert.equal(page2.rows.length,1);assert.equal(page2.nextCursor,null);
    assert.deepEqual([page1.rows[0].revisionId,page2.rows[0].revisionId],[overlapping.revisionId,secondPending.revisionId].sort());
    const approvedQueue=await rules.list(splitChecker.auth,splitChecker.credentials,a.id,{...queueQuery,state:'APPROVED'});
    assert.deepEqual(approvedQueue.rows.map(r=>r.revisionId),[proposal.revisionId]);
    console.log('ACC01_SCOPED_RULE_REVIEW_QUEUE_NATIVE_PASS');

    await assert.rejects(rules.approve(splitChecker.auth,splitChecker.credentials,a.id,overlapping.revisionId,overlap.proposalPin,reference),/OPERATIONAL_GL_WRITER_HOLD/);
    await assert.rejects(db.glJournal.create({data:{companyId:company.id,periodId:period.id,ruleRevisionId:manifest.revisionId,sourceEventKey:'OPERATIONAL_PAYMENT:'+winner.id,sourceType:PAYMENT_POSTING_SOURCE,postingDate:new Date('2026-01-02'),actorUserId:postActor.user.id}}),/OPERATIONAL_GL_WRITER_HOLD/);
    // Disposable role intentionally receives function execution only for proof.
    // No real role/grant is provisioned by the migration or application.
    await db.$executeRawUnsafe('CREATE ROLE erp_acc_gl_disposable NOLOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT');
    await db.$executeRawUnsafe('GRANT USAGE ON SCHEMA gl_operational_private TO erp_acc_gl_disposable');
    const perms=await db.$queryRaw`SELECT has_function_privilege('erp_acc_gl_disposable','gl_operational_private.payment_plan(uuid,uuid,uuid,uuid,text,text,uuid,text)','EXECUTE') AS execute,has_table_privilege('erp_acc_gl_disposable','gl_operational_private.rule_proposals','SELECT,INSERT,UPDATE,DELETE') AS direct`;
    assert.deepEqual(perms,[{execute:false,direct:false}]);
    const queuePrivilege=await db.$queryRaw`SELECT has_function_privilege('erp_acc_gl_disposable','gl_operational_private.list_rule_reviews(uuid,uuid,uuid,uuid,text,text,text,uuid,integer)','EXECUTE') AS execute`;
    assert.deepEqual(queuePrivilege,[{execute:false}]);

    await db.$executeRawUnsafe('GRANT EXECUTE ON FUNCTION gl_operational_private.payment_plan(uuid,uuid,uuid,uuid,text,text,uuid,text), gl_operational_private.append_payment(uuid,uuid,uuid,uuid,text,text,uuid,text,text,text,text,jsonb) TO erp_acc_gl_disposable');
    const asRestricted=async(fn)=>db.$transaction(async tx=>{await tx.$executeRawUnsafe('SET LOCAL ROLE erp_acc_gl_disposable');return fn(tx);},{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
    await assert.rejects(asRestricted(tx=>tx.$queryRawUnsafe('SELECT * FROM gl_operational_private.rule_proposals')),/permission denied/);
    await assert.rejects(asRestricted(tx=>tx.$queryRawUnsafe('SELECT * FROM public.gl_journals')),/permission denied/);
    await assert.rejects(asRestricted(tx=>writer.plan(tx,postActor.auth,splitMaker.credentials,selection)),/OPERATIONAL_GL_WRITER_HOLD/);
    await db.$executeRawUnsafe('GRANT EXECUTE ON FUNCTION gl_operational_private.list_rule_reviews(uuid,uuid,uuid,uuid,text,text,text,uuid,integer) TO erp_acc_gl_disposable');
    const restrictedQueue=(auth,c)=>asRestricted(tx=>tx.$queryRaw`SELECT gl_operational_private.list_rule_reviews(${company.id}::uuid,${a.id}::uuid,${auth.userId}::uuid,${auth.sessionId}::uuid,${c.sessionToken},${c.csrfToken},'APPROVED',NULL::uuid,1) AS value`);
    assert.equal((await restrictedQueue(splitChecker.auth,splitChecker.credentials))[0].value.rows[0].revisionId,proposal.revisionId);
    await assert.rejects(restrictedQueue(splitChecker.auth,splitMaker.credentials),/OPERATIONAL_GL_WRITER_HOLD/);
    await assert.rejects(restrictedQueue(postActor.auth,postActor.credentials),/OPERATIONAL_GL_WRITER_HOLD/);
    const protectedPlan=await asRestricted(tx=>writer.plan(tx,postActor.auth,postActor.credentials,selection));
    assert.equal(protectedPlan.policy.revisionId,manifest.revisionId);
    await assert.rejects(asRestricted(tx=>writer.append(tx,postActor.auth,postActor.credentials,selection,'0'.repeat(64),'a'.repeat(64))),/OPERATIONAL_GL_WRITER_HOLD/);
    assert.equal(await db.glJournal.count(),0);
    console.log('ACC01_PERSISTED_RULE_APPROVAL_PROTECTED_WRITER_NATIVE_PASS');
    const preview=await wire('payments/preview',readActor,{selection});
    assert.equal(preview.state,'READY_FOR_REVIEW');assert.equal(preview.journalPosted,false);
    assert.equal(preview.bankSettlementVerified,false);assert.equal(preview.periodId,period.id);
    assert.equal(preview.totalDebit,'24.00');assert.equal(preview.totalCredit,'24.00');
    assert.deepEqual(preview.lines,[{accountId:debit.id,projectId:a.id,side:'DEBIT',amount:'24.00'},{accountId:credit.id,projectId:a.id,side:'CREDIT',amount:'24.00'}]);
    assert.equal(preview.allocationPins.length,2);
    await assert.rejects(configured.post(readActor.auth,selection,preview.reviewPin,readActor.credentials),/OPERATIONAL_GL_POSTING_HOLD/);
    await assert.rejects(configured.post(splitMaker.auth,selection,preview.reviewPin,splitMaker.credentials),/OPERATIONAL_GL_POSTING_HOLD/);
    await assert.rejects(configured.post(wrongProject.auth,selection,preview.reviewPin,wrongProject.credentials),denied('PROJECT_ACCESS_DENIED'));
    await assert.rejects(configured.post(foreignReader.auth,selection,preview.reviewPin,foreignReader.credentials),/OPERATIONAL_GL_POSTING_HOLD/);
    await assert.rejects(configured.post(postActor.auth,selection,'0'.repeat(64),postActor.credentials),/OPERATIONAL_GL_REVIEW_CHANGED/);
    assert.equal(await db.glJournal.count(),0);
    const restrictedJournalId=await asRestricted(tx=>writer.append(tx,postActor.auth,postActor.credentials,selection,protectedPlan.sourcePin,preview.reviewPin));
    const posted=await wire('payments/post',postActor,{selection,expectedReviewPin:preview.reviewPin});
    assert.equal(posted.state,'REPLAYED');assert.equal(posted.journalId,restrictedJournalId);assert.equal(posted.bankSettlementVerified,false);
    const journal=await db.glJournal.findUniqueOrThrow({where:{id:posted.journalId},include:{lines:{orderBy:{lineNo:'asc'}}}});
    assert.ok(journal.sealedAt);assert.equal(journal.sourceEventKey,'OPERATIONAL_PAYMENT:'+winner.id);
    assert.equal(journal.actorUserId,postActor.user.id);assert.equal(journal.ruleRevisionId,manifest.revisionId);
    assert.deepEqual(journal.lines.map(line=>[line.accountId,line.projectId,line.side,line.amountSatang]),[[debit.id,a.id,'DEBIT',2400n],[credit.id,a.id,'CREDIT',2400n]]);
    assert.equal((await configured.post(postActor.auth,selection,preview.reviewPin,postActor.credentials)).state,'REPLAYED');
    assert.equal(await db.glJournal.count(),1);
    assert.equal(await db.auditLog.count({where:{entityType:'GL_OPERATIONAL_JOURNAL',entityId:journal.id,action:'POST'}}),1);
    await assert.rejects(db.glJournalLine.update({where:{id:journal.lines[0].id},data:{amountSatang:2401n}}),/GL_IMMUTABLE/);
    // Actual AP + AR approved-payment batch; mappings explicitly configured
    // in the disposable DB only. Fail the later audit write to exercise rollback
    // of both journals (including the first journal already sealed in the tx).
    const {ClientInvoiceService}=require('./dist/finance/client-invoice.service.js');
    const clientFinance=app.get(ClientInvoiceService);
    const clientWorkflow=await db.approvalWorkflow.create({data:{companyId:company.id,workflowCode:'SYN_GL_AR',workflowName:'Disposable AR approval',entityType:'CLIENT_INVOICE'}});
    const clientStep=await db.approvalStep.create({data:{approvalWorkflowId:clientWorkflow.id,stepNo:1,stepName:'Disposable checker',requiredApprovals:1}});
    await db.approvalStepRole.create({data:{approvalStepId:clientStep.id,roleId:splitChecker.role.id}});
    const arInvoice=await clientFinance.create({auth:splitMaker.auth},a.id,{customerId:a.customerId,invoiceDate:new Date('2026-01-03'),createKey:randomUUID(),
      lines:[{description:'Disposable receivable',amount:new Prisma.Decimal('11.02')}]});
    await clientFinance.submit({auth:splitMaker.auth},arInvoice.id,clientWorkflow.workflowCode,randomUUID());
    await clientFinance.approve({auth:splitChecker.auth},arInvoice.id,randomUUID(),'Disposable approved receivable');
    const apInvoice=await finance.createInvoice({auth:splitMaker.auth},a.id,{supplierId:supplier.id,supplierReference:'SYN-GL-BATCH-AP',invoiceDate:new Date('2026-01-03'),createKey:randomUUID(),lines:[{description:'Disposable AP',amount:new Prisma.Decimal('21.01')}]});
    await finance.submit({auth:splitMaker.auth},apInvoice.id,workflow.workflowCode,randomUUID());
    await finance.approve({auth:splitChecker.auth},apInvoice.id,randomUUID(),'Disposable approved liability');
    // Read-only actual invoice source and proposed gross journal; no invoice
    // recognition, rules, tax allocation or GL journal creation.
    const {OperationalInvoiceAccrualService}=require('./dist/accounting/operational-invoice-accrual.service.js');
    const accrual=new OperationalInvoiceAccrualService(db,app.get(ProjectAccessService));
    const accrualCommand={companyId:company.id,projectId:a.id,invoiceId:apInvoice.id,kind:'AP',periodId:period.id,
      proposedPostingDate:'2026-01-03',debitAccountId:credit.id,creditAccountId:debit.id};
    const beforeAccrual=await db.glJournal.count();
    const accrued=await wire('invoices/preview',splitMaker,{selection:accrualCommand});
    assert.equal(accrued.invoiceTotal,'21.01');assert.equal(accrued.totalDebit,accrued.totalCredit);
    assert.equal(accrued.mappingApproved,false);assert.equal(accrued.postingAuthorized,false);assert.equal(accrued.journalPosted,false);
    assert.deepEqual(await accrual.recheck(splitMaker.auth,accrualCommand,accrued.reviewPin),accrued);
    await assert.rejects(accrual.recheck(splitMaker.auth,{...accrualCommand,proposedPostingDate:'2026-01-04'},accrued.reviewPin),/OPERATIONAL_INVOICE_ACCRUAL_REVIEW_CHANGED/);
    await assert.rejects(accrual.preview(splitMaker.auth,{...accrualCommand,projectId:b.id}),denied('PROJECT_ACCESS_DENIED'));
    await assert.rejects(accrual.preview(splitMaker.auth,{...accrualCommand,invoiceId:arInvoice.id,kind:'AR'}),/OPERATIONAL_INVOICE_ACCRUAL_HOLD/);
    assert.deepEqual(await wire('invoices/recheck',splitMaker,{selection:accrualCommand,expectedReviewPin:accrued.reviewPin}),accrued);
    await wire('invoices/recheck',splitMaker,{selection:accrualCommand,expectedReviewPin:'0'.repeat(64)},409);
    await wire('invoices/post',splitMaker,{selection:accrualCommand,expectedReviewPin:accrued.reviewPin},404);
    assert.equal(await db.glJournal.count(),beforeAccrual);
    console.log('ACC02_OPERATIONAL_AP_ACCRUAL_REVIEW_NATIVE_PASS');
    // ACC-D01: source-specific rule custody, independent approval and actual
    // same-transaction mapped review. Explicit disposable reference only.
    const invoiceRule={revisionId:randomUUID(),kind:'AP',ruleCode:'SYN_AP_INVOICE',version:1,
      effectiveFrom:'2026-01-01',effectiveThrough:'2026-01-31',dateBasis:'INVOICE_DATE',eventTimezone:null,
      debitAccountId:credit.id,creditAccountId:debit.id,taxPolicyReference:'Disposable test tax policy reference'};
    const ruleBody={scope:wireScope,proposal:invoiceRule};
    const invoicePending=await wire('invoices/rules/prepare',splitMaker,ruleBody);
    assert.equal(invoicePending.state,'PREPARED');
    assert.deepEqual(await wire('invoices/rules/prepare',splitMaker,ruleBody),invoicePending);
    assert.deepEqual(await wire('invoices/rules/review',splitChecker,{scope:wireScope,revisionId:invoiceRule.revisionId}),invoicePending);
    const invoiceApproval={scope:wireScope,revisionId:invoiceRule.revisionId,expectedProposalPin:invoicePending.proposalPin,reference:'Disposable independent validation of mapping'};
    const mappedSelection={...wireScope,invoiceId:apInvoice.id,kind:'AP',revisionId:invoiceRule.revisionId};
    await wire('invoices/mapped/preview',splitMaker,{selection:mappedSelection},403);
    await wire('invoices/rules/approve',splitMaker,invoiceApproval,403);
    await wire('invoices/rules/approve',splitChecker,{...invoiceApproval,expectedProposalPin:'0'.repeat(64)},403);
    await wire('invoices/rules/review',splitChecker,{scope:{...wireScope,projectId:b.id},revisionId:invoiceRule.revisionId},403);
    const approvedInvoiceRule=await wire('invoices/rules/approve',splitChecker,invoiceApproval);
    assert.equal(approvedInvoiceRule.approvedByUserId,splitChecker.user.id);
    assert.deepEqual(await wire('invoices/rules/approve',splitChecker,invoiceApproval),approvedInvoiceRule);
    const mapped=await wire('invoices/mapped/preview',splitMaker,{selection:mappedSelection});
    assert.equal(mapped.state,'APPROVED_MAPPING_REVIEW_ONLY');
    assert.equal(mapped.mappingApproved,true);assert.equal(mapped.invoiceTotal,'21.01');
    assert.equal(mapped.proposedPostingDate,'2026-01-03');
    assert.equal(mapped.ruleRevisionId,invoiceRule.revisionId);
    assert.equal(mapped.taxAllocationVerified,false);assert.equal(mapped.postingAuthorized,false);assert.equal(mapped.journalPosted,false);
    assert.deepEqual(await wire('invoices/mapped/recheck',splitMaker,{selection:mappedSelection,expectedReviewPin:mapped.reviewPin}),mapped);
    await wire('invoices/mapped/recheck',splitMaker,{selection:mappedSelection,expectedReviewPin:'0'.repeat(64)},409);
    await wire('invoices/mapped/preview',splitMaker,{selection:{...mappedSelection,invoiceId:arInvoice.id,kind:'AR'}},403);
    const conflicting=await wire('invoices/rules/prepare',splitMaker,{scope:wireScope,proposal:{...invoiceRule,revisionId:randomUUID(),version:2}});
    await wire('invoices/rules/approve',splitChecker,{...invoiceApproval,revisionId:conflicting.revisionId,expectedProposalPin:conflicting.proposalPin},403);
    await assert.rejects(db.glJournal.create({data:{companyId:company.id,periodId:period.id,ruleRevisionId:invoiceRule.revisionId,sourceEventKey:'OPERATIONAL_INVOICE:AP:'+apInvoice.id,sourceType:'OPERATIONAL_INVOICE_ACCRUAL',postingDate:new Date('2026-01-03'),actorUserId:splitMaker.user.id}}),/OPERATIONAL_GL_WRITER_HOLD/);
    assert.equal(await db.glJournal.count(),beforeAccrual);
    console.log('ACC_D01_PROTECTED_INVOICE_RULE_MAPPED_REVIEW_NATIVE_PASS');


    const newPayment=await payments.createAllocated({auth:splitMaker.auth},a.id,{...input,paymentDate:new Date('2026-01-03'),amount:new Prisma.Decimal('11.01'),reference:'Disposable bank outbound',createKey:randomUUID()},{targetType:'SUPPLIER_INVOICE',targetId:apInvoice.id});
    const receiptPayment=await payments.createAllocated({auth:splitMaker.auth},a.id,{direction:'INBOUND',customerId:a.customerId,paymentDate:new Date('2026-01-03'),amount:new Prisma.Decimal('6.02'),reference:'Disposable bank inbound',createKey:randomUUID()},{targetType:'CLIENT_INVOICE',targetId:arInvoice.id});
    for(const item of [newPayment,receiptPayment]){
      await payments.submit({auth:splitMaker.auth},item.id,payWorkflow.workflowCode,randomUUID());
      await payments.approve({auth:splitChecker.auth},item.id,randomUUID(),'Disposable approved batch member');
    }
    const receivable=await db.glAccount.create({data:{companyId:company.id,code:'SYN-AR',name:'Disposable AR',accountType:'ASSET'}});
    const inboundProposal={...proposal,direction:'INBOUND',revisionId:randomUUID(),ruleCode:'SYN_RECEIPT_POLICY',debitAccountId:credit.id,creditAccountId:receivable.id};
    const inboundPrepared=await rules.prepare(splitMaker.auth,splitMaker.credentials,a.id,inboundProposal);
    const inboundManifest=await rules.approve(splitChecker.auth,splitChecker.credentials,a.id,inboundProposal.revisionId,inboundPrepared.proposalPin,reference);
    assert.equal(inboundManifest.direction,'INBOUND');
    const selections=[{...selection,paymentId:newPayment.id},{...selection,direction:'INBOUND',paymentId:receiptPayment.id}];
    const handoff=new OperationalPaymentHandoffService(db,app.get(ProjectAccessService));
    const handoffCommand={scope:wireScope,periodId:period.id};
    const pending=await wire('payments/handoff/preview',readActor,handoffCommand);
    assert.equal(pending.atomicBatchCount,0);
    assert.equal(pending.approvedPaymentCount,3);assert.equal(pending.postedPaymentCount,1);
    assert.equal(pending.totals.notPostedOutbound,'11.01');assert.equal(pending.totals.notPostedInbound,'6.02');
    assert.equal(pending.periodCloseAuthorized,false);assert.equal(pending.paymentCensusComplete,false);
    await assert.rejects(handoff.prepare(postActor.auth,a.id,period.id),/OPERATIONAL_PAYMENT_HANDOFF_HOLD/);
    await assert.rejects(handoff.prepare(wrongProject.auth,a.id,period.id),denied('PROJECT_ACCESS_DENIED'));
    const closeActor=await actor(company,'closereview','SYN_CLOSE_REVIEW',[OPERATIONAL_CLOSE_REVIEW,OPERATIONAL_PAYMENT_HANDOFF_VIEW,'projects.access_all','finance.payment.view','finance.ap.view','finance.ar.view',apView,'finance.client_invoice.view'],[]);
    const oldCloseActor=await actor(company,'closewithoutsource','SYN_CLOSE_WITHOUT_SOURCE',[OPERATIONAL_CLOSE_REVIEW,OPERATIONAL_PAYMENT_HANDOFF_VIEW,'projects.access_all','finance.payment.view','finance.ap.view','finance.ar.view'],[]);
    const closeCmd={companyId:company.id,periodId:period.id,expectedReviewPin:null};
    const closeBefore=await wire('close/review',closeActor,closeCmd);
    assert.equal(closeBefore.counts.approvedPayments,3);assert.equal(closeBefore.counts.postedPayments,1);
    assert.equal(closeBefore.counts.unpostedPayments,2);assert.equal(closeBefore.paymentMovement.totalDebit,'24.00');
    assert.ok(closeBefore.blockers.includes('PAYMENT_POSTING_GAPS'));assert.equal(closeBefore.periodCloseAuthorized,false);
    const allocationBeforeCmd={companyId:company.id,projectId:a.id,periodId:period.id,expectedHandoffPin:closeBefore.projectReviews.find(p=>p.projectId===a.id).snapshotPin,expectedReviewPin:null};
    const allocationBefore=await wire('close/allocations/review',closeActor,allocationBeforeCmd);
    assert.equal(allocationBefore.reconciledPaymentCount,3);assert.equal(allocationBefore.heldPaymentCount,0);assert.equal(allocationBefore.allocationCount,4);
    assert.equal(allocationBefore.outbound.posted,'24.00');assert.equal(allocationBefore.outbound.unpostedReconciled,'11.01');assert.equal(allocationBefore.inbound.unpostedReconciled,'6.02');
    assert.equal(allocationBefore.bankSettlementVerified,false);assert.equal(allocationBefore.periodEndBalancesVerified,false);assert.equal(allocationBefore.postingAuthorized,false);
    assert.deepEqual(await wire('close/allocations/review',closeActor,{...allocationBeforeCmd,expectedReviewPin:allocationBefore.reviewPin}),allocationBefore);
    await wire('close/review',readActor,closeCmd,403);
    await wire('close/review',oldCloseActor,closeCmd,403);
    assert.equal(closeBefore.invoiceCensus.candidateCensusComplete,true);
    assert.ok(closeBefore.invoiceCensus.rows.some(r=>r.invoiceId===apInvoice.id&&r.status==='UNPOSTED_CANDIDATE'));
    assert.ok(closeBefore.invoiceCensus.rows.some(r=>r.invoiceId===arInvoice.id&&r.status==='LEGACY_AR_HELD'));
    assert.equal(closeBefore.invoiceCensus.unpostedRecognitionPeriodVerified,false);
    await wire('close/review',closeActor,{...closeCmd,companyId:foreign.id},403);
    await wire('close/review',closeActor,{...closeCmd,authorizeClose:true},422);
    await wire('close/lock',closeActor,closeCmd,404);
    const batchEngine=configured;
    const reviewedBatch=await wire('payments/batch/preview',readActor,{selections});
    assert.equal(reviewedBatch.totalDebit,'17.03');assert.equal(reviewedBatch.totalCredit,'17.03');
    assert.equal(reviewedBatch.payments.length,2);assert.equal(reviewedBatch.journalPosted,false);
    const receiptPreview=reviewedBatch.payments.find(p=>p.paymentId===receiptPayment.id);
    assert.deepEqual(receiptPreview.lines,[{accountId:credit.id,projectId:a.id,side:'DEBIT',amount:'6.02'},{accountId:receivable.id,projectId:a.id,side:'CREDIT',amount:'6.02'}]);
    assert.equal((await batchEngine.previewBatch(readActor.auth,[...selections].reverse(),readActor.credentials)).batchReviewPin,reviewedBatch.batchReviewPin);
    await assert.rejects(batchEngine.postBatch(readActor.auth,selections,reviewedBatch.batchReviewPin,readActor.credentials),/OPERATIONAL_GL_POSTING_HOLD/);
    await assert.rejects(batchEngine.postBatch(postActor.auth,selections,'0'.repeat(64),postActor.credentials),/OPERATIONAL_GL_REVIEW_CHANGED/);
    const members=reviewedBatch.payments.map(p=>({paymentId:p.paymentId,direction:p.direction,reviewPin:p.reviewPin}));
    const firstBatchSelection=selections[0],firstReview=reviewedBatch.payments.find(p=>p.paymentId===firstBatchSelection.paymentId);
    await assert.rejects(asRestricted(async tx=>{
      const plan=await writer.plan(tx,postActor.auth,postActor.credentials,firstBatchSelection);
      return writer.append(tx,postActor.auth,postActor.credentials,firstBatchSelection,plan.sourcePin,firstReview.reviewPin,reviewedBatch.batchReviewPin,members);
    }),/OPERATIONAL_GL_WRITER_HOLD/);
    assert.equal(await db.glJournal.count(),1);
    let auditWrites=0;
    const aborting=new OperationalGlPostingService(db,app.get(ProjectAccessService),{
      plan:(...args)=>writer.plan(...args),
      append:async(...args)=>{const id=await writer.append(...args);if(++auditWrites===2)throw Error('DISPOSABLE_SECOND_MEMBER_AUDIT_FAILURE');return id;}
    });
    await assert.rejects(aborting.postBatch(postActor.auth,selections,reviewedBatch.batchReviewPin,postActor.credentials),/DISPOSABLE_SECOND_MEMBER_AUDIT_FAILURE/);
    assert.equal(auditWrites,2);assert.equal(await db.glJournal.count(),1);assert.equal(await db.glJournalLine.count(),2);
    assert.equal(await db.auditLog.count({where:{entityType:'GL_OPERATIONAL_JOURNAL',action:'POST'}}),1);
    await wire('payments/batch/post',readActor,{selections,expectedBatchReviewPin:reviewedBatch.batchReviewPin},403);
    await wire('payments/batch/post',postActor,{selections,expectedBatchReviewPin:'0'.repeat(64)},409);
    await wire('payments/batch/post',wrongProject,{selections,expectedBatchReviewPin:reviewedBatch.batchReviewPin},403);
    await wire('payments/batch/post',postActor,{selections,expectedBatchReviewPin:reviewedBatch.batchReviewPin,bankSettlementVerified:true},422);
    assert.equal(await db.glJournal.count(),1);
    const {runOperationalRuleBrowser}=await import('./operational-gl-rule-browser.mjs');
    await runOperationalRuleBrowser({apiOrigin:'http://127.0.0.1:'+heldApi.getHttpServer().address().port,scope:wireScope,viewer:readActor,
      paymentReview:{actor:postActor,selections,expectedPin:reviewedBatch.batchReviewPin,total:reviewedBatch.totalDebit}});
    assert.equal((await wire('payments/batch/post',postActor,{selections,expectedBatchReviewPin:reviewedBatch.batchReviewPin})).state,'BATCH_REPLAYED');
    await assert.rejects(batchEngine.post(postActor.auth,selections[0],reviewedBatch.payments.find(p=>p.paymentId===newPayment.id).reviewPin,postActor.credentials),/OPERATIONAL_GL_REVIEW_CHANGED/);
    assert.equal(await db.glJournal.count(),3);assert.equal(await db.glJournalLine.count(),6);
    assert.equal(await db.auditLog.count({where:{entityType:'GL_OPERATIONAL_JOURNAL',action:'POST'}}),3);
    console.log('ACC01_OPERATIONAL_ACCOUNTING_HELD_HTTP_NATIVE_PASS');
    console.log('ACC01_OPERATIONAL_GL_AP_AR_BATCH_ATOMIC_NATIVE_PASS');
    const complete=await wire('payments/handoff/preview',readActor,handoffCommand);
    assert.equal(complete.atomicBatchCount,1);
    assert.equal(complete.batches[0].batchReviewPin,reviewedBatch.batchReviewPin);
    assert.equal(complete.batches[0].actorUserId,postActor.user.id);
    assert.equal(complete.batches[0].memberCount,2);
    assert.equal(complete.batches[0].outbound,'11.01');assert.equal(complete.batches[0].inbound,'6.02');
    assert.deepEqual(complete.batches[0].members.map(m=>m.paymentId).sort(),selections.map(s=>s.paymentId).sort());
    assert.equal(complete.batches[0].bankSettlementVerified,false);
    assert.deepEqual(await wire('payments/handoff/recheck',readActor,{...handoffCommand,expectedSnapshotPin:complete.snapshotPin}),complete);
    await wire('payments/handoff/recheck',readActor,{...handoffCommand,expectedSnapshotPin:pending.snapshotPin},409);
    await wire('payments/handoff/preview',postActor,handoffCommand,403);
    await wire('payments/handoff/preview',wrongProject,handoffCommand,403);
    await wire('payments/handoff/preview',readActor,{...handoffCommand,bankSettlementVerified:true},422);
    await wire('payments/handoff/post',readActor,handoffCommand,404);
    assert.equal(await db.glJournal.count(),3);
    console.log('ACC04_OPERATIONAL_ATOMIC_BATCH_RECONCILIATION_NATIVE_PASS');
    assert.equal(complete.approvedPaymentCount,3);assert.equal(complete.postedPaymentCount,3);
    assert.equal(complete.totals.notPostedOutbound,'0.00');assert.equal(complete.totals.notPostedInbound,'0.00');
    assert.equal(complete.balance.totalDebit,'41.03');assert.equal(complete.balance.totalCredit,'41.03');
    assert.equal(complete.paymentCensusComplete,true);assert.equal(complete.periodCloseAuthorized,false);
    assert.equal(complete.fullLedgerComplete,false);assert.notEqual(complete.snapshotPin,pending.snapshotPin);
    assert.equal((await handoff.prepare(readActor.auth,a.id,period.id)).snapshotPin,complete.snapshotPin);
    console.log('ACC08_OPERATIONAL_PAYMENT_HANDOFF_NATIVE_PASS');
    const closeAfter=await wire('close/review',closeActor,closeCmd);
    assert.equal(closeAfter.counts.postedPayments,3);assert.equal(closeAfter.counts.atomicBatches,1);
    assert.equal(closeAfter.paymentMovement.totalDebit,'41.03');assert.equal(closeAfter.paymentMovement.totalCredit,'41.03');
    assert.equal(closeAfter.ledgerMovement.journalCount,3);assert.equal(closeAfter.ledgerMovement.admittedLineCount,6);
    assert.equal(closeAfter.ledgerMovement.totalDebit,'41.03');assert.equal(closeAfter.ledgerMovement.paymentCredit,'41.03');
    assert.equal(closeAfter.ledgerMovement.recordedJournalCensusReconciled,true);assert.equal(closeAfter.ledgerMovement.openingBalancesVerified,false);
    assert.equal(closeAfter.ledgerMovement.heldSealedJournalCount,0);
    assert.equal(closeAfter.openingReconciliation.priorPeriodCount,0);assert.equal(closeAfter.openingReconciliation.initialBalanceVerified,false);assert.equal(closeAfter.openingReconciliation.endingDebit,'35.01');
    assert.equal(closeAfter.counts.unpostedPayments,0);assert.equal(closeAfter.periodCloseAuthorized,false);
    assert.ok(closeAfter.blockers.includes('FINANCIAL_CLOSE_NOT_AUTHORIZED'));assert.equal(closeAfter.fullLedgerComplete,false);
    assert.deepEqual(await wire('close/review',closeActor,{...closeCmd,expectedReviewPin:closeAfter.reviewPin}),closeAfter);
    await wire('close/review',closeActor,{...closeCmd,expectedReviewPin:closeBefore.reviewPin},409);
    assert.equal(await db.glJournal.count(),3);
    assert.equal((await db.glPeriod.findUniqueOrThrow({where:{id:period.id}})).closedAt,null);
    await db.glPeriod.update({where:{id:period.id},data:{closedAt:new Date()}});
    await wire('close/review',closeActor,{...closeCmd,expectedReviewPin:closeAfter.reviewPin},409);
    const lockedClose=await wire('close/review',closeActor,closeCmd);
    assert.ok(lockedClose.scope.closedAt);assert.equal(lockedClose.periodCloseAuthorized,false);
    console.log('ACC08_OPERATIONAL_COMPANY_CLOSE_REVIEW_NATIVE_PASS');
    const projectHandoff=lockedClose.projectReviews.find(p=>p.projectId===a.id);
    const allocationCmd={companyId:company.id,projectId:a.id,periodId:period.id,expectedHandoffPin:projectHandoff.snapshotPin,expectedReviewPin:null};
    await wire('close/allocations/review',closeActor,allocationBeforeCmd,409);
    const allocationReview=await wire('close/allocations/review',closeActor,allocationCmd);
    assert.equal(allocationReview.outbound.posted,'35.01');assert.equal(allocationReview.inbound.posted,'6.02');
    assert.equal(allocationReview.outbound.unpostedReconciled,'0.00');assert.equal(allocationReview.reconciledPaymentCount,3);assert.equal(allocationReview.invoices.length,4);
    const apAllocation=allocationReview.invoices.find(i=>i.invoiceId===apInvoice.id);
    assert.equal(apAllocation.periodAllocated,'11.01');assert.equal(apAllocation.currentApprovedAllocated,'11.01');assert.equal(apAllocation.currentOutstanding,'10.00');
    assert.equal(allocationReview.invoices.find(i=>i.invoiceId===arInvoice.id).basis,'LEGACY_APPROVED');
    assert.deepEqual(await wire('close/allocations/review',closeActor,{...allocationCmd,expectedReviewPin:allocationReview.reviewPin}),allocationReview);
    await wire('close/allocations/review',closeActor,{...allocationCmd,expectedReviewPin:'0'.repeat(64)},409);
    await wire('close/allocations/review',closeActor,{...allocationCmd,companyId:foreign.id},403);
    await wire('close/allocations/review',closeActor,{...allocationCmd,projectId:f.id},403);
    await wire('close/allocations/review',readActor,allocationCmd,403);
    await wire('close/allocations/review',oldCloseActor,allocationCmd,403);
    await wire('close/allocations/review',closeActor,{...allocationCmd,postingAuthorized:true},422);
    assert.equal(await db.glJournal.count(),3);
    // Exact fresh export: scope, independent permission, pin and read-only preservation.
    const closeExportCmd={...closeCmd,expectedReviewPin:lockedClose.reviewPin};
    const allocationExportCmd={...allocationCmd,expectedReviewPin:allocationReview.reviewPin};
    const exports={};
    for(const report of ['AP_AR_CANDIDATES','LEDGER_MOVEMENTS','PAYMENT_DATE_COVERAGE','OPENING_MOVEMENTS','VAT_POSTED_ALLOCATIONS']){
      const cmd={...closeExportCmd,report};
      const exported=await wire('close/report/export',closeActor,cmd);
      assert.equal(exported.reviewPin,lockedClose.reviewPin);assert.equal(exported.projectId,null);
      assert.equal(exported.report,report);assert.equal(exported.contentType,'text/csv;charset=utf-8');assert.ok(exported.rowCount>0);
      assert.deepEqual(await wire('close/report/export',closeActor,cmd),exported);
      await wire('close/report/export',closeActor,{...cmd,expectedReviewPin:closeBefore.reviewPin},409);
      await wire('close/report/export',closeActor,{...cmd,expectedReviewPin:null},422);
      await wire('close/report/export',closeActor,{...cmd,companyId:foreign.id},403);
      await wire('close/report/export',readActor,cmd,403);
      exports[report]=exported;
    }
    assert.match(exports.LEDGER_MOVEMENTS.csv,/"CORROBORATED_MOVEMENTS_ONLY_NOT_FULL_LEDGER"/);
    assert.match(exports.AP_AR_CANDIDATES.csv,/"LEGACY_AR_HELD"/);
    for(const report of ['PAYMENT_ALLOCATIONS','AP_AR_CURRENT_BALANCES']){
      const cmd={...allocationExportCmd,report};
      const exported=await wire('close/allocations/export',closeActor,cmd);
      assert.equal(exported.projectId,a.id);assert.equal(exported.reviewPin,allocationReview.reviewPin);
      assert.deepEqual(await wire('close/allocations/export',closeActor,cmd),exported);
      await wire('close/allocations/export',closeActor,{...cmd,expectedReviewPin:'0'.repeat(64)},409);
      await wire('close/allocations/export',closeActor,{...cmd,projectId:f.id},403);
      await wire('close/allocations/export',readActor,cmd,403);
      await wire('close/allocations/export',closeActor,{...cmd,postingAuthorized:true},422);
      exports[report]=exported;
    }
    await wire('close/report/export',closeActor,{...closeExportCmd,report:'PAYMENT_ALLOCATIONS'},422);
    assert.equal(exports.PAYMENT_ALLOCATIONS.rowCount,7);assert.equal(exports.AP_AR_CURRENT_BALANCES.rowCount,4);
    assert.match(exports.AP_AR_CURRENT_BALANCES.csv,/"10.00"/);
    assert.equal(await db.glJournal.count(),3);assert.equal(await db.glJournalDraft.count(),0);
    console.log('ACC04_ACC08_EXACT_ACCOUNTING_CSV_EXPORT_NATIVE_PASS');
    console.log('ACC04_OPERATIONAL_PERIOD_ALLOCATION_CENSUS_NATIVE_PASS');
    const bankCmd={companyId:company.id,projectId:a.id,periodId:period.id,expectedHandoffPin:projectHandoff.snapshotPin,
      statementReference:'Disposable January statement',declaredAccountReference:'Disposable account label',openingSatang:'10000',closingSatang:'9402',
      bankCsv:'id,date,direction,satang,reference\nB1,2026-01-03,OUTBOUND,1101,Disposable bank outbound\nB2,2026-01-03,INBOUND,602,Disposable bank inbound\nB3,2026-01-03,OUTBOUND,99,Unmatched bank fee',
      paymentIds:[newPayment.id,receiptPayment.id],expectedReviewPin:null};
    const bankReview=await wire('close/bank/review',closeActor,bankCmd);
    assert.deepEqual(bankReview.matches,[{bankId:'B1',paymentId:newPayment.id},{bankId:'B2',paymentId:receiptPayment.id}]);
    assert.deepEqual(bankReview.bankUnresolved,[{bankId:'B3',reason:'NO_EXACT_CANDIDATE'}]);
    assert.equal(bankReview.totals.project.count,3);assert.equal(bankReview.totals.unselected.count,1);assert.equal(bankReview.totals.matched.netSatang,'-499');
    assert.equal(bankReview.totals.unresolvedBank.outflowSatang,'99');assert.equal(bankReview.actualReconciliation,false);
    assert.equal(bankReview.bankAccountAssignmentVerified,false);assert.equal(bankReview.bankSettlementVerified,false);assert.equal(bankReview.periodCloseAuthorized,false);
    assert.deepEqual(await wire('close/bank/review',closeActor,{...bankCmd,expectedReviewPin:bankReview.reviewPin}),bankReview);
    const emptySelection=await wire('close/bank/review',closeActor,{...bankCmd,paymentIds:[]});
    assert.equal(emptySelection.matches.length,0);assert.equal(emptySelection.bankUnresolved.filter(x=>x.reason==='PAYMENT_NOT_SELECTED').length,2);
    await wire('close/bank/review',closeActor,{...bankCmd,closingSatang:'9403'},422);
    await wire('close/bank/review',closeActor,{...bankCmd,paymentIds:[newPayment.id,newPayment.id]},422);
    await wire('close/bank/review',closeActor,{...bankCmd,paymentIds:[randomUUID()]},403);
    await wire('close/bank/review',closeActor,{...bankCmd,companyId:foreign.id},403);
    await wire('close/bank/review',closeActor,{...bankCmd,expectedHandoffPin:'0'.repeat(64)},409);
    await wire('close/bank/review',closeActor,{...bankCmd,expectedReviewPin:bankReview.reviewPin,statementReference:'Changed statement'},409);
    await wire('close/bank/review',readActor,bankCmd,403);
    const bankExportCmd={...bankCmd,expectedReviewPin:bankReview.reviewPin,report:'BANK_CANDIDATES'};
    const bankCsvExport=await wire('close/bank/export',closeActor,bankExportCmd);
    exports.BANK_CANDIDATES=bankCsvExport;
    assert.equal(bankCsvExport.projectId,a.id);assert.equal(bankCsvExport.reviewPin,bankReview.reviewPin);assert.equal(bankCsvExport.rowCount,15);
    assert.match(bankCsvExport.csv,/"-499"/);assert.match(bankCsvExport.csv,/"NO_EXACT_CANDIDATE"/);assert.match(bankCsvExport.csv,/"NOT_SELECTED"/);
    assert.ok(!bankCsvExport.csv.includes(bankCmd.declaredAccountReference));assert.ok(!bankCsvExport.csv.includes('Disposable bank outbound'));
    assert.deepEqual(await wire('close/bank/export',closeActor,bankExportCmd),bankCsvExport);
    await wire('close/bank/export',closeActor,{...bankExportCmd,expectedReviewPin:null},422);
    await wire('close/bank/export',closeActor,{...bankExportCmd,expectedReviewPin:'0'.repeat(64)},409);
    await wire('close/bank/export',closeActor,{...bankExportCmd,expectedHandoffPin:'0'.repeat(64)},409);
    await wire('close/bank/export',closeActor,{...bankExportCmd,paymentIds:[]},409);
    await wire('close/bank/export',closeActor,{...bankExportCmd,companyId:foreign.id},403);
    await wire('close/bank/export',closeActor,{...bankExportCmd,projectId:f.id},403);
    await wire('close/bank/export',readActor,bankExportCmd,403);
    await wire('close/bank/export',closeActor,{...bankExportCmd,postingAuthorized:true},422);
    await wire('close/bank/export',closeActor,{...bankExportCmd,report:'PAYMENT_ALLOCATIONS'},422);
    assert.equal(await db.glJournal.count(),3);
    console.log('ACC04_EXACT_BANK_CANDIDATE_CSV_NATIVE_PASS');

    assert.equal(await db.glJournal.count(),3);
    assert.deepEqual(await wire('close/review',closeActor,{...closeCmd,expectedReviewPin:lockedClose.reviewPin}),lockedClose);
    console.log('ACC04_OPERATIONAL_BANK_STATEMENT_CANDIDATE_CLOSE_NATIVE_PASS');

    assert.equal((await configured.post(postActor.auth,selection,preview.reviewPin,postActor.credentials)).state,'REPLAYED');
    await assert.rejects(configured.preview(postActor.auth,selection,postActor.credentials),/OPERATIONAL_GL_POSTING_HOLD/);
    assert.equal((await batchEngine.postBatch(postActor.auth,selections,reviewedBatch.batchReviewPin,postActor.credentials)).state,'BATCH_REPLAYED');
    assert.equal(await db.glJournal.count(),3);
    await assert.rejects(db.payment.update({where:{id:winner.id},data:{state:'CANCELLED'}}),/OPERATIONAL_GL_WRITER_HOLD/);
    console.log('ACC01_OPERATIONAL_GL_POSTING_NATIVE_PASS');
    const browser=await runOperationalRuleBrowser({
      apiOrigin:'http://127.0.0.1:'+heldApi.getHttpServer().address().port,scope:wireScope,
      accounts:[debit,credit,receivable].map(({id,companyId,code,name,isActive})=>({id,companyId,code,name,isActive})),
      maker:splitMaker,checker:splitChecker,viewer:readActor,closeReview:{actor:closeActor,periodId:period.id,pin:lockedClose.reviewPin,exports,bank:{cmd:bankCmd,pin:bankReview.reviewPin},allocations:{cmd:allocationCmd,pin:allocationReview.reviewPin}},
      inspect:revisionId=>rules.review(splitChecker.auth,splitChecker.credentials,a.id,revisionId),
    });
    const browserRule=await db.glRuleRevision.findUniqueOrThrow({where:{id:browser.revisionId}});
    assert.equal(browserRule.ruleCode,'SYN_BROWSER_POLICY');
    assert.equal(await db.glRuleRevision.count({where:{companyId:company.id,ruleCode:'SYN_BROWSER_POLICY'}}),1);
    assert.equal(await db.glJournal.count(),3);
    // ACC05/06/07: actual permission-scoped held reviews and source custody.
    // No tax policy, depreciation method, wage calculation or journal posting.
    const taxReader=await actor(company,'taxreview','SYN_TAX_REVIEW',[OPERATIONAL_TAX_REVIEW,apView,'finance.ap.view','finance.payment.view','finance.ar.view','finance.client_invoice.view'],[a]);
    const taxCommand={...wireScope,expectedReviewPin:null,rows:[
      {sourceId:apInvoice.id,sourceKind:'SUPPLIER_INVOICE',treatment:'VAT_INPUT',documentReference:'Disposable external invoice document',documentDate:'2026-01-03',
        recordedAmount:'21.01',proposedTaxBase:'20.00',proposedTaxAmount:'1.01'},
      {sourceId:newPayment.id,sourceKind:'PAYMENT',treatment:'WHT_OUTBOUND',documentReference:'Disposable proposed WHT voucher',documentDate:'2026-01-03',
        recordedAmount:'11.01',proposedTaxBase:'21.01',proposedTaxAmount:'0.21'}]};
    const tax=await wire('reviews/tax',taxReader,taxCommand);
    assert.equal(tax.proposedTotals.VAT_INPUT,'1.01');assert.equal(tax.proposedTotals.WHT_OUTBOUND,'0.21');
    assert.equal(tax.taxDocumentVerified,false);assert.equal(tax.taxBaseVerified,false);assert.equal(tax.filingAuthorized,false);
    assert.deepEqual(await wire('reviews/tax',taxReader,{...taxCommand,rows:[...taxCommand.rows].reverse(),expectedReviewPin:tax.reviewPin}),tax);
    await wire('reviews/tax',taxReader,{...taxCommand,expectedReviewPin:'0'.repeat(64)},409);
    await wire('reviews/tax',readActor,taxCommand,403);
    await wire('reviews/tax',taxReader,{...taxCommand,projectId:b.id},403);
    await wire('reviews/tax',taxReader,{...taxCommand,rows:[{...taxCommand.rows[0],sourceId:arInvoice.id,sourceKind:'CLIENT_INVOICE',treatment:'VAT_OUTPUT'}]},403);
    await wire('reviews/tax',taxReader,{...taxCommand,filingAuthorized:true},422);
    // Actual DEC-047 confirmation then issuance using canonical services.
    for(const code of ['finance.client_billing.confirm','finance.client_billing.issue','documents.document.view','budget.cost.full_view'])
      await db.permission.upsert({where:{permissionCode:code},update:{},create:{permissionCode:code,moduleCode:'SYNTHETIC_ACCOUNTING'}});
    const confirmer=await actor(company,'invoiceconfirmer','MANAGEMENT',['finance.client_billing.confirm','finance.client_invoice.view','documents.document.view','budget.cost.full_view'],[a]);
    const issuer=await actor(company,'invoiceissuer','FINANCE_OFFICER',['finance.client_billing.issue','finance.client_invoice.view'],[a]);
    const {ClientBillingConfirmationService}=require('./dist/finance/client-billing-confirmation.service.js');
    const {ClientBillingIssuanceService}=require('./dist/finance/client-billing-issuance.service.js');
    const {AuditService}=require('./dist/audit/audit.service.js');
    const confirmationService=new ClientBillingConfirmationService(db,app.get(ProjectAccessService),app.get(AuditService));
    const issuanceService=new ClientBillingIssuanceService(db,app.get(ProjectAccessService),app.get(AuditService));
    const freshAr=await clientFinance.create({auth:splitMaker.auth},a.id,{customerId:a.customerId,invoiceDate:new Date('2026-01-04'),createKey:randomUUID(),
      lines:[{description:'Disposable DEC-047 confirmed gross receivable',amount:new Prisma.Decimal('68.07')}]});
    const docType=await db.documentType.create({data:{companyId:company.id,documentTypeCode:'SYN_ACC_D01',documentTypeName:'Disposable billing source'}});
    const doc=await db.document.create({data:{companyId:company.id,documentTypeId:docType.id,fileName:'disposable-invoice.pdf',storageProvider:'LOCAL',storageKey:randomUUID(),mimeType:'application/pdf',fileSizeBytes:12,uploadedByUserId:confirmer.user.id,checksum:'a'.repeat(64)}});
    await db.documentLink.create({data:{documentId:doc.id,entityType:'PROJECT',entityId:a.id,linkedByUserId:confirmer.user.id}});
    const confirmSel={projectId:a.id,invoiceId:freshAr.id,sourceDocumentIds:[doc.id]};
    const confirmPreview=await confirmationService.preview({auth:confirmer.auth},confirmSel);
    const confirmed=await confirmationService.confirm({auth:confirmer.auth},{...confirmSel,expectedSnapshotHash:confirmPreview.snapshotHash,requestKey:randomUUID()});
    const issued=await issuanceService.issue({auth:issuer.auth},{projectId:a.id,invoiceId:freshAr.id,confirmationId:confirmed.id,expectedSnapshotHash:confirmed.snapshotHash,requestKey:randomUUID()});
    const issuanceDay=issued.issuedAt.slice(0,10);
    // Legacy approved AR is not a statutory allocation source. The new inbound
    // fixture explicitly uses confirmed issuance and independent payment approval.
    // Allocate the held gap draft before advancing the monthly payment
    // sequence. Keep it DRAFT until the final independent close-census case.
    const gapDate='2026-05-01';
    assert.ok(gapDate<issuanceDay);
    const gapPayment=await payments.createAllocated({auth:splitMaker.auth},a.id,{...input,paymentDate:new Date(gapDate),amount:new Prisma.Decimal('0.01'),reference:'Disposable uncovered payment date',createKey:randomUUID()},{targetType:'SUPPLIER_INVOICE',targetId:apInvoice.id});
    const issuedReceipt=await payments.createAllocated({auth:splitMaker.auth},a.id,{direction:'INBOUND',customerId:a.customerId,paymentDate:new Date(issuanceDay),amount:new Prisma.Decimal('6.02'),createKey:randomUUID()},{targetType:'CLIENT_INVOICE',targetId:freshAr.id});
    await payments.submit({auth:splitMaker.auth},issuedReceipt.id,payWorkflow.workflowCode,randomUUID());
    await payments.approve({auth:splitChecker.auth},issuedReceipt.id,randomUUID(),'Disposable independently approved issued receivable allocation');
    const whtExtra={sourceId:issuedReceipt.id,sourceKind:'PAYMENT',treatment:'WHT_INBOUND',documentReference:'Disposable inbound WHT voucher',documentDate:issuanceDay,recordedAmount:'6.02',proposedTaxBase:'6.02',proposedTaxAmount:'0.01'};
    const whtBatch={...taxCommand,rows:[taxCommand.rows[1],whtExtra]};
    await wire('reviews/tax',taxReader,{...whtBatch,rows:[taxCommand.rows[1],{...whtExtra,sourceId:receiptPayment.id}]},403); // legacy AR remains held
    const whtReview=await wire('reviews/tax',taxReader,whtBatch);
    assert.deepEqual(whtReview.proposedTotals,{VAT_INPUT:'0.00',VAT_OUTPUT:'0.00',WHT_OUTBOUND:'0.21',WHT_INBOUND:'0.01'});
    assert.deepEqual(whtReview.allocationSummary.WHT_OUTBOUND,{sourceCount:1,recordedAmount:'11.01',declaredBase:'21.01',declaredTax:'0.21'});
    assert.deepEqual(whtReview.allocationSummary.WHT_INBOUND,{sourceCount:1,recordedAmount:'6.02',declaredBase:'6.02',declaredTax:'0.01'});
    console.log('ACC05_STATUTORY_DECLARED_ALLOCATION_CONTROL_TOTALS_NATIVE_PASS');
    assert.deepEqual(await wire('reviews/tax',taxReader,{...whtBatch,rows:[...whtBatch.rows].reverse(),expectedReviewPin:whtReview.reviewPin}),whtReview);
    await wire('reviews/tax',taxReader,{...whtBatch,rows:[whtExtra,whtExtra]},422);
    await wire('reviews/tax',taxReader,{...whtBatch,rows:[taxCommand.rows[1],{...whtExtra,treatment:'WHT_OUTBOUND'}]},403);
    console.log('ACC05_OPERATIONAL_STATUTORY_REVIEW_NATIVE_PASS');
    console.log('ACC05_MULTI_DIRECTION_WHT_ALLOCATION_REVIEW_NATIVE_PASS');

    const assetReader=await actor(company,'assetreview','FINANCE_MANAGER',[OPERATIONAL_ASSET_REVIEW,assetView],[a]);
    const feb=await db.glPeriod.create({data:{companyId:company.id,startDate:new Date('2026-02-01'),endDate:new Date('2026-02-28')}});
    const assetCommand={...wireScope,periodId:feb.id,proposedPostingDate:'2026-02-28',expectedReviewPin:null,rows:[
      {equipmentId:tool.id,registerVersionId:second.id,recordedCost:initial.acquisitionValueTHB,proposedResidual:'0.01',declaredPriorDepreciation:'90071992547409.88',
       proposedDepreciation:'0.02',basisReference:'Disposable externally proposed basis',debitAccountId:debit.id,creditAccountId:credit.id}]};
    await wire('reviews/asset',assetReader,assetCommand,403); // unknown retained acquisition cost
    const third=await register.set({auth:jai.auth},tool.id,{...initial,expectedVersionId:second.id,reason:'Disposable corrected recorded basis for review'});
    assetCommand.rows[0].registerVersionId=third.id;
    const assetProposal=await wire('reviews/asset',assetReader,assetCommand);
    assert.equal(assetProposal.totals.debit,'0.02');assert.equal(assetProposal.totals.credit,'0.02');
    assert.equal(assetProposal.rows[0].proposedRemainingBasis,'0.00');assert.equal(assetProposal.depreciationMethodApproved,false);
    assert.equal(assetProposal.priorDepreciationVerified,false);assert.equal(assetProposal.journalPosted,false);
    assert.deepEqual(await wire('reviews/asset',assetReader,{...assetCommand,expectedReviewPin:assetProposal.reviewPin}),assetProposal);
    await wire('reviews/asset',assetReader,{...assetCommand,expectedReviewPin:'0'.repeat(64)},409);
    await wire('reviews/asset',assetReader,{...assetCommand,rows:[{...assetCommand.rows[0],proposedDepreciation:'0.03'}]},403);
    await wire('reviews/asset',assetReader,{...assetCommand,projectId:b.id},403);

    const tool2=await equipment.createEquipment({auth:jai.auth},{equipmentTypeId:type.id,equipmentCode:'CG00002',equipmentName:'Disposable second asset',operationalStatus:'AVAILABLE'});
    await equipment.assign({auth:jai.auth},tool2.id,{projectId:a.id,assignedFrom:new Date('2026-01-01')});
    const reg2=await register.set({auth:jai.auth},tool2.id,{...initial,acquisitionValueTHB:'50.03',evidenceReference:'Disposable second register',reason:'Disposable second asset register'});
    const assetExtra={equipmentId:tool2.id,registerVersionId:reg2.id,recordedCost:'50.03',proposedResidual:'0.01',declaredPriorDepreciation:'1.00',proposedDepreciation:'0.02',basisReference:'Disposable second explicit basis',debitAccountId:debit.id,creditAccountId:credit.id};
    const assetBatch={...assetCommand,rows:[...assetCommand.rows,assetExtra]};
    const assetBatchReview=await wire('reviews/asset',assetReader,assetBatch);
    assert.deepEqual(assetBatchReview.totals,{debit:'0.04',credit:'0.04'});
    assert.equal(assetBatchReview.rows.length,2);assert.equal(assetBatchReview.lines.length,4);
    assert.deepEqual(assetBatchReview.basisTotals,{recordedCost:'90071992547459.94',proposedResidual:'0.02',declaredPriorDepreciation:'90071992547410.88',proposedDepreciation:'0.04',proposedRemainingBasis:'49.00'});
    assert.deepEqual(assetBatchReview.accountMovements.find(x=>x.accountId===debit.id),{accountId:debit.id,code:debit.code,accountType:debit.accountType,lineCount:2,debit:'0.04',credit:'0.00'});
    assert.equal(assetBatchReview.accountMovements.find(x=>x.accountId===credit.id).credit,'0.04');
    console.log('ACC06_ASSET_PROPOSAL_BASIS_ACCOUNT_ROLLUP_NATIVE_PASS');
    assert.deepEqual(await wire('reviews/asset',assetReader,{...assetBatch,rows:[...assetBatch.rows].reverse(),expectedReviewPin:assetBatchReview.reviewPin}),assetBatchReview);
    await wire('reviews/asset',assetReader,{...assetBatch,rows:[assetExtra,assetExtra]},422);
    await wire('reviews/asset',assetReader,{...assetBatch,rows:[...assetCommand.rows,{...assetExtra,registerVersionId:third.id}]},403);
    console.log('ACC06_MULTI_ASSET_BALANCED_PROPOSAL_NATIVE_PASS');

    const payrollReader=await actor(company,'payrollreview','SYN_PAYROLL_REVIEW',[OPERATIONAL_PAYROLL_REVIEW,'hr.employment.view','projects.access_all'],[]);
    const grant=await db.hrCompanyAccess.create({data:{companyId:company.id,userId:payrollReader.user.id,category:'employment',reasonCode:'OWNER_APPROVED_SCOPE',updatedByUserId:splitChecker.user.id}});
    const {ApprovalService}=require('./dist/approval/approval.service.js'),approval=app.get(ApprovalService);
    const allowanceWorkflow=await db.approvalWorkflow.create({data:{companyId:company.id,workflowCode:'HR-R15-ALLOWANCE',workflowName:'Disposable allowance approval',entityType:'HR_PAYROLL_ALLOWANCE_SOURCE'}});
    const allowanceStep=await db.approvalStep.create({data:{approvalWorkflowId:allowanceWorkflow.id,stepNo:1,stepName:'Independent checker',requiredApprovals:1}});
    await db.approvalStepRole.create({data:{approvalStepId:allowanceStep.id,roleId:splitChecker.role.id}});
    const month=new Date('2026-01-01'),payday=new Date('2026-02-05'),allowanceId=randomUUID();
    // Use the real approval service and immutable source insertion guard;
    // fixture ciphertext is opaque, never decrypted or represented as verified.
    const allowance=await db.$transaction(async tx=>{
      const h=await tx.hrEmployment.create({data:{companyId:company.id,employeeId:splitMaker.user.employeeId,currentVersion:0}});
      const revision=await tx.hrEmploymentRevision.create({data:{companyId:company.id,employmentId:h.id,version:1,payBasis:'MONTHLY',employmentForm:'PERMANENT',
       siteKind:'SITE',projectId:a.id,startDate:month,ciphertext:'disposable opaque employment',actorUserId:splitMaker.user.id}});
      await tx.hrEmployment.update({where:{id:h.id},data:{currentVersion:1}});
      const instance=await approval.start({companyId:company.id,workflowCode:'HR-R15-ALLOWANCE',entityType:'HR_PAYROLL_ALLOWANCE_SOURCE',entityId:allowanceId},tx);
      return tx.hrPayrollAllowanceSource.create({data:{id:allowanceId,companyId:company.id,employeeId:splitMaker.user.employeeId,employmentRevisionId:revision.id,
        approvalInstanceId:instance.id,makerUserId:splitMaker.user.id,version:1,earnedMonth:month,scheduledPayDate:payday,effectiveFrom:month,ciphertext:'disposable opaque allowance'}});
    });
    const payrollCommand={companyId:company.id,earnedMonth:'2026-01-01',statementReference:'Disposable external aggregate statement',gross:'100.00',deductions:'0.01',
      net:'99.99',employerCharges:'0.02',employerCost:'100.02',expectedReviewPin:null};
    const pendingPayroll=await wire('reviews/payroll',payrollReader,payrollCommand);
    assert.equal(pendingPayroll.custody.sourceCount,1);assert.equal(pendingPayroll.custody.heldCount,1);
    assert.equal(pendingPayroll.allSelectedAllowanceApprovalsCorroborated,false);
    await db.$transaction(tx=>approval.approve(allowance.approvalInstanceId,splitChecker.auth,splitMaker.user.id,'Disposable independent checker',undefined,tx));
    const payroll=await wire('reviews/payroll',payrollReader,payrollCommand);
    assert.equal(payroll.custody.approvedCount,1);assert.equal(payroll.custody.heldCount,0);
    assert.equal(payroll.suppliedAmountsVerifiedAgainstPayroll,false);assert.equal(payroll.payrollPopulationComplete,false);
    assert.equal(payroll.employeePaymentAuthorized,false);assert.equal(payroll.journalPosted,false);
    const serialized=JSON.stringify(payroll);
    for(const deniedValue of [splitMaker.user.employeeId,allowance.id,allowance.approvalInstanceId,'disposable opaque allowance'])assert.ok(!serialized.includes(deniedValue));
    assert.deepEqual(await wire('reviews/payroll',payrollReader,{...payrollCommand,expectedReviewPin:payroll.reviewPin}),payroll);
    await wire('reviews/payroll',payrollReader,{...payrollCommand,expectedReviewPin:pendingPayroll.reviewPin},409);
    await wire('reviews/payroll',payrollReader,{...payrollCommand,net:'100.00'},403);
    await wire('reviews/payroll',taxReader,payrollCommand,403);
    await wire('reviews/payroll',payrollReader,{...payrollCommand,companyId:foreign.id},403);
    assert.equal(payroll.coverage.fullWindowRecords,1);assert.equal(payroll.coverage.matchedFullWindowSources,1);assert.equal(payroll.coverage.fullWindowRecordsWithoutMatchingSource,0);
    const unmatched=await db.$transaction(async tx=>{
      const h=await tx.hrEmployment.create({data:{companyId:company.id,employeeId:splitChecker.user.employeeId,currentVersion:0}});
      await tx.hrEmploymentRevision.create({data:{companyId:company.id,employmentId:h.id,version:1,payBasis:'MONTHLY',employmentForm:'PERMANENT',siteKind:'SITE',projectId:a.id,startDate:month,ciphertext:'disposable opaque unmatched employment',actorUserId:splitChecker.user.id}});
      return tx.hrEmployment.update({where:{id:h.id},data:{currentVersion:1}});
    });
    const payrollGap=await wire('reviews/payroll',payrollReader,payrollCommand);
    assert.equal(payrollGap.coverage.fullWindowRecords,2);assert.equal(payrollGap.coverage.matchedFullWindowSources,1);assert.equal(payrollGap.coverage.fullWindowRecordsWithoutMatchingSource,1);
    assert.equal(payrollGap.payrollPopulationComplete,false);assert.equal(payrollGap.coverage.payrollEligibilityVerified,false);
    for(const deniedValue of [unmatched.id,splitChecker.user.employeeId,'disposable opaque unmatched employment'])assert.ok(!JSON.stringify(payrollGap).includes(deniedValue));
    await wire('reviews/payroll',payrollReader,{...payrollCommand,expectedReviewPin:payroll.reviewPin},409);
    assert.deepEqual(await wire('reviews/payroll',payrollReader,{...payrollCommand,expectedReviewPin:payrollGap.reviewPin}),payrollGap);
    console.log('ACC07_INDEPENDENT_CURRENT_EMPLOYMENT_COVERAGE_NATIVE_PASS');
    const emptyPayrollCommand={...payrollCommand,earnedMonth:'2026-02-01',statementReference:'Disposable no allowance source gap review'};
    const emptyPayroll=await wire('reviews/payroll',payrollReader,emptyPayrollCommand);
    assert.equal(emptyPayroll.custody.sourceCount,0);assert.equal(emptyPayroll.allSelectedAllowanceApprovalsCorroborated,false);
    assert.equal(emptyPayroll.coverage.fullWindowRecords,2);assert.equal(emptyPayroll.coverage.fullWindowRecordsWithoutMatchingSource,2);
    assert.equal(emptyPayroll.payrollPopulationComplete,false);assert.equal(emptyPayroll.employeePaymentAuthorized,false);
    assert.deepEqual(await wire('reviews/payroll',payrollReader,{...emptyPayrollCommand,expectedReviewPin:emptyPayroll.reviewPin}),emptyPayroll);
    console.log('ACC07_EMPTY_ALLOWANCE_CUSTODY_HELD_GAP_NATIVE_PASS');
    const financeEvidenceActor=await actor(company,'closefinancial','SYN_CLOSE_FINANCIAL_REVIEW',[OPERATIONAL_CLOSE_REVIEW,OPERATIONAL_PAYMENT_HANDOFF_VIEW,'projects.access_all','finance.payment.view','finance.ap.view','finance.ar.view',apView,'finance.client_invoice.view',OPERATIONAL_TAX_REVIEW,OPERATIONAL_ASSET_REVIEW,assetView,OPERATIONAL_PAYROLL_REVIEW,'hr.employment.view'],[]);
    // The real asset adapter requires FINANCE_MANAGER/PROCUREMENT_OFFICER in addition to permissions.
    // Reuse the existing disposable Finance Manager role only for this user; do not broaden grants.
    await db.userRole.create({data:{companyId:company.id,userId:financeEvidenceActor.user.id,roleId:assetReader.role.id}});
    financeEvidenceActor.auth=await sessions.resolve(financeEvidenceActor.credentials.sessionToken);assert.ok(financeEvidenceActor.auth);
    await db.hrCompanyAccess.create({data:{companyId:company.id,userId:financeEvidenceActor.user.id,category:'employment',reasonCode:'OWNER_APPROVED_SCOPE',updatedByUserId:splitChecker.user.id}});
    assert.equal((await wire('reviews/asset',financeEvidenceActor,assetCommand)).reviewPin,assetProposal.reviewPin);
    const janWindow=lockedClose.scope,febWindow={companyId:company.id,periodId:feb.id,from:'2026-02-01',through:'2026-02-28',closedAt:null};
    const financialExports={};const journalCountBeforeExports=await db.glJournal.count();
    for(const [key,route,report,window,command,review] of [
      ['wht','tax','STATUTORY_DECLARED',janWindow,whtBatch,whtReview],
      ['asset','asset','ASSET_PROPOSAL',febWindow,assetBatch,assetBatchReview],
      ['payroll','payroll','PAYROLL_AGGREGATE',janWindow,payrollCommand,payrollGap],
      ['emptyPayroll','payroll','PAYROLL_AGGREGATE',febWindow,emptyPayrollCommand,emptyPayroll]
    ]){
      const cmd={report,period:window,command:{...command,expectedReviewPin:review.reviewPin}};
      const path='reviews/'+route+'/export',r=await wire(path,financeEvidenceActor,cmd);
      assert.equal(r.report,report);assert.equal(r.reviewPin,review.reviewPin);assert.equal(r.periodId,window.periodId);assert.equal(r.rowCount,key==='wht'?6:key==='asset'?5:17);
      assert.deepEqual(await wire(path,financeEvidenceActor,cmd),r);
      await wire(path,financeEvidenceActor,{...cmd,command:{...command,expectedReviewPin:'f'.repeat(64)}},409);
      await wire(path,financeEvidenceActor,{...cmd,command:{...command,expectedReviewPin:null}},422);
      await wire(path,financeEvidenceActor,{...cmd,period:{...window,closedAt:window.closedAt===null?"2026-01-01T00:00:00.000Z":null}},409);
      await wire(path,financeEvidenceActor,{...cmd,period:{...window,companyId:foreign.id}},403);
      await wire(path,readActor,cmd,403);
      for(const denied of [splitMaker.user.employeeId,allowance.id,splitChecker.user.employeeId,'disposable opaque allowance',payrollCommand.statementReference,assetBatch.rows[0].basisReference,whtBatch.rows[0].documentReference])assert.ok(!r.csv.includes(denied));
      financialExports[key]=r;
    }
    assert.match(financialExports.wht.csv,/"CONTROL_TOTAL","WHT_OUTBOUND"/);
    assert.match(financialExports.wht.csv,/"0.21"/);assert.match(financialExports.asset.csv,/"90071992547459.94"/);
    assert.match(financialExports.payroll.csv,/"fullWindowRecordsWithoutMatchingSource","1"/);
    assert.match(financialExports.emptyPayroll.csv,/"fullWindowRecordsWithoutMatchingSource","2"/);
    assert.equal(await db.glJournal.count(),journalCountBeforeExports);
    console.log('ACC05_06_07_EXACT_FINANCIAL_REPORT_EXPORT_NATIVE_PASS');
    await runOperationalRuleBrowser({apiOrigin:'http://127.0.0.1:'+heldApi.getHttpServer().address().port,scope:wireScope,viewer:readActor,
      financialReview:{actor:financeEvidenceActor,january:period.id,february:feb.id,wht:taxCommand.rows[1],whtExtra,asset:assetBatch,payroll:payrollCommand,emptyPayroll:emptyPayrollCommand,exports:financialExports}});
    await db.glPeriod.update({where:{id:feb.id},data:{closedAt:new Date()}});
    await wire('reviews/asset',assetReader,{...assetCommand,expectedReviewPin:assetProposal.reviewPin},403);
    console.log('ACC06_OPERATIONAL_ASSET_REVIEW_NATIVE_PASS');
    await db.hrCompanyAccess.update({where:{id:grant.id},data:{isActive:false,version:2,reasonCode:'ACCESS_REVOKED'}});
    await wire('reviews/payroll',payrollReader,{...payrollCommand,expectedReviewPin:payroll.reviewPin},403);
    await wire('reviews/payroll/post',payrollReader,payrollCommand,404);
    assert.equal(await db.glJournal.count(),3);assert.equal(await db.glJournalDraft.count(),0);
    console.log('ACC07_OPERATIONAL_PAYROLL_CONTROL_REVIEW_NATIVE_PASS');
    // New ACC-D01 writer evidence runs after retained payment/close census.
    const invoiceValidator=await actor(company,'invoicevalidator','SYN_INVOICE_VALIDATOR',
      [apView,'finance.ap.view','finance.ar.view','finance.client_invoice.view',OPERATIONAL_GL_PREVIEW,OPERATIONAL_GL_POST,INVOICE_RULE_REVIEW,INVOICE_VALIDATE,OPERATIONAL_TAX_REVIEW],[a]);
    const mar=await db.glPeriod.create({data:{companyId:company.id,startDate:new Date('2026-03-01'),endDate:new Date('2026-03-31')}});
    const freshAp=await finance.createInvoice({auth:splitMaker.auth},a.id,{supplierId:supplier.id,supplierReference:'SYN-ACC-D01-WRITER',
      invoiceDate:new Date('2026-03-03'),createKey:randomUUID(),lines:[{description:'Disposable exact gross liability',amount:new Prisma.Decimal('37.93')}]});
    await finance.submit({auth:splitMaker.auth},freshAp.id,workflow.workflowCode,randomUUID());
    await finance.approve({auth:splitChecker.auth},freshAp.id,randomUUID(),'Disposable independent AP approval');
    const apWriterRule={...invoiceRule,revisionId:randomUUID(),version:3,effectiveFrom:'2026-03-01',effectiveThrough:'2026-03-31'};
    const apPending=await wire('invoices/rules/prepare',splitMaker,{scope:wireScope,proposal:apWriterRule});
    await wire('invoices/rules/approve',splitChecker,{scope:wireScope,revisionId:apWriterRule.revisionId,expectedProposalPin:apPending.proposalPin,reference:'Disposable March rule'});
    const apSelect={...wireScope,invoiceId:freshAp.id,kind:'AP',revisionId:apWriterRule.revisionId};
    const vPreview=await wire('invoices/validation/preview',invoiceValidator,{selection:apSelect});
    assert.equal(vPreview.invoiceTotal,'37.93');assert.equal(vPreview.accountingValidated,false);assert.equal(vPreview.journalPosted,false);
    const vCmd={selection:apSelect,expectedSourcePin:vPreview.sourcePin,accountingEvidenceReference:'Disposable accounting review of exact gross invoice',taxDisposition:'GROSS_ONLY_NO_SEPARATE_TAX_LINES'};
    await wire('invoices/validate-and-post',splitMaker,vCmd,403); // source maker despite granted validation permission
    await wire('invoices/validate-and-post',readActor,vCmd,403);
    await wire('invoices/validate-and-post',invoiceValidator,{...vCmd,expectedSourcePin:'0'.repeat(64)},409);
    await wire('invoices/validate-and-post',invoiceValidator,{...vCmd,taxDisposition:'UNKNOWN'},422);
    await wire('invoices/validate-and-post',invoiceValidator,{...vCmd,selection:{...apSelect,projectId:b.id}},403);
    const directInvoice=(tx,actor,sel=apSelect,cmd=vCmd)=>tx.$queryRaw`SELECT gl_operational_private.validate_and_post_invoice(${company.id}::uuid,${sel.projectId}::uuid,${actor.auth.userId}::uuid,${actor.auth.sessionId}::uuid,${actor.credentials.sessionToken},${actor.credentials.csrfToken},${sel.invoiceId}::uuid,${sel.kind},${sel.revisionId}::uuid,${cmd.expectedSourcePin},${cmd.accountingEvidenceReference},${cmd.taxDisposition}) AS value`;
    await assert.rejects(asRestricted(tx=>directInvoice(tx,invoiceValidator)),/permission denied/);
    await db.$executeRawUnsafe('GRANT EXECUTE ON FUNCTION gl_operational_private.invoice_plan(uuid,uuid,uuid,uuid,text,text,uuid,text,uuid), gl_operational_private.validate_and_post_invoice(uuid,uuid,uuid,uuid,text,text,uuid,text,uuid,text,text,text) TO erp_acc_gl_disposable');
    await assert.rejects(asRestricted(tx=>tx.$queryRawUnsafe('SELECT * FROM gl_operational_private.invoice_posting_admissions')),/permission denied/);
    await assert.rejects(asRestricted(tx=>directInvoice(tx,invoiceValidator,apSelect,{...vCmd,expectedSourcePin:'0'.repeat(64)})),/OPERATIONAL_GL_WRITER_HOLD/);
    await assert.rejects(asRestricted(async tx=>{
      const row=await directInvoice(tx,invoiceValidator);assert.equal(row[0].value.state,'POSTED');
      throw Error('DISPOSABLE_INVOICE_ROLLBACK');
    }),/DISPOSABLE_INVOICE_ROLLBACK/);
    assert.equal(await db.glJournal.count(),3);
    assert.equal(await db.auditLog.count({where:{entityType:'GL_OPERATIONAL_INVOICE'}}),0);
    const marchBefore=await wire('close/review',closeActor,{companyId:company.id,periodId:mar.id,expectedReviewPin:null});
    assert.equal(marchBefore.invoiceMovement.postedAP,0);
    assert.equal(marchBefore.openingReconciliation.priorPeriodCount,2);assert.equal(marchBefore.openingReconciliation.priorJournalCount,3);
    assert.equal(marchBefore.openingReconciliation.priorDebit,'41.03');assert.equal(marchBefore.openingReconciliation.openingDebit,'35.01');assert.equal(marchBefore.openingReconciliation.endingDebit,'35.01');
    assert.ok(marchBefore.invoiceCensus.rows.some(r=>r.invoiceId===freshAp.id&&r.status==='UNPOSTED_CANDIDATE'&&r.journalPeriodId===null));
    const taxAp=await finance.createInvoice({auth:splitMaker.auth},a.id,{supplierId:supplier.id,supplierReference:'SYN-ACC-D01-HELD-VAT',
      invoiceDate:new Date('2026-03-03'),createKey:randomUUID(),lines:[{description:'Disposable declared VAT evidence only',amount:new Prisma.Decimal('10.02')}]});
    await finance.submit({auth:splitMaker.auth},taxAp.id,workflow.workflowCode,randomUUID());
    await finance.approve({auth:splitChecker.auth},taxAp.id,randomUUID(),'Disposable independently approved VAT source');
    const marchWithTax=await wire('close/review',closeActor,{companyId:company.id,periodId:mar.id,expectedReviewPin:null});
    assert.equal(marchWithTax.invoiceCensus.counts.unpostedAP,marchBefore.invoiceCensus.counts.unpostedAP+1);
    assert.notEqual(marchWithTax.invoiceCensus.censusPin,marchBefore.invoiceCensus.censusPin);
    await wire('close/review',closeActor,{companyId:company.id,periodId:mar.id,expectedReviewPin:marchBefore.reviewPin},409);
    await runOperationalRuleBrowser({apiOrigin:'http://127.0.0.1:'+heldApi.getHttpServer().address().port,scope:wireScope,viewer:readActor,
      invoiceReview:{actor:invoiceValidator,selection:apSelect,total:vPreview.invoiceTotal,expectedPin:vPreview.sourcePin,taxSelection:{...apSelect,invoiceId:taxAp.id},taxTotal:'10.02',closeActor,closePeriodId:mar.id}});
    const apPosted=await wire('invoices/validate-and-post',invoiceValidator,vCmd);
    assert.equal(apPosted.state,'REPLAYED');
    const marchAfter=await wire('close/review',closeActor,{companyId:company.id,periodId:mar.id,expectedReviewPin:null});
    assert.equal(marchAfter.counts.invoiceJournals,1);assert.equal(marchAfter.counts.otherJournals,0);
    assert.equal(marchAfter.openingReconciliation.openingDebit,'35.01');assert.equal(marchAfter.openingReconciliation.endingDebit,'8.94');
    assert.equal(marchAfter.openingReconciliation.rows.find(x=>x.accountId===credit.id).endingDebit,'8.94');
    assert.equal(marchAfter.openingReconciliation.openingBalancesVerified,false);
    assert.equal(marchAfter.invoiceMovement.ap,'37.93');assert.equal(marchAfter.invoiceMovement.totalDebit,'37.93');
    assert.equal(marchAfter.invoiceMovement.sourceCompletenessVerified,false);assert.equal(marchAfter.periodCloseAuthorized,false);
    assert.ok(marchAfter.blockers.includes('INVOICE_POSTING_COMPLETENESS_UNVERIFIED'));
    await wire('close/review',closeActor,{companyId:company.id,periodId:mar.id,expectedReviewPin:marchBefore.reviewPin},409);
    assert.equal(await db.glJournal.count({where:{sourceEventKey:'OPERATIONAL_INVOICE:AP:'+taxAp.id}}),0);
    assert.equal(apPosted.accountingValidated,true);assert.equal(apPosted.statutoryTaxCalculated,false);
    const apJournal=await db.glJournal.findUniqueOrThrow({where:{id:apPosted.journalId},include:{lines:{orderBy:{lineNo:'asc'}}}});
    assert.equal(apJournal.periodId,mar.id);assert.ok(apJournal.sealedAt);
    assert.deepEqual(apJournal.lines.map(l=>[l.accountId,l.projectId,l.side,l.amountSatang]),[[credit.id,a.id,'DEBIT',3793n],[debit.id,a.id,'CREDIT',3793n]]);
    assert.equal((await wire('invoices/validate-and-post',invoiceValidator,vCmd)).journalId,apPosted.journalId);
    await wire('invoices/validate-and-post',invoiceValidator,{...vCmd,accountingEvidenceReference:'Changed evidence'},403);
    await assert.rejects(db.auditLog.deleteMany({where:{entityType:'GL_OPERATIONAL_INVOICE',entityId:apJournal.id}}),/OPERATIONAL_GL_WRITER_HOLD/);
    assert.ok(marchAfter.invoiceCensus.rows.some(r=>r.invoiceId===freshAp.id&&r.status==='POSTED_SELECTED_PERIOD'&&r.journalId===apPosted.journalId));
    assert.ok(marchAfter.invoiceCensus.rows.some(r=>r.invoiceId===taxAp.id&&r.status==='UNPOSTED_CANDIDATE'));
    // A second gross-only invoice legitimately uses the SAME approved rule revision.
    const nextAp=await finance.createInvoice({auth:splitMaker.auth},a.id,{supplierId:supplier.id,supplierReference:'SYN-ACC-D01-SHARED-RULE',invoiceDate:new Date('2026-03-04'),createKey:randomUUID(),lines:[{description:'Disposable second gross liability',amount:new Prisma.Decimal('1.07')}]});
    await finance.submit({auth:splitMaker.auth},nextAp.id,workflow.workflowCode,randomUUID());
    await finance.approve({auth:splitChecker.auth},nextAp.id,randomUUID(),'Disposable independent AP approval');
    const nextSelection={...apSelect,invoiceId:nextAp.id};
    const nextPreview=await wire('invoices/validation/preview',invoiceValidator,{selection:nextSelection});
    const nextPosted=await wire('invoices/validate-and-post',invoiceValidator,{...vCmd,selection:nextSelection,expectedSourcePin:nextPreview.sourcePin});
    assert.equal(nextPosted.state,'POSTED');
    const marchBoth=await wire('close/review',closeActor,{companyId:company.id,periodId:mar.id,expectedReviewPin:null});
    assert.equal(marchBoth.openingReconciliation.endingDebit,'10.01');
    assert.equal(marchBoth.invoiceMovement.postedAP,2);assert.equal(marchBoth.invoiceMovement.ap,'39.00');
    assert.equal(marchBoth.invoiceCensus.counts.postedSelected,2);assert.equal(marchBoth.invoiceCensus.counts.unpostedAP,marchAfter.invoiceCensus.counts.unpostedAP);
    assert.deepEqual(await wire('close/review',closeActor,{companyId:company.id,periodId:mar.id,expectedReviewPin:marchBoth.reviewPin}),marchBoth);
    const marchOpeningExportCmd={companyId:company.id,periodId:mar.id,expectedReviewPin:marchBoth.reviewPin,report:'OPENING_MOVEMENTS'};
    const marchOpeningExport=await wire('close/report/export',closeActor,marchOpeningExportCmd);
    assert.match(marchOpeningExport.csv,/"PRIOR_PERIOD"/);assert.match(marchOpeningExport.csv,/"PRIOR_PERIOD_COUNT"/);
    assert.match(marchOpeningExport.csv,/"10.01"/);assert.match(marchOpeningExport.csv,new RegExp(marchBoth.openingReconciliation.openingPin));
    assert.deepEqual(await wire('close/report/export',closeActor,marchOpeningExportCmd),marchOpeningExport);
    await wire('close/report/export',closeActor,{...marchOpeningExportCmd,expectedReviewPin:marchBefore.reviewPin},409);
    console.log('ACC08_EXACT_OPENING_MOVEMENT_CSV_NATIVE_PASS');

    console.log('ACC08_OPERATIONAL_INVOICE_CANDIDATE_CENSUS_SHARED_RULE_NATIVE_PASS');
    await db.glPeriod.update({where:{id:mar.id},data:{closedAt:new Date()}});
    assert.equal((await wire('invoices/validate-and-post',invoiceValidator,vCmd)).state,'REPLAYED');
    await wire('invoices/validation/preview',invoiceValidator,{selection:apSelect},403);
    assert.equal(await db.glJournal.count(),5);
    console.log('ACC_D01_PROTECTED_AP_VALIDATION_AUTOMATIC_POST_NATIVE_PASS');

    const issuancePeriod=await db.glPeriod.create({data:{companyId:company.id,startDate:new Date(issuanceDay),endDate:new Date(issuanceDay)}});
    const arRule={...invoiceRule,revisionId:randomUUID(),kind:'AR',ruleCode:'SYN_AR_INVOICE',version:1,effectiveFrom:issuanceDay,effectiveThrough:issuanceDay,dateBasis:'ISSUANCE_DATE',eventTimezone:'UTC',debitAccountId:receivable.id,creditAccountId:debit.id};
    const arPending=await wire('invoices/rules/prepare',splitMaker,{scope:wireScope,proposal:arRule});
    await wire('invoices/rules/approve',splitChecker,{scope:wireScope,revisionId:arRule.revisionId,expectedProposalPin:arPending.proposalPin,reference:'Disposable confirmed issuance mapping'});
    const arSelect={...wireScope,invoiceId:freshAr.id,kind:'AR',revisionId:arRule.revisionId};
    await wire('invoices/validation/preview',invoiceValidator,{selection:{...arSelect,invoiceId:arInvoice.id}},403); // legacy approval not issuance
    const arVP=await wire('invoices/validation/preview',invoiceValidator,{selection:arSelect});
    assert.equal(arVP.proposedPostingDate,issuanceDay);assert.equal(arVP.invoiceTotal,'68.07');
    const arCmd={...vCmd,selection:arSelect,expectedSourcePin:arVP.sourcePin,accountingEvidenceReference:'Disposable Accounting validation of confirmed issuance'};
    const beforeArClose=await wire('close/review',closeActor,{companyId:company.id,periodId:issuancePeriod.id,expectedReviewPin:null});
    assert.ok(beforeArClose.invoiceCensus.rows.some(r=>r.invoiceId===freshAr.id&&r.status==='UNPOSTED_CANDIDATE'&&r.journalPeriodId===null));
    const arPosted=await wire('invoices/validate-and-post',invoiceValidator,arCmd);
    assert.equal(arPosted.state,'POSTED');
    const arJournal=await db.glJournal.findUniqueOrThrow({where:{id:arPosted.journalId},include:{lines:{orderBy:{lineNo:'asc'}}}});
    assert.equal(arJournal.periodId,issuancePeriod.id);assert.ok(arJournal.sealedAt);
    assert.deepEqual(arJournal.lines.map(l=>[l.accountId,l.projectId,l.side,l.amountSatang]),[[receivable.id,a.id,'DEBIT',6807n],[debit.id,a.id,'CREDIT',6807n]]);
    assert.equal((await wire('invoices/validate-and-post',invoiceValidator,arCmd)).state,'REPLAYED');
    const arRetained=await db.clientInvoice.findUniqueOrThrow({where:{id:freshAr.id}});
    assert.equal(arRetained.state,'ISSUED');assert.equal(arRetained.approvalInstanceId,null);
    const arClose=await wire('close/review',closeActor,{companyId:company.id,periodId:issuancePeriod.id,expectedReviewPin:null});
    assert.equal(arClose.invoiceMovement.postedAR,1);assert.equal(arClose.invoiceMovement.ar,'68.07');
    assert.equal(arClose.counts.otherJournals,0);assert.equal(arClose.fullLedgerComplete,false);
    assert.equal(arClose.invoiceCensus.counts.postedOther,2);
    assert.ok(arClose.invoiceCensus.rows.some(r=>r.invoiceId===freshAp.id&&r.status==='POSTED_OTHER_PERIOD'&&r.journalPeriodId===mar.id));
    assert.ok(arClose.invoiceCensus.rows.some(r=>r.invoiceId===freshAr.id&&r.status==='POSTED_SELECTED_PERIOD'&&r.journalId===arPosted.journalId));
    await wire('close/review',closeActor,{companyId:company.id,periodId:issuancePeriod.id,expectedReviewPin:beforeArClose.reviewPin},409);
    console.log('ACC08_OPERATIONAL_INVOICE_CENSUS_CROSS_PERIOD_NATIVE_PASS');
    assert.equal(await db.glJournal.count(),6);
    assert.equal(await db.auditLog.count({where:{entityType:'GL_OPERATIONAL_INVOICE',action:'VALIDATE_AND_POST'}}),3);
    console.log('ACC_D01_PROTECTED_AR_ISSUANCE_VALIDATION_AUTOMATIC_POST_NATIVE_PASS');
    // New independent configuration and actual separate declared VAT allocation;
    // only disposable account/policy references, never statutory rate inference.
    const april=await db.glPeriod.create({data:{companyId:company.id,startDate:new Date('2026-04-01'),endDate:new Date('2026-04-30')}});
    const inputVAT=await db.glAccount.create({data:{companyId:company.id,code:'SYN-VAT-IN',name:'Disposable input VAT',accountType:'ASSET'}});
    const outputVAT=await db.glAccount.create({data:{companyId:company.id,code:'SYN-VAT-OUT',name:'Disposable output VAT',accountType:'LIABILITY'}});
    const vatAp=await finance.createInvoice({auth:splitMaker.auth},a.id,{supplierId:supplier.id,supplierReference:'SYN-ACC05-VAT-AP',invoiceDate:new Date('2026-04-03'),createKey:randomUUID(),lines:[{description:'Disposable declared base plus tax',amount:new Prisma.Decimal('106.03')}]});
    await finance.submit({auth:splitMaker.auth},vatAp.id,workflow.workflowCode,randomUUID());
    await finance.approve({auth:splitChecker.auth},vatAp.id,randomUUID(),'Disposable independent source approval');
    const vatRule={...invoiceRule,revisionId:randomUUID(),version:4,effectiveFrom:'2026-04-01',effectiveThrough:'2026-04-30',taxPolicyReference:'Disposable explicit input VAT allocation reference',vatAllocation:{treatment:'VAT_INPUT',accountId:inputVAT.id}};
    const vatSelection={...wireScope,invoiceId:vatAp.id,kind:'AP',revisionId:vatRule.revisionId};
    const vatEvidence={documentReference:'Disposable declared VAT invoice AP',documentDate:'2026-04-03',base:'100.01',tax:'6.02'};
    await wire('invoices/rules/prepare',splitMaker,{scope:wireScope,proposal:{...vatRule,vatAllocation:{treatment:'VAT_OUTPUT',accountId:inputVAT.id}}},422);
    await wire('invoices/rules/prepare',splitMaker,{scope:wireScope,proposal:{...vatRule,vatAllocation:{treatment:'VAT_INPUT',accountId:credit.id}}},422);
    const vatPending=await wire('invoices/rules/prepare',splitMaker,{scope:wireScope,proposal:vatRule});
    assert.deepEqual(vatPending.vatAllocation,vatRule.vatAllocation);
    const vatApprove={scope:wireScope,revisionId:vatRule.revisionId,expectedProposalPin:vatPending.proposalPin,reference:'Disposable independent exact VAT rule approval'};
    await wire('invoices/vat/preview',invoiceValidator,{selection:vatSelection,evidence:vatEvidence},403);
    await wire('invoices/rules/approve',splitMaker,vatApprove,403);
    await wire('invoices/rules/approve',splitChecker,{...vatApprove,expectedProposalPin:'0'.repeat(64)},403);
    await runOperationalRuleBrowser({apiOrigin:'http://127.0.0.1:'+heldApi.getHttpServer().address().port,scope:wireScope,maker:splitMaker,checker:splitChecker,viewer:readActor,
      vatRuleReview:{proposal:vatRule,reference:vatApprove.reference,expectedPin:vatPending.proposalPin}});
    const vatApproved=await wire('invoices/rules/approve',splitChecker,vatApprove);
    assert.deepEqual(vatApproved.vatAllocation,vatRule.vatAllocation);assert.equal(vatApproved.state,'APPROVED');
    assert.deepEqual(await wire('invoices/rules/approve',splitChecker,vatApprove),vatApproved);
    await wire('invoices/validation/preview',invoiceValidator,{selection:vatSelection},403); // no gross-only bypass
    await wire('invoices/vat/preview',invoiceValidator,{selection:vatSelection,evidence:{...vatEvidence,tax:'6.01'}},403);
    const vatPreview=await wire('invoices/vat/preview',invoiceValidator,{selection:vatSelection,evidence:vatEvidence});
    assert.equal(vatPreview.invoiceTotal,'106.03');assert.equal(vatPreview.accountingValidated,false);assert.equal(vatPreview.taxDocumentVerified,false);
    assert.deepEqual(vatPreview.lines.map(l=>[l.accountId,l.side,l.amount]),[[credit.id,'DEBIT','100.01'],[debit.id,'CREDIT','106.03'],[inputVAT.id,'DEBIT','6.02']]);
    const vatCmd={selection:vatSelection,evidence:vatEvidence,expectedTaxReviewPin:vatPreview.taxReviewPin,accountingEvidenceReference:'Disposable explicit Accounting VAT validation',taxDisposition:'DECLARED_VAT_SEPARATE_LINES'};
    await wire('invoices/vat/validate-and-post',splitMaker,vatCmd,403);
    await wire('invoices/vat/validate-and-post',invoiceValidator,{...vatCmd,expectedTaxReviewPin:'0'.repeat(64)},409);
    await wire('invoices/vat/validate-and-post',invoiceValidator,{...vatCmd,evidence:{...vatEvidence,documentReference:'Changed document'}},409);
    await wire('invoices/vat/validate-and-post',invoiceValidator,{...vatCmd,evidence:{...vatEvidence,tax:'0.00'}},422);
    await wire('invoices/vat/validate-and-post',invoiceValidator,{...vatCmd,selection:{...vatSelection,projectId:b.id}},403);
    const rawVat=(tx,v=vatCmd)=>tx.$queryRaw`SELECT gl_operational_private.validate_and_post_invoice_vat(${company.id}::uuid,${v.selection.projectId}::uuid,${invoiceValidator.auth.userId}::uuid,${invoiceValidator.auth.sessionId}::uuid,${invoiceValidator.credentials.sessionToken},${invoiceValidator.credentials.csrfToken},${v.selection.invoiceId}::uuid,${v.selection.kind},${v.selection.revisionId}::uuid,${JSON.stringify(v.evidence)}::jsonb,${v.expectedTaxReviewPin},${v.accountingEvidenceReference}) AS value`;
    await assert.rejects(asRestricted(tx=>rawVat(tx)),/permission denied/);
    await db.$executeRawUnsafe('GRANT EXECUTE ON FUNCTION gl_operational_private.invoice_vat_plan(uuid,uuid,uuid,uuid,text,text,uuid,text,uuid,jsonb),gl_operational_private.validate_and_post_invoice_vat(uuid,uuid,uuid,uuid,text,text,uuid,text,uuid,jsonb,text,text) TO erp_acc_gl_disposable');
    await assert.rejects(asRestricted(tx=>directInvoice(tx,invoiceValidator,vatSelection,{...vCmd,expectedSourcePin:vatPreview.sourcePin})),/OPERATIONAL_GL_WRITER_HOLD/);
    await assert.rejects(asRestricted(async tx=>{assert.equal((await rawVat(tx))[0].value.state,'POSTED');throw Error('DISPOSABLE_VAT_ROLLBACK');}),/DISPOSABLE_VAT_ROLLBACK/);
    assert.equal(await db.glJournal.count(),6);assert.equal(await db.auditLog.count({where:{entityType:'GL_OPERATIONAL_INVOICE'}}),3);
    const vatBefore=await wire('close/review',closeActor,{companyId:company.id,periodId:april.id,expectedReviewPin:null});
    await runOperationalRuleBrowser({apiOrigin:'http://127.0.0.1:'+heldApi.getHttpServer().address().port,scope:wireScope,viewer:readActor,
      vatPostingReview:{actor:invoiceValidator,selection:vatSelection,evidence:vatEvidence,command:vatCmd,total:vatPreview.invoiceTotal}});
    const postedVAT=await wire('invoices/vat/validate-and-post',invoiceValidator,vatCmd);
    assert.equal(postedVAT.state,'REPLAYED');assert.equal(postedVAT.accountingValidated,true);assert.equal(postedVAT.statutoryTaxCalculated,false);assert.equal(postedVAT.taxDocumentVerified,false);
    const vatJournal=await db.glJournal.findUniqueOrThrow({where:{id:postedVAT.journalId},include:{lines:{orderBy:{lineNo:'asc'}}}});
    assert.deepEqual(vatJournal.lines.map(l=>[l.accountId,l.projectId,l.side,l.amountSatang]),[[credit.id,a.id,'DEBIT',10001n],[debit.id,a.id,'CREDIT',10603n],[inputVAT.id,a.id,'DEBIT',602n]]);
    const vatClose=await wire('close/review',closeActor,{companyId:company.id,periodId:april.id,expectedReviewPin:null});
    assert.equal(vatClose.openingReconciliation.priorJournalCount,5);assert.equal(vatClose.openingReconciliation.priorDebit,'80.03');assert.equal(vatClose.openingReconciliation.openingDebit,'10.01');
    assert.equal(vatClose.openingReconciliation.rows.find(x=>x.accountId===inputVAT.id).openingDebit,'0.00');assert.equal(vatClose.openingReconciliation.rows.find(x=>x.accountId===inputVAT.id).endingDebit,'6.02');
    assert.equal(vatClose.ledgerMovement.journalCount,1);assert.equal(vatClose.ledgerMovement.admittedLineCount,3);
    assert.equal(vatClose.ledgerMovement.totalDebit,'106.03');assert.equal(vatClose.ledgerMovement.totalCredit,'106.03');
    assert.deepEqual(vatClose.ledgerMovement.rows.filter(x=>x.accountId===inputVAT.id).map(x=>[x.invoiceDebit,x.invoiceCredit,x.paymentDebit]),[['6.02','0.00','0.00']]);
    assert.equal(vatClose.invoiceMovement.ap,'106.03');assert.equal(vatClose.invoiceMovement.vatInput,'6.02');assert.equal(vatClose.invoiceMovement.postedVATInput,1);assert.equal(vatClose.invoiceMovement.vatOutput,'0.00');
    assert.equal(vatClose.vatCoverage.rows.length,1);
    assert.deepEqual(vatClose.vatCoverage.rows.map(r=>[r.treatment,r.taxAccountId,r.base,r.amount]),[['VAT_INPUT',inputVAT.id,'100.01','6.02']]);
    const postedVatCmd={companyId:company.id,periodId:april.id,expectedReviewPin:vatClose.reviewPin,report:'VAT_POSTED_ALLOCATIONS'};
    const postedVatExport=await wire('close/report/export',closeActor,postedVatCmd);
    assert.equal(postedVatExport.rowCount,1);assert.match(postedVatExport.csv,/"106.03","100.01","6.02"/);
    assert.deepEqual(await wire('close/report/export',closeActor,postedVatCmd),postedVatExport);
    await wire('close/report/export',closeActor,{...postedVatCmd,expectedReviewPin:vatBefore.reviewPin},409);
    await wire('close/report/export',readActor,postedVatCmd,403);
    assert.equal(vatClose.periodCloseAuthorized,false);await wire('close/review',closeActor,{companyId:company.id,periodId:april.id,expectedReviewPin:vatBefore.reviewPin},409);
    await db.glPeriod.update({where:{id:april.id},data:{closedAt:new Date()}});
    assert.equal((await wire('invoices/vat/validate-and-post',invoiceValidator,vatCmd)).state,'REPLAYED');
    await wire('invoices/vat/validate-and-post',invoiceValidator,{...vatCmd,accountingEvidenceReference:'Different review'},403);
    console.log('ACC05_PROTECTED_AP_VAT_ALLOCATION_NATIVE_PASS');

    // Independent Project B issued AR with distinct approved output VAT rule.
    const makerB=await actor(company,'vatmakerb','SYN_SPLIT_MAKER',[],[b]);
    const checkerB=await actor(company,'vatcheckerb','FINANCE_MANAGER',[],[b]);
    const validatorB=await actor(company,'vatvalidatorb','SYN_INVOICE_VALIDATOR',[],[b]);
    const confirmerB=await actor(company,'vatconfirmerb','MANAGEMENT',[],[b]);
    const issuerB=await actor(company,'vatissuerb','FINANCE_OFFICER',[],[b]);
    const vatAr=await clientFinance.create({auth:makerB.auth},b.id,{customerId:b.customerId,invoiceDate:new Date('2026-01-04'),createKey:randomUUID(),lines:[{description:'Disposable output VAT source',amount:new Prisma.Decimal('207.09')}]});
    const docB=await db.document.create({data:{companyId:company.id,documentTypeId:docType.id,fileName:'disposable-vat-b.pdf',storageProvider:'LOCAL',storageKey:randomUUID(),mimeType:'application/pdf',fileSizeBytes:12,uploadedByUserId:confirmerB.user.id,checksum:'b'.repeat(64)}});
    await db.documentLink.create({data:{documentId:docB.id,entityType:'PROJECT',entityId:b.id,linkedByUserId:confirmerB.user.id}});
    const bSel={projectId:b.id,invoiceId:vatAr.id,sourceDocumentIds:[docB.id]},bPreview=await confirmationService.preview({auth:confirmerB.auth},bSel);
    const bConfirmed=await confirmationService.confirm({auth:confirmerB.auth},{...bSel,expectedSnapshotHash:bPreview.snapshotHash,requestKey:randomUUID()});
    const bIssued=await issuanceService.issue({auth:issuerB.auth},{projectId:b.id,invoiceId:vatAr.id,confirmationId:bConfirmed.id,expectedSnapshotHash:bConfirmed.snapshotHash,requestKey:randomUUID()});
    const bDay=bIssued.issuedAt.slice(0,10);assert.equal(bDay,issuanceDay);
    const bScope={companyId:company.id,projectId:b.id},arVatRule={...arRule,revisionId:randomUUID(),ruleCode:'SYN_AR_VAT_B',taxPolicyReference:'Disposable explicit output VAT allocation reference',vatAllocation:{treatment:'VAT_OUTPUT',accountId:outputVAT.id}};
    const bPending=await wire('invoices/rules/prepare',makerB,{scope:bScope,proposal:arVatRule});
    await wire('invoices/rules/approve',checkerB,{scope:bScope,revisionId:arVatRule.revisionId,expectedProposalPin:bPending.proposalPin,reference:'Disposable independent output VAT approval'});
    const bVATSelection={...bScope,invoiceId:vatAr.id,kind:'AR',revisionId:arVatRule.revisionId},bEvidence={documentReference:'Disposable issued AR VAT evidence',documentDate:bDay,base:'200.01',tax:'7.08'};
    const bVATPreview=await wire('invoices/vat/preview',validatorB,{selection:bVATSelection,evidence:bEvidence});
    assert.equal(bVATPreview.proposedPostingDate,bDay);
    const bVATCmd={...vatCmd,selection:bVATSelection,evidence:bEvidence,expectedTaxReviewPin:bVATPreview.taxReviewPin};
    const bVATPosted=await wire('invoices/vat/validate-and-post',validatorB,bVATCmd);
    const bVATJournal=await db.glJournal.findUniqueOrThrow({where:{id:bVATPosted.journalId},include:{lines:{orderBy:{lineNo:'asc'}}}});
    assert.deepEqual(bVATJournal.lines.map(l=>[l.accountId,l.projectId,l.side,l.amountSatang]),[[receivable.id,b.id,'DEBIT',20709n],[debit.id,b.id,'CREDIT',20001n],[outputVAT.id,b.id,'CREDIT',708n]]);
    assert.equal((await wire('invoices/vat/validate-and-post',validatorB,bVATCmd)).state,'REPLAYED');
    const bVATClose=await wire('close/review',closeActor,{companyId:company.id,periodId:issuancePeriod.id,expectedReviewPin:null});
    assert.equal(bVATClose.invoiceMovement.ar,'275.16');assert.equal(bVATClose.invoiceMovement.vatOutput,'7.08');assert.equal(bVATClose.invoiceMovement.postedVATOutput,1);assert.equal(bVATClose.invoiceMovement.vatInput,'0.00');
    assert.equal(bVATClose.vatCoverage.rows.length,1);
    assert.deepEqual(bVATClose.vatCoverage.rows.map(r=>[r.treatment,r.taxAccountId,r.base,r.amount]),[['VAT_OUTPUT',outputVAT.id,'200.01','7.08']]);
    const outputExport=await wire('close/report/export',closeActor,{companyId:company.id,periodId:issuancePeriod.id,expectedReviewPin:bVATClose.reviewPin,report:'VAT_POSTED_ALLOCATIONS'});
    assert.match(outputExport.csv,/"VAT_OUTPUT"/);assert.match(outputExport.csv,/"7.08"/);
    console.log('ACC05_ACC08_POSTED_VAT_CENSUS_EXPORT_NATIVE_PASS');
    assert.equal(bVATClose.fullLedgerComplete,false);assert.equal(await db.glJournal.count(),8);assert.equal(await db.auditLog.count({where:{entityType:'GL_OPERATIONAL_INVOICE'}}),5);
    assert.equal(bVATClose.ledgerMovement.rows.find(x=>x.accountId===outputVAT.id).invoiceCredit,'7.08');
    assert.equal(bVATClose.openingReconciliation.gapWindows,1);assert.equal(bVATClose.openingReconciliation.priorJournalCount,6);assert.equal(bVATClose.openingReconciliation.priorDebit,'186.06');
    assert.equal(bVATClose.openingReconciliation.initialBalanceVerified,false);
    // Approve an additional event in the recorded calendar gap; no posting,
    // period creation or change to the previous admitted journal movements.
    await payments.submit({auth:splitMaker.auth},gapPayment.id,payWorkflow.workflowCode,randomUUID());
    await payments.approve({auth:splitChecker.auth},gapPayment.id,randomUUID(),'Disposable approved uncovered payment date');
    const gapCloseCmd={companyId:company.id,periodId:issuancePeriod.id,expectedReviewPin:null};
    await wire('close/review',closeActor,{...gapCloseCmd,expectedReviewPin:bVATClose.reviewPin},409);
    const gapClose=await wire('close/review',closeActor,gapCloseCmd);
    assert.equal(gapClose.paymentCoverage.approvedCount,bVATClose.paymentCoverage.approvedCount+1);
    assert.equal(gapClose.paymentCoverage.coveredCount,bVATClose.paymentCoverage.coveredCount);
    assert.equal(gapClose.paymentCoverage.unassignedCount,bVATClose.paymentCoverage.unassignedCount+1);
    assert.ok(gapClose.paymentCoverage.rows.some(p=>p.paymentId===gapPayment.id&&p.projectId===a.id&&p.date===gapDate&&p.amount==='0.01'));
    assert.ok(gapClose.blockers.includes('PAYMENT_DATES_OUTSIDE_RECORDED_PERIODS'));
    assert.deepEqual(gapClose.ledgerMovement,bVATClose.ledgerMovement);assert.equal(gapClose.fullLedgerComplete,false);assert.equal(await db.glJournal.count(),8);
    assert.deepEqual(await wire('close/review',closeActor,{...gapCloseCmd,expectedReviewPin:gapClose.reviewPin}),gapClose);
    // Same January payment evidence, but an approved later allocation changed
    // the CURRENT invoice balance. Never present it as the January closing balance.
    await wire('close/allocations/review',closeActor,{...allocationCmd,expectedReviewPin:allocationReview.reviewPin},409);
    const laterAllocation=await wire('close/allocations/review',closeActor,allocationCmd);
    const laterAP=laterAllocation.invoices.find(i=>i.invoiceId===apInvoice.id);
    assert.equal(laterAllocation.handoffPin,allocationReview.handoffPin);
    assert.equal(laterAP.periodAllocated,'11.01');assert.equal(laterAP.otherCurrentApprovedAllocated,'0.01');assert.equal(laterAP.currentApprovedAllocated,'11.02');assert.equal(laterAP.currentOutstanding,'9.99');
    assert.equal(laterAllocation.periodEndBalancesVerified,false);assert.equal(laterAllocation.periodCloseAuthorized,false);
    await wire('close/allocations/export',closeActor,{...allocationCmd,expectedReviewPin:allocationReview.reviewPin,report:'AP_AR_CURRENT_BALANCES'},409);
    const updatedBalanceCsv=await wire('close/allocations/export',closeActor,{...allocationCmd,expectedReviewPin:laterAllocation.reviewPin,report:'AP_AR_CURRENT_BALANCES'});
    assert.notEqual(updatedBalanceCsv.sha256,exports.AP_AR_CURRENT_BALANCES.sha256);
    assert.deepEqual(laterAllocation.outbound,allocationReview.outbound);assert.equal(await db.glJournal.count(),8);

    // The already-established test-only synthetic ledger composition creates
    // actual immutable non-empty draft history. It is not an operational
    // accounting admission, a production permission seed, or a new writer.
    const {SyntheticLedgerService}=require('./dist/accounting/synthetic-ledger.service.js');
    for(const permissionCode of ['accounting.synthetic.draft','accounting.synthetic.post','accounting.synthetic.mapping'])
     await db.permission.upsert({where:{permissionCode},update:{},create:{permissionCode,moduleCode:'SYNTHETIC_ACCOUNTING'}});
    const draftMaker=await actor(company,'draftcensusmaker','SYN_DRAFT_CENSUS_MAKER',['accounting.synthetic.draft','accounting.synthetic.mapping'],[]);
    const draftChecker=await actor(company,'draftcensuschecker','SYN_DRAFT_CENSUS_CHECKER',['accounting.synthetic.post'],[]);
    const syntheticRevision=randomUUID();
    const synthetic=new SyntheticLedgerService(db,app.get(AuditService),{companyId:company.id,ruleRevisionId:syntheticRevision});
    await synthetic.registerMapping(draftMaker.auth,{ruleCode:'SYNTHETIC-DRAFT-CENSUS',version:1,mapping:{debitAccountIds:[debit.id],creditAccountIds:[credit.id]}});
    const may=await db.glPeriod.create({data:{companyId:company.id,startDate:new Date('2026-05-01'),endDate:new Date('2026-05-31')}});
    const june=await db.glPeriod.create({data:{companyId:company.id,startDate:new Date('2026-06-01'),endDate:new Date('2026-06-30')}});
    const mayCmd={companyId:company.id,periodId:may.id,expectedReviewPin:null},juneCmd={...mayCmd,periodId:june.id};
    const beforeDrafts=await wire('close/review',closeActor,mayCmd);
    const draftCommand=(periodId,postingDate,sourceEventKey='SYNTHETIC:'+randomUUID())=>({sourceEventKey,periodId,ruleRevisionId:syntheticRevision,postingDate,lines:[{accountId:debit.id,projectId:null,side:'DEBIT',amount:'9876.54'},{accountId:credit.id,projectId:null,side:'CREDIT',amount:'9876.54'}]});
    const moving=draftCommand(may.id,'2026-05-03'),stay=draftCommand(may.id,'2026-05-04'),toSeal=draftCommand(may.id,'2026-05-05');
    const movingId=randomUUID(),stayId=randomUUID(),sealedId=randomUUID(),newId=randomUUID();
    for(const [draftId,command] of [[movingId,moving],[stayId,stay],[sealedId,toSeal]])await synthetic.saveDraft(draftMaker.auth,{draftId,expectedVersion:0,command});
    const three=await wire('close/review',closeActor,mayCmd);
    assert.equal(three.draftCoverage.selectedVersions,3);assert.equal(three.draftCoverage.latestUnlinked,3);assert.equal(three.counts.unpostedDrafts,3);
    await wire('close/review',closeActor,{...mayCmd,expectedReviewPin:beforeDrafts.reviewPin},409);
    const sealed=await synthetic.postDraft(draftChecker.auth,sealedId,1);
    assert.deepEqual(await synthetic.postDraft(draftChecker.auth,sealedId,1),sealed);
    const sealReview=await wire('close/review',closeActor,mayCmd);
    assert.equal(sealReview.draftCoverage.latestSealed,1);assert.equal(sealReview.counts.unpostedDrafts,2);
    assert.equal(sealReview.ledgerMovement.heldSealedJournalCount,1);assert.equal(sealReview.ledgerMovement.admittedJournalCount,0);
    assert.equal(sealReview.ledgerMovement.totalDebit,'0.00');
    await synthetic.saveDraft(draftMaker.auth,{draftId:newId,expectedVersion:1,command:draftCommand(june.id,'2026-06-02',moving.sourceEventKey)});
    await assert.rejects(synthetic.postDraft(draftChecker.auth,movingId,1));
    const mayReview=await wire('close/review',closeActor,mayCmd),juneReview=await wire('close/review',closeActor,juneCmd);
    assert.deepEqual([mayReview.draftCoverage.selectedVersions,mayReview.draftCoverage.supersededSelected,mayReview.draftCoverage.latestSelected,mayReview.draftCoverage.latestUnlinked,mayReview.draftCoverage.latestSealed,mayReview.counts.unpostedDrafts],[3,1,2,1,1,1]);
    assert.equal(juneReview.draftCoverage.selectedVersions,1);assert.equal(juneReview.counts.unpostedDrafts,1);
    assert.notEqual(mayReview.draftCoverage.censusPin,sealReview.draftCoverage.censusPin);
    await wire('close/review',closeActor,{...mayCmd,expectedReviewPin:sealReview.reviewPin},409);
    assert.deepEqual(await wire('close/review',closeActor,{...mayCmd,expectedReviewPin:mayReview.reviewPin}),mayReview);
    const draftReport=await wire('close/report/export',closeActor,{...mayCmd,expectedReviewPin:mayReview.reviewPin,report:'LEDGER_MOVEMENTS'});
    assert.match(draftReport.csv,/"DRAFT_COUNT"/);assert.match(draftReport.csv,/"superseded_draft_versions"/);
    for(const secret of [movingId,stayId,sealedId,newId,sealed.id,moving.sourceEventKey,'9876.54']){
     assert.ok(!JSON.stringify(mayReview).includes(secret));assert.ok(!draftReport.csv.includes(secret));
    }
    assert.equal(await db.glJournalDraft.count(),4);assert.equal(await db.glJournal.count(),9);
    assert.equal(mayReview.periodCloseAuthorized,false);assert.equal(mayReview.fullLedgerComplete,false);
    console.log('ACC08_NONEMPTY_RECORD_DRAFT_HISTORY_NATIVE_PASS');
    console.log('ACC08_SETTLEMENT_CURRENT_BALANCE_CROSS_PERIOD_RECHECK_NATIVE_PASS');
    console.log('ACC08_APPROVED_PAYMENT_PERIOD_COVERAGE_NATIVE_PASS');
    console.log('ACC08_RECORDED_OPENING_ROLLFORWARD_CROSS_PERIOD_NATIVE_PASS');console.log('ACC08_INDEPENDENT_RECORDED_JOURNAL_CENSUS_ACCOUNT_MOVEMENT_NATIVE_PASS');console.log('ACC05_PROTECTED_AR_VAT_ALLOCATION_NATIVE_PASS');console.log('ACC08_PROTECTED_VAT_MOVEMENT_RECONCILIATION_NATIVE_PASS');

    // Independent review of #553. Outcomes are collected before asserting so
    // one failing case cannot hide another. Runs last: earlier censuses are exact.
    // A later year than any earlier fixture: document numbers cannot go back.
    const racePeriod=await db.glPeriod.create({data:{companyId:company.id,startDate:new Date('2028-06-01'),endDate:new Date('2028-06-30')}});
    const raceRule={...proposal,revisionId:randomUUID(),ruleCode:'SYN_PAYMENT_RACE',effectiveFrom:'2028-06-01',effectiveThrough:'2028-06-30'};
    const racePrepared=await rules.prepare(splitMaker.auth,splitMaker.credentials,a.id,raceRule);
    await rules.approve(splitChecker.auth,splitChecker.credentials,a.id,raceRule.revisionId,racePrepared.proposalPin,reference);
    const canceller=await actor(company,'canceller','SYN_CANCELLER',['finance.payment.view','finance.payment.cancel','finance.ap.view'],[a]);
    const raceInvoice=await finance.createInvoice({auth:splitMaker.auth},a.id,{supplierId:supplier.id,supplierReference:'SYN-RACE',invoiceDate:new Date('2028-06-01'),createKey:randomUUID(),lines:[{description:'Synthetic race source',amount:new Prisma.Decimal('20.00')}]});
    await finance.submit({auth:splitMaker.auth},raceInvoice.id,workflow.workflowCode,randomUUID());
    await finance.approve({auth:splitChecker.auth},raceInvoice.id,randomUUID(),'Disposable approved race source');
    const racePayment=async()=>{
      const row=await payments.createAllocated({auth:splitMaker.auth},a.id,{...input,paymentDate:new Date('2028-06-10'),amount:new Prisma.Decimal('1.00'),createKey:randomUUID()},{targetType:'SUPPLIER_INVOICE',targetId:raceInvoice.id});
      await payments.submit({auth:splitMaker.auth},row.id,payWorkflow.workflowCode,randomUUID());
      await payments.approve({auth:splitChecker.auth},row.id,randomUUID(),'Disposable approved race payment');
      return row.id;
    };
    const lockWait=async()=>{
      for(let i=0;i<60;i++){
        const [row]=await db.$queryRaw`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND cardinality(pg_blocking_pids(pid))>0`;
        if(row.n>0)return;
        await new Promise(r=>setTimeout(r,50));
      }
      throw Error('ACC01_RACE_LOCK_WAIT_NOT_OBSERVED');
    };
    const succeeded=promise=>promise.then(()=>true,()=>false);
    // Real PaymentService.cancel; optionally held open after its writes.
    const cancelPayment=(id,held)=>{
      let service=payments;
      if(held){
        const prisma=new Proxy(db,{get:(target,key)=>key==='$transaction'?(work,options)=>target.$transaction(async tx=>{
          const result=await work(tx);held.written();await held.release;return result;
        },options):typeof target[key]==='function'?target[key].bind(target):target[key]});
        service=Object.create(payments,{prisma:{value:prisma}});
      }
      return succeeded(service.cancel({auth:canceller.auth},id,randomUUID(),'Concurrent synthetic cancellation'));
    };
    async function race(order,size){
      const ids=[];for(let i=0;i<size;i++)ids.push(await racePayment());
      const chosen=ids.map(paymentId=>({...selection,paymentId}));
      let target,cancelled,appended=0;
      const engine=new OperationalGlPostingService(db,app.get(ProjectAccessService),{plan:(...args)=>writer.plan(...args),append:async(...args)=>{
        if(++appended===1){
          // Every plan has been read. In a batch, cancel a later member.
          target=ids.find(id=>id!==args[3].paymentId)??ids[0];
          if(order==='CANCEL_COMMITTED'){cancelled=cancelPayment(target);await cancelled;}
          if(order==='CANCEL_OPEN'){
            let written,release;const wrote=new Promise(r=>{written=r;}),gate=new Promise(r=>{release=r;});
            cancelled=cancelPayment(target,{written,release:gate});
            await Promise.race([wrote,cancelled]);
            void lockWait().catch(()=>{}).finally(release);
          }
        }
        const id=await writer.append(...args);
        if(order==='CANCEL_AFTER_APPEND'&&appended===size){cancelled=cancelPayment(target);await lockWait();}
        return id;
      }});
      const posted=size===1
        ?await configured.preview(postActor.auth,chosen[0],postActor.credentials).then(p=>succeeded(engine.post(postActor.auth,chosen[0],p.reviewPin,postActor.credentials)))
        :await configured.previewBatch(postActor.auth,chosen,postActor.credentials).then(p=>succeeded(engine.postBatch(postActor.auth,chosen,p.batchReviewPin,postActor.credentials)));
      const outcome={order,size,cancelled:await cancelled,posted};
      outcome.state=(await db.payment.findUniqueOrThrow({where:{id:target},select:{state:true}})).state;
      outcome.sealed=await db.glJournal.count({where:{sourceEventKey:{in:ids.map(id=>'OPERATIONAL_PAYMENT:'+id)},sealedAt:{not:null}}});
      return {outcome,ids};
    }
    const observed={races:[]},expected={races:[]};let postedPaymentId;
    for(const size of [1,2])for(const order of ['CANCEL_COMMITTED','CANCEL_OPEN','CANCEL_AFTER_APPEND']){
      const result=await race(order,size),late=order==='CANCEL_AFTER_APPEND';
      observed.races.push(result.outcome);
      expected.races.push({order,size,cancelled:!late,posted:late,state:late?'APPROVED':'CANCELLED',sealed:late?size:0});
      if(late)postedPaymentId=result.ids[0];
    }
    const pinAt=zone=>db.$transaction(async tx=>{
      await tx.$executeRaw`SELECT set_config('TimeZone',${zone},true)`;
      return (await writer.plan(tx,postActor.auth,postActor.credentials,{...selection,paymentId:postedPaymentId})).sourcePin;
    },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
    observed.zoneIndependentPin=(await pinAt('UTC'))===(await pinAt('Asia/Bangkok'));expected.zoneIndependentPin=true;
    // A caller holding only EXECUTE shadows a built-in type through pg_temp.
    // A new connection is required: compiled functions keep resolved types.
    const intruder=new PrismaService();
    try{
      observed.shadowedType=await intruder.$transaction(async tx=>{
        await tx.$executeRawUnsafe('SET LOCAL ROLE erp_acc_gl_disposable');
        await tx.$executeRawUnsafe("CREATE FUNCTION pg_temp.intrude(v pg_catalog.jsonb) RETURNS boolean LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'CALLER_CODE_RAN_AS_%',current_user; END$$");
        await tx.$executeRawUnsafe('CREATE DOMAIN pg_temp.jsonb AS pg_catalog.jsonb CHECK(pg_temp.intrude(VALUE))');
        await tx.$queryRawUnsafe('SELECT gl_operational_private.append_payment(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)::text');
        return 'ACCEPTED';
      },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable}).catch(error=>/CALLER_CODE_RAN_AS_\w+|OPERATIONAL_GL_WRITER_HOLD/.exec(String(error.message))?.[0]??String(error.message));
    }finally{await intruder.$disconnect();}
    expected.shadowedType='OPERATIONAL_GL_WRITER_HOLD';
    observed.unsafeSearchPath=await db.$queryRaw`SELECT n.nspname||'.'||p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE (n.nspname='gl_operational_private' OR n.nspname='public' AND p.proname IN ('gl_journal_insert_guard','gl_line_insert_guard','gl_journal_seal_guard','gl_require_sealed','gl_draft_post_guard','gl_draft_seal_guard'))
      AND NOT coalesce('search_path=pg_catalog, pg_temp'=ANY(p.proconfig),false) ORDER BY 1`;
    expected.unsafeSearchPath=[];
    // Table-owner reversal attempts; each transaction is always rolled back.
    const reversal=journalId=>db.$transaction(async tx=>{
      await tx.glJournal.create({data:{companyId:company.id,periodId:racePeriod.id,ruleRevisionId:syntheticRevision,sourceEventKey:'SYNTHETIC:'+randomUUID(),sourceType:'SYNTHETIC_GENERAL',postingDate:new Date('2028-06-10'),actorUserId:postActor.user.id,reversesJournalId:journalId}});
      throw Error('REVERSAL_ACCEPTED');
    }).catch(error=>/REVERSAL_ACCEPTED|OPERATIONAL_GL_WRITER_HOLD/.exec(String(error.message))?.[0]??String(error.message));
    const journalOf=sourceType=>db.glJournal.findFirstOrThrow({where:{companyId:company.id,sourceType,sealedAt:{not:null},reversesJournalId:null}});
    observed.reversals=[];expected.reversals=['OPERATIONAL_GL_WRITER_HOLD','OPERATIONAL_GL_WRITER_HOLD','REVERSAL_ACCEPTED'];
    for(const sourceType of ['OPERATIONAL_PAYMENT_APPROVED','OPERATIONAL_INVOICE_ACCRUAL','SYNTHETIC_GENERAL'])observed.reversals.push(await reversal((await journalOf(sourceType)).id));
    assert.deepEqual(observed,expected);
    console.log('ACC01_PAYMENT_CANCEL_POST_RACE_NATIVE_PASS');console.log('ACC01_OPERATIONAL_WRITER_ISOLATION_NATIVE_PASS');
  } finally { try { if(heldApi)await heldApi.close(); } finally { await app.close(); } }
  console.log('ACC_EXPANSION_R15_NATIVE_PASS');
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  run().catch(error=>{ console.error(error); process.exitCode=1; });
}
