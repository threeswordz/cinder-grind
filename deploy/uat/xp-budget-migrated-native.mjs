import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
require('reflect-metadata');
const { Prisma } = require('@prisma/client');
const { PrismaService } = require('./dist/prisma/prisma.service.js');
const { receivingFixture } = require('./dist/inventory/receiving-test-fixture.js');
const { FinanceService } = require('./dist/finance/finance.service.js');
const { ClientInvoiceService } = require('./dist/finance/client-invoice.service.js');
const { PurchaseOrderService } = require('./dist/procurement/purchase-order.service.js');
const { createConsolidatedPo } = require('./dist/procurement/xp-po-create.js');
const { submitConsolidatedPoHeldXpBudget,submitConsolidatedPo,reviseConsolidatedPo,editConsolidatedPoDraft } = require('./dist/procurement/xp-po-lifecycle.js');
const { transitionXpPur10,finalizeXpPur10HeldXpBudget } = require('./dist/procurement/xp-po-cancellation.js');
const { PurchaseOrderCancellationCaseService } = require('./dist/procurement/purchase-order-cancellation-case.service.js');
const { SubcontractsWorkflowService } = require('./dist/subcontracts/subcontracts-workflow.service.js');
const { SubcontractsClaimsService } = require('./dist/subcontracts/subcontracts-claims.service.js');
const { SubcontractsCertificationService } = require('./dist/subcontracts/subcontracts-certification.service.js');
const { SubcontractsVariationService } = require('./dist/subcontracts/subcontracts-variation.service.js');
const { CostControlService } = require('./dist/cost-control/cost-control.service.js');
const { readHeldSubcontractExposure } = require('./dist/procurement/xp-budget-subcontract-exposure.js');
const { SubcontractsPhysicalService } = require('./dist/subcontracts/subcontracts-physical.service.js');
const { BudgetService } = require('./dist/budget/budget.service.js');
const { ApprovalService } = require('./dist/approval/approval.service.js');
const { AuditService } = require('./dist/audit/audit.service.js');
const { NumberSequenceService } = require('./dist/administration/number-sequence.service.js');
const { ProjectAccessService } = require('./dist/projects/project-access.service.js');
const { ProjectScopeService } = require('./dist/authorization/project-scope.service.js');
const { AuthorizationService } = require('./dist/authorization/authorization.service.js');
const { SessionService } = require('./dist/auth/session.service.js');
const identity=process.env.ERP_XP_BUDGET_TEST_ID;
assert.ok(process.env.NODE_ENV==='test' && /^[a-f0-9]{32}$/.test(identity??''));
assert.ok(!process.env.DIRECT_URL&&!process.env.XP_MIGRATION_DATABASE_URL);
const name='erp_xp_budget_'+identity;
function connection(role, url){
  const u=new URL(url);
  assert.equal(u.protocol,'postgresql:');assert.equal(u.host,'127.0.0.1:55436');
  assert.equal(u.username,role);assert.match(u.password,/^[a-f0-9]{48}$/);
  assert.equal(u.pathname,'/'+name);assert.equal(u.search,'?schema=public');assert.equal(u.hash,'');
  return new PrismaService({datasourceUrl:url});
}
const owner=connection('erp_ci',process.env.DATABASE_URL);
const clients=[owner];
const dbIdentity=async (db,role)=>{
  assert.deepEqual(await db.$queryRaw`SELECT current_database() AS db,current_user AS role,session_user AS session,
    current_setting('xp_budget_fixture.identity',true) AS identity,current_setting('server_version_num') AS version,
    host(inet_server_addr()) AS host,inet_server_port() AS port`,[
    {db:name,role,session:role,identity,version:'170011',host:'127.0.0.1',port:55436}
  ]);
};
function services(db){
  const access=new ProjectAccessService(db,new ProjectScopeService(new AuthorizationService()));
  const audit=new AuditService(db),approvals=new ApprovalService(db),numbers=new NumberSequenceService(db);
  const po=new PurchaseOrderService(db,access,audit,approvals,numbers);
  return {cancellation:new PurchaseOrderCancellationCaseService(db,access,po),supplierFinance:new FinanceService(db,access,approvals,audit,numbers),finance:new ClientInvoiceService(db,access,approvals,audit,numbers),
    po,
    budget:new BudgetService(db,access,audit,approvals,numbers), approvals};
}
// Synthetic mapped-claim fixture uses the actual physical service. No
// physical-control project is enabled here; the controlled evidence/storage
// path remains separately held and must not be credited by this fixture.
function subcontractServices(db,auditOverride){
 const access=new ProjectAccessService(db,new ProjectScopeService(new AuthorizationService()));
 const audit=auditOverride??new AuditService(db),numbers=new NumberSequenceService(db);
 const physical=new SubcontractsPhysicalService(db,access,audit,undefined,undefined);
 return {claims:new SubcontractsClaimsService(db,access,audit,numbers,physical),
   certification:new SubcontractsCertificationService(db,access,new ApprovalService(db),audit,numbers,physical)};
}
const ctx=auth=>({auth});
const evidenceFile=process.env.ERP_XP_BUDGET_FIXTURE_FILE;
// The full lane and the single targeted fixture execute the identical real
// service/ACL assertions; no reduced assertion path is accepted as full CI.
async function exerciseDirectPoRejection({e,owner,executor,amender,poRejector,buyer,checker,outsider,migrations}){
    const po=services(executor).po;
    const tx=(db,fn)=>db.$transaction(fn,{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
    const denied=(promise)=>assert.rejects(promise,err=>/42501|permission denied/i.test(String(err?.message)));
    const receipts=async()=> (await owner.$queryRaw`SELECT count(*)::int AS n FROM xp_budget_writer_scopes`)[0].n;
    // Direct PO rejection on a distinct budgeted Project: both a submitted
    // amendment and an initial order must release precisely their reservation.
    const rejectionCase=e.poRejection;assert.ok(rejectionCase);
    const directRejection=services(poRejector).po;
    const rejectVersion=async()=> (await owner.$queryRaw`SELECT version FROM xp_project_budget_versions WHERE company_id=${e.company}::uuid AND project_id=${rejectionCase.project}::uuid`)[0].version;
    const beforeVersion=await rejectVersion(),beforeReceipts=await receipts();
    const priorPo=await owner.purchaseOrder.findUniqueOrThrow({where:{id:rejectionCase.previous},include:{lines:true,approvalInstance:true}});
    assert.equal(priorPo.approvalInstance.approvalState,'APPROVED');assert.equal(priorPo.lines[0].amount.toFixed(),'120');
    await denied(tx(executor,t=>t.$executeRawUnsafe('SET ROLE xp_budget_po_rejector')));
    await denied(tx(amender,t=>t.$executeRawUnsafe('SET ROLE xp_budget_po_rejector')));
    await denied(tx(poRejector,t=>t.$executeRawUnsafe('SET ROLE xp_budget_po_amender')));
    await denied(tx(poRejector,t=>t.$executeRaw`UPDATE purchase_order_lines SET quantity=999 WHERE purchase_order_id=${rejectionCase.next}::uuid`));
    await denied(tx(poRejector,t=>t.$executeRaw`UPDATE supplier_invoices SET state='REJECTED' WHERE id=${e.supplier}::uuid`));
    assert.equal((await tx(poRejector,t=>t.$queryRaw`SELECT id FROM purchase_orders WHERE id=${rejectionCase.next}::uuid FOR UPDATE NOWAIT`)).length,1);
    await assert.rejects(tx(poRejector,t=>t.$executeRaw`UPDATE purchase_orders SET updated_at=updated_at WHERE id=${rejectionCase.next}::uuid`),/XP_BUDGET_PO_REJECTION_HEADER_LOCK_ONLY/);
    assert.equal(await rejectVersion(),beforeVersion);assert.equal(await receipts(),beforeReceipts);
    const submitted=await po.submitHeldXpBudget(ctx(buyer),rejectionCase.next,e.poWorkflow,identity);
    assert.equal(submitted.reservationEvidence[0].remainingCommitment,'120');
    assert.equal(submitted.reservationEvidence[0].pendingReservation,'40');
    const initial=await po.submitHeldXpBudget(ctx(buyer),rejectionCase.standalone,e.poWorkflow,identity);
    assert.equal(initial.reservationEvidence[0].remainingCommitment,'120');
    assert.equal(initial.reservationEvidence[0].pendingReservation,'160');
    const readPending=()=>owner.purchaseOrder.findUniqueOrThrow({where:{id:rejectionCase.next},include:{lines:true,approvalInstance:true}});
    const pending=await readPending();
    const approvalId=pending.approvalInstanceId;
    const step3=await owner.approvalStep.findFirstOrThrow({where:{approvalWorkflowId:pending.approvalInstance.approvalWorkflowId,stepNo:pending.approvalInstance.currentStepNo}});
    const checkNoEffect=async()=>{
      assert.deepEqual(await readPending(),pending);
      assert.equal(await owner.approvalAction.count({where:{approvalInstanceId:approvalId}}),0);
      assert.equal(await owner.auditLog.count({where:{entityId:pending.id,action:'APPROVAL_REJECT'}}),0);
      assert.equal(await rejectVersion(),beforeVersion+2n);assert.equal(await receipts(),beforeReceipts+2);
    };
    await assert.rejects(directRejection.rejectHeldXpBudget(ctx(buyer),pending.id,identity,'Maker denial'),err=>err.getResponse?.()?.code==='XP_APPROVAL_ENTRY_DENIED');
    await assert.rejects(directRejection.rejectHeldXpBudget(ctx(outsider),pending.id,identity,'Outside Project'),err=>err.getResponse?.()?.code==='PROJECT_ACCESS_DENIED');
    await assert.rejects(services(executor).po.rejectHeldXpBudget(ctx(checker),pending.id,identity,'Wrong fixture role'),err=>err.getResponse?.()?.code==='XP_BUDGET_PROTECTED_SUBMISSION_HOLD');
    const scopedRaw=async(t)=>{
      await t.$queryRaw`SELECT * FROM xp_project_budget_version_advance(${e.company}::uuid,${rejectionCase.project}::uuid,${beforeVersion+2n})`;
      await t.$queryRaw`SELECT * FROM xp_budget_writer_scope_open(${e.company}::uuid,ARRAY[${rejectionCase.project}::uuid])`;
    };
    await assert.rejects(tx(poRejector,async t=>{
      await scopedRaw(t);
      await t.$executeRaw`UPDATE approval_instances SET approval_state='REJECTED',completed_at=now() WHERE id=${approvalId}::uuid`;
    }),/XP_BUDGET_PO_REJECTION_SHAPE_HOLD/);
    await assert.rejects(tx(poRejector,async t=>{
      await scopedRaw(t);
      await t.$executeRaw`INSERT INTO approval_actions(id,approval_instance_id,approval_step_id,action,action_by_user_id,action_at,comment)
        VALUES(${randomUUID()}::uuid,${approvalId}::uuid,${step3.id}::uuid,'REJECT',${checker.userId}::uuid,now(),'Missing reciprocal audit')`;
      await t.$executeRaw`UPDATE approval_instances SET approval_state='REJECTED',completed_at=now() WHERE id=${approvalId}::uuid`;
    }),/XP_BUDGET_PO_REJECTION_RECIPROCAL_HOLD/);
    await checkNoEffect();
    const rejectionRace=await Promise.allSettled([1,2].map(()=>directRejection.rejectHeldXpBudget(ctx(checker),pending.id,identity,'Independent protected amendment rejection')));
    const rejectionWinners=rejectionRace.filter(r=>r.status==='fulfilled');
    assert.equal(rejectionWinners.length,1,JSON.stringify(rejectionRace.filter(r=>r.status==='rejected').map(r=>String(r.reason))));
    assert.equal(rejectionRace.filter(r=>r.status==='rejected').length,1);
    const rejected=rejectionWinners[0].value;
    assert.equal(rejected.result.lifecycleState,'REJECTED');assert.equal(rejected.runtimeAdmission,false);
    assert.equal(rejected.beforeReservationEvidence[0].remainingCommitment,'120');assert.equal(rejected.beforeReservationEvidence[0].pendingReservation,'160');
    assert.equal(rejected.reservationEvidence[0].remainingCommitment,'120');assert.equal(rejected.reservationEvidence[0].pendingReservation,'120');
    assert.equal(rejected.reservationEvidence[0].recognizedActual,'0');assert.equal(rejected.reservationEvidence[0].exposure,'240');
    assert.equal((await readPending()).approvalInstance.approvalState,'REJECTED');
    assert.equal(await owner.approvalAction.count({where:{approvalInstanceId:approvalId,action:'REJECT',actionByUserId:checker.userId}}),1);
    const audit=await owner.auditLog.findMany({where:{entityId:pending.id,entityType:'PURCHASE_ORDER',action:'APPROVAL_REJECT'}});
    assert.equal(audit.length,1);assert.equal(audit[0].actorUserId,checker.userId);
    assert.deepEqual(audit[0].newValues,{approvalInstanceId:approvalId,approvalState:'REJECTED'});
    assert.deepEqual(await owner.purchaseOrder.findUniqueOrThrow({where:{id:priorPo.id},include:{lines:true,approvalInstance:true}}),priorPo);
    assert.equal(await rejectVersion(),beforeVersion+3n);assert.equal(await receipts(),beforeReceipts+3);
    await assert.rejects(directRejection.rejectHeldXpBudget(ctx(checker),pending.id,identity,'Duplicate rejection'),err=>err.getResponse?.()?.code==='XP_BUDGET_PO_REJECTION_SOURCE_HOLD');
    assert.equal(await rejectVersion(),beforeVersion+3n);assert.equal(await receipts(),beforeReceipts+3);
    const releasedInitial=await directRejection.rejectHeldXpBudget(ctx(checker),rejectionCase.standalone,identity,'Independent initial PO rejection');
    assert.equal(releasedInitial.result.lifecycleState,'REJECTED');
    assert.equal(releasedInitial.beforeReservationEvidence[0].pendingReservation,'120');assert.equal(releasedInitial.reservationEvidence[0].pendingReservation,'0');
    assert.equal(releasedInitial.reservationEvidence[0].remainingCommitment,'120');assert.equal(releasedInitial.reservationEvidence[0].exposure,'120');
    assert.equal(await rejectVersion(),beforeVersion+4n);assert.equal(await receipts(),beforeReceipts+4);
    console.log(JSON.stringify({status:'XP_BUDGET_DIRECT_PO_REJECTION_NATIVE_PASS',migrations:migrations[0].n,amendmentReleased:'40',initialReleased:'120',predecessorRetained:'120',concurrency:true,replayDenied:true,missingAuditRollback:true,restrictedAcl:true,runtimeAdmission:false,productionAuthorized:false}));
}
async function exerciseMappedCertification({e,owner,executor,certificationSubmitter,buyer,outsider,migrations}){
 const mapped=e.mappedSubcontract;assert.ok(mapped?.certification&&mapped.partialCertification);
 const cert=subcontractServices(certificationSubmitter).certification;
 const denied=promise=>assert.rejects(promise,err=>/42501|permission denied/i.test(String(err?.message)));
 const tx=(db,fn)=>db.$transaction(fn,{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
 const version=async()=> (await owner.$queryRaw`SELECT version FROM xp_project_budget_versions WHERE company_id=${e.company}::uuid AND project_id=${mapped.project}::uuid`)[0].version;
 const receipts=async()=> (await owner.$queryRaw`SELECT count(*)::int AS n FROM xp_budget_writer_scopes`)[0].n;
 const beforeVersion=await version(),beforeReceipts=await receipts();
 const get=id=>owner.subcontractCertification.findUniqueOrThrow({where:{id},include:{approvalInstance:true,claim:{include:{lines:true}},assessment:true}});
 const good=await get(mapped.certification),partial=await get(mapped.partialCertification);
 assert.equal(good.state,'DRAFT');assert.equal(good.certifiedGross.toFixed(),'40');
 assert.equal(partial.state,'DRAFT');assert.equal(partial.certifiedGross.toFixed(),'20');
 const unchanged=async(id,before,key)=>{
  assert.deepEqual(await get(id),before);
  assert.equal(await owner.approvalInstance.count({where:{entityType:'SUBCONTRACT_CERTIFICATION',entityId:id}}),0);
  assert.equal(await owner.subcontractActionReplay.count({where:{actionKey:key}}),0);
  assert.equal(await owner.auditLog.count({where:{entityId:id,entityType:'SUBCONTRACT_CERTIFICATION',action:'SUBMIT'}}),0);
  assert.equal(await version(),beforeVersion);assert.equal(await receipts(),beforeReceipts);
 };
 await denied(tx(executor,t=>t.$executeRawUnsafe('SET ROLE xp_budget_certification_submitter')));
 await denied(tx(certificationSubmitter,t=>t.$executeRawUnsafe('SET ROLE xp_budget_executor')));
 await denied(tx(certificationSubmitter,t=>t.$executeRaw`UPDATE subcontract_certifications SET certified_gross=999 WHERE id=${good.id}::uuid`));
 await denied(tx(certificationSubmitter,t=>t.$executeRaw`UPDATE subcontract_claim_lines SET amount=999 WHERE claim_id=${good.claimId}::uuid`));
 await denied(tx(certificationSubmitter,t=>t.$executeRaw`UPDATE purchase_order_lines SET quantity=999 WHERE purchase_order_id=${e.po}::uuid`));
 assert.equal((await tx(certificationSubmitter,t=>t.$queryRaw`SELECT id FROM subcontract_claims WHERE id=${good.claimId}::uuid FOR UPDATE NOWAIT`)).length,1);
 await assert.rejects(tx(certificationSubmitter,t=>t.$executeRaw`UPDATE subcontract_claims SET updated_at=updated_at WHERE id=${good.claimId}::uuid`),/XP_BUDGET_CERTIFICATION_SOURCE_LOCK_ONLY/);
 const key=randomUUID();
 await assert.rejects(subcontractServices(executor).certification.submitCertificationHeldXpBudget(ctx(buyer),good.id,mapped.certificationWorkflow,key,identity),
   err=>err.getResponse?.()?.code==='XP_BUDGET_PROTECTED_SUBMISSION_HOLD');
 await assert.rejects(cert.submitCertificationHeldXpBudget(ctx(outsider),good.id,mapped.certificationWorkflow,key,identity));
 await unchanged(good.id,good,key);
 const partialKey=randomUUID();
 await assert.rejects(cert.submitCertificationHeldXpBudget(ctx(buyer),partial.id,mapped.certificationWorkflow,partialKey,identity),
   err=>err.getResponse?.()?.code==='XP_BUDGET_D02_SOURCE_HOLD'&&err.getResponse?.()?.detail.includes('exact reviewed work-order allocation'));
 await unchanged(partial.id,partial,partialKey);
 // Fault injection only in the test: suppress the real audit writer to prove
 // the native deferred reciprocity rejects the otherwise complete mutation.
 const audit=new AuditService(certificationSubmitter);
 const suppressAudit={record:async (entry,t)=>{if(entry.entityType==='SUBCONTRACT_CERTIFICATION'&&entry.action==='SUBMIT')return;return audit.record(entry,t);}};
 const noAuditKey=randomUUID();
 await assert.rejects(subcontractServices(certificationSubmitter,suppressAudit).certification.submitCertificationHeldXpBudget(ctx(buyer),good.id,mapped.certificationWorkflow,noAuditKey,identity),/XP_BUDGET_CERTIFICATION_RECIPROCAL_HOLD/);
 await unchanged(good.id,good,noAuditKey);
 const attempts=[randomUUID(),randomUUID()];
 const raced=await Promise.allSettled(attempts.map(k=>cert.submitCertificationHeldXpBudget(ctx(buyer),good.id,mapped.certificationWorkflow,k,identity)));
 const winners=raced.filter(r=>r.status==='fulfilled');
 assert.equal(winners.length,1,JSON.stringify(raced.filter(r=>r.status==='rejected').map(r=>String(r.reason))));
 const result=winners[0].value;
 assert.equal(result.result.state,'SUBMITTED');assert.equal(result.runtimeAdmission,false);
 assert.deepEqual(result.beforeReservationEvidence,result.reservationEvidence);
 const exposure=result.reservationEvidence.find(r=>r.projectId===mapped.project);
 assert.equal(exposure.approvedBudget,'150');assert.equal(exposure.remainingCommitment,'100');assert.equal(exposure.recognizedActual,'0');
 const after=await get(good.id);assert.equal(after.state,'SUBMITTED');assert.equal(after.approvalInstance.entityId,after.id);
 assert.equal(await owner.subcontractActionReplay.count({where:{entityId:good.id,actionType:'CERTIFICATION_SUBMIT'}}),1);
 assert.equal(await owner.auditLog.count({where:{entityId:good.id,entityType:'SUBCONTRACT_CERTIFICATION',action:'SUBMIT',actorUserId:buyer.userId}}),1);
 assert.equal(await version(),beforeVersion+1n);assert.equal(await receipts(),beforeReceipts+1);
 await assert.rejects(cert.submitCertificationHeldXpBudget(ctx(buyer),good.id,mapped.certificationWorkflow,attempts[raced.findIndex(r=>r.status==='fulfilled')],identity));
 assert.deepEqual(await get(good.id),after);assert.equal(await version(),beforeVersion+1n);assert.equal(await receipts(),beforeReceipts+1);
 assert.deepEqual(await get(partial.id),partial);
 console.log(JSON.stringify({status:'XP_BUDGET_MAPPED_CERTIFICATION_SUBMISSION_NATIVE_PASS',migrations:migrations[0].n,coveredCertification:'40',remainingCommitment:'100',recognizedActual:'0',partialAllocationDenied:true,missingAuditRollback:true,restrictedAcl:true,concurrency:true,replayDenied:true,physicalControlledEvidence:false,runtimeAdmission:false,productionAuthorized:false}));
}
async function exerciseReviewedRevision({e,owner,executor,revisionApprover,buyer,checker,outsider,migrations}){
 const revision=e.reviewedRevision;assert.ok(revision);
 const budget=services(revisionApprover).budget;
 const tx=(db,fn)=>db.$transaction(fn,{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
 const denied=promise=>assert.rejects(promise,err=>/42501|permission denied/i.test(String(err?.message)));
 const version=async(project)=> (await owner.$queryRaw`SELECT version FROM xp_project_budget_versions WHERE company_id=${e.company}::uuid AND project_id=${project}::uuid`)[0].version;
 const receipts=async()=> (await owner.$queryRaw`SELECT count(*)::int AS n FROM xp_budget_writer_scopes`)[0].n;
 const get=id=>owner.budgetRevision.findUniqueOrThrow({where:{id},include:{approvalInstance:true,lines:{orderBy:{id:'asc'}}}});
 const current=project=>owner.budgetRevision.findFirstOrThrow({where:{companyId:e.company,projectId:project,approvalInstance:{approvalState:'APPROVED'}},orderBy:{revisionNo:'desc'}});
 const down=await get(revision.down),up=await get(revision.up);
 const downV=await version(revision.downProject),upV=await version(revision.upProject),initialReceipts=await receipts();
 assert.equal((await current(revision.downProject)).id,revision.downPrior);
 assert.equal((await current(revision.upProject)).id,revision.upPrior);
 assert.equal(down.approvalInstance.approvalState,'SUBMITTED');assert.equal(up.approvalInstance.approvalState,'SUBMITTED');
 const unchanged=async(before,project,pin,v)=>{
  assert.deepEqual(await get(before.id),before);
  assert.equal((await current(project)).id,pin);
  assert.equal(await owner.approvalAction.count({where:{approvalInstanceId:before.approvalInstanceId}}),0);
  assert.equal(await owner.auditLog.count({where:{entityId:before.id,entityType:'BUDGET_REVISION',action:'APPROVAL_APPROVE'}}),0);
  assert.equal(await version(project),v);assert.equal(await receipts(),initialReceipts);
 };
 await denied(tx(executor,t=>t.$executeRawUnsafe('SET ROLE xp_budget_revision_approver')));
 await denied(tx(revisionApprover,t=>t.$executeRawUnsafe('SET ROLE xp_budget_executor')));
 await denied(tx(revisionApprover,t=>t.$executeRaw`UPDATE budget_revision_lines SET amount=999 WHERE budget_revision_id=${up.id}::uuid`));
 assert.equal((await tx(revisionApprover,t=>t.$queryRaw`SELECT id FROM budget_revisions WHERE id=${up.id}::uuid FOR SHARE NOWAIT`)).length,1);
 await assert.rejects(tx(revisionApprover,t=>t.$executeRaw`UPDATE budget_revisions SET revision_note=revision_note WHERE id=${up.id}::uuid`),/XP_BUDGET_REVISION_SOURCE_LOCK_ONLY/);
 assert.equal((await tx(revisionApprover,t=>t.$queryRaw`SELECT id FROM boqs WHERE project_id=${revision.upProject}::uuid FOR SHARE NOWAIT`)).length,1);
 await assert.rejects(tx(revisionApprover,t=>t.$executeRaw`UPDATE boqs SET updated_at=updated_at WHERE project_id=${revision.upProject}::uuid`),/XP_BUDGET_REVISION_SOURCE_LOCK_ONLY/);
 await denied(tx(revisionApprover,t=>t.$executeRaw`UPDATE supplier_invoices SET state='APPROVED' WHERE id=${e.supplier}::uuid`));
 await assert.rejects(services(executor).budget.approveRevisionHeldXpBudget(ctx(checker),up.id,identity,'Wrong fixture principal'),
  err=>err.getResponse?.()?.code==='XP_BUDGET_PROTECTED_SUBMISSION_HOLD');
 await assert.rejects(budget.approveRevisionHeldXpBudget(ctx(buyer),up.id,identity,'Maker denial'));
 await assert.rejects(budget.approveRevisionHeldXpBudget(ctx(outsider),up.id,identity,'Outside Project denial'));
 await unchanged(up,revision.upProject,revision.upPrior,upV);
 await assert.rejects(budget.approveRevisionHeldXpBudget(ctx(checker),down.id,identity,'Unsafe lower budget'),
   err=>err.getResponse?.()?.code==='XP_BUDGET_D02_LIMIT_EXCEEDED');
 await unchanged(down,revision.downProject,revision.downPrior,downV);
 // Native reciprocal audit proof with no application callback able to
 // legitimize raw action + terminal state without matching reviewed audit.
 const step=await owner.approvalStep.findFirstOrThrow({where:{approvalWorkflowId:up.approvalInstance.approvalWorkflowId,stepNo:up.approvalInstance.currentStepNo}});
 await assert.rejects(tx(revisionApprover,async t=>{
  await t.$queryRaw`SELECT * FROM xp_project_budget_version_advance(${e.company}::uuid,${revision.upProject}::uuid,${upV})`;
  await t.$queryRaw`SELECT * FROM xp_budget_writer_scope_open(${e.company}::uuid,ARRAY[${revision.upProject}::uuid])`;
  await t.$executeRaw`INSERT INTO approval_actions(id,approval_instance_id,approval_step_id,action,action_by_user_id,action_at,comment)
      VALUES(${randomUUID()}::uuid,${up.approvalInstanceId}::uuid,${step.id}::uuid,'APPROVE',${checker.userId}::uuid,now(),'Missing audit')`;
  await t.$executeRaw`UPDATE approval_instances SET approval_state='APPROVED',completed_at=now() WHERE id=${up.approvalInstanceId}::uuid`;
 }),/XP_BUDGET_REVISION_APPROVAL_RECIPROCAL_HOLD/);
 await unchanged(up,revision.upProject,revision.upPrior,upV);
 const race=await Promise.allSettled([1,2].map(()=>budget.approveRevisionHeldXpBudget(ctx(checker),up.id,identity,'Independent final revision approval')));
 const winners=race.filter(r=>r.status==='fulfilled');
 assert.equal(winners.length,1,JSON.stringify(race.filter(r=>r.status==='rejected').map(r=>String(r.reason))));
 const saved=winners[0].value;
 const prev=saved.beforeReservationEvidence.find(r=>r.projectId===revision.upProject),next=saved.reservationEvidence.find(r=>r.projectId===revision.upProject);
 assert.equal(prev.approvedBudget,'1000');assert.equal(next.approvedBudget,'1100');
 for(const k of ['recognizedActual','remainingCommitment','pendingReservation','exposure'])assert.equal(prev[k],next[k]);
 assert.equal(saved.result.lifecycleState,'APPROVED');assert.equal(saved.result.isCurrent,true);assert.equal(saved.runtimeAdmission,false);
 assert.equal((await current(revision.upProject)).id,up.id);
 assert.equal(await owner.approvalAction.count({where:{approvalInstanceId:up.approvalInstanceId,action:'APPROVE',actionByUserId:checker.userId}}),1);
 assert.equal(await owner.auditLog.count({where:{entityId:up.id,entityType:'BUDGET_REVISION',action:'APPROVAL_APPROVE'}}),1);
 assert.equal(await version(revision.upProject),upV+1n);assert.equal(await version(revision.downProject),downV);assert.equal(await receipts(),initialReceipts+1);
 await assert.rejects(budget.approveRevisionHeldXpBudget(ctx(checker),up.id,identity,'Replay denied'));
 assert.equal(await version(revision.upProject),upV+1n);assert.equal(await receipts(),initialReceipts+1);
 assert.deepEqual(await get(down.id),down);
 console.log(JSON.stringify({status:'XP_BUDGET_PROTECTED_REVIEWED_REVISION_NATIVE_PASS',migrations:migrations[0].n,priorBudget:'1000',revisedBudget:'1100',exposureUnchanged:true,unsafeReductionDenied:true,missingAuditRollback:true,concurrency:true,replayDenied:true,restrictedAcl:true,exceptionApplied:false,runtimeAdmission:false,productionAuthorized:false}));
}
async function exerciseConsolidatedSubmission({e,owner,executor,consolidatedSubmitter,buyer,outsider,migrations}){
 const c=e.consolidatedCase;assert.ok(c);
 const deps=(db,audit)=>({access:new ProjectAccessService(db,new ProjectScopeService(new AuthorizationService())),
    approvals:new ApprovalService(db),audit:audit??new AuditService(db)});
 const submit=(db,user,command,audit)=>submitConsolidatedPoHeldXpBudget(db,user,deps(db,audit),command,identity);
 const tx=(db,fn)=>db.$transaction(fn,{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
 const denied=promise=>assert.rejects(promise,err=>/42501|permission denied/i.test(String(err?.message)));
 const get=id=>owner.purchaseOrder.findUniqueOrThrow({where:{id},include:{approvalInstance:true,lines:{orderBy:{id:'asc'}}}});
 const version=async(project)=> (await owner.$queryRaw`SELECT version FROM xp_project_budget_versions WHERE company_id=${e.company}::uuid AND project_id=${project}::uuid`)[0].version;
 const receipts=async()=> (await owner.$queryRaw`SELECT count(*)::int AS n FROM xp_budget_writer_scopes`)[0].n;
 const first=await get(c.first),second=await get(c.second),va=await version(c.a),vb=await version(c.b),n=await receipts();
 const command=(order,requestKey=randomUUID())=>({orderId:order.id,expectedUpdatedAt:order.updatedAt.toISOString(),workflowCode:e.poWorkflow,requestKey});
 for(const po of [first,second]){
  assert.equal(po.scopeKind,'CONSOLIDATED');assert.equal(po.projectId,null);assert.equal(po.approvalInstanceId,null);
  assert.deepEqual([...new Set(po.lines.map(l=>l.allocationProjectId))].sort(),[c.a,c.b].sort());
  assert.equal(po.lines.length,3);
  const split=po.lines.filter(l=>l.allocationProjectId===c.a);
  assert.equal(split.length,2);assert.equal(split[0].purchaseRequestLineId,split[1].purchaseRequestLineId);
  assert.notEqual(split[0].quotationAwardId,split[1].quotationAwardId);
  assert.ok(split.every(l=>l.quantity.toFixed()==='5'&&l.amount.toFixed()==='60'));
  assert.equal(po.lines.find(l=>l.allocationProjectId===c.b).amount.toFixed(),'120');
 }
 const unchanged=async(before)=>{
  assert.deepEqual(await get(before.id),before);
  assert.equal(await owner.approvalInstance.count({where:{entityType:'PURCHASE_ORDER',entityId:before.id}}),0);
  assert.equal(await owner.xpPoOperation.count({where:{purchaseOrderId:before.id,action:'SUBMIT'}}),0);
  assert.equal(await owner.auditLog.count({where:{entityId:before.id,entityType:'PURCHASE_ORDER',action:'SUBMIT'}}),0);
 };
 const initial=async()=>{assert.equal(await version(c.a),va);assert.equal(await version(c.b),vb);assert.equal(await receipts(),n);await unchanged(first);await unchanged(second);};
 await denied(tx(executor,t=>t.$executeRawUnsafe('SET ROLE xp_budget_consolidated_submitter')));
 await denied(tx(consolidatedSubmitter,t=>t.$executeRawUnsafe('SET ROLE xp_budget_executor')));
 await denied(tx(consolidatedSubmitter,t=>t.$executeRaw`UPDATE purchase_order_lines SET quantity=999 WHERE purchase_order_id=${first.id}::uuid`));
 await denied(tx(consolidatedSubmitter,t=>t.$executeRaw`UPDATE supplier_invoices SET state='APPROVED' WHERE id=${e.supplier}::uuid`));
 await assert.rejects(submit(executor,buyer,command(first)),err=>err.getResponse?.()?.code==='XP_BUDGET_PROTECTED_SUBMISSION_HOLD');
 await assert.rejects(submit(consolidatedSubmitter,outsider,command(first)));
 await initial();
 const audit=new AuditService(consolidatedSubmitter),suppressAudit={record:async (entry,t)=>{if(entry.entityType==='PURCHASE_ORDER'&&entry.action==='SUBMIT')return;return audit.record(entry,t);}};
 await assert.rejects(submit(consolidatedSubmitter,buyer,command(first),suppressAudit),/XP_BUDGET_CONSOLIDATED_SUBMIT_RECIPROCAL_HOLD/);
 await initial();
 const componentOrders=c.componentOrders;
 assert.equal(componentOrders.length,7);
 for(const {id,component,expected} of componentOrders){
  const before=await get(id);assert.equal(before[component]?.toFixed()??null,expected);
  for(const other of ['discountAmount','freightAmount','additionalChargeAmount','vatRatePercent'].filter(k=>k!==component))
    assert.equal(before[other]?.toFixed(),'0');
  // Unknown commercial basis is refused by the normal quote policy before
  // any submission write. Project B's 120 limit exactly fits the item value,
  // so freight or VAT alone exceeds it; an extra charge has no approved basis.
  // Both refusals follow the real mutation and roll back the writer scope.
  const expectedCode=expected===null?'PO_QUOTE_COMMERCIAL_BASIS_UNKNOWN':
   component==='additionalChargeAmount'?'XP_BUDGET_D02_SOURCE_HOLD':'XP_BUDGET_D02_LIMIT_EXCEEDED';
  await assert.rejects(submit(consolidatedSubmitter,buyer,command(before)),err=>
    err.getResponse?.()?.code===expectedCode);
  await unchanged(before);await initial();
 }
 console.log('XP_BUDGET_COST_COMPONENT_ROLLBACK_NATIVE_PASS');
 console.log('XP_BUDGET_UNKNOWN_COST_COMPONENT_ROLLBACK_NATIVE_PASS');
 const commands=[command(first),command(second)];
 const race=await Promise.allSettled(commands.map(body=>submit(consolidatedSubmitter,buyer,body)));
 const winners=race.filter(r=>r.status==='fulfilled');
 assert.equal(winners.length,1,JSON.stringify(race.filter(r=>r.status==='rejected').map(r=>String(r.reason))));
 const winnerIndex=race.findIndex(r=>r.status==='fulfilled'),loserIndex=1-winnerIndex;
 const won=[first,second][winnerIndex],lost=[first,second][loserIndex],result=winners[0].value;
 assert.equal(result.result.id,won.id);assert.equal(result.runtimeAdmission,false);
 for(const [id,limit] of [[c.a,'240'],[c.b,'120']]){
  const row=result.reservationEvidence.find(r=>r.projectId===id);
  assert.equal(row.approvedBudget,limit);assert.equal(row.pendingReservation,'120');assert.equal(row.recognizedActual,'0');assert.equal(row.remainingCommitment,'0');
 }
 assert.equal(await version(c.a),va+1n);assert.equal(await version(c.b),vb+1n);assert.equal(await receipts(),n+1);
 const committed=await get(won.id);assert.equal(committed.approvalInstance.approvalState,'SUBMITTED');
 assert.equal(await owner.xpPoOperation.count({where:{purchaseOrderId:won.id,action:'SUBMIT'}}),1);
 assert.equal(await owner.auditLog.count({where:{entityId:won.id,entityType:'PURCHASE_ORDER',action:'SUBMIT'}}),1);
 const scope=await owner.$queryRaw`SELECT project_ids::text[] AS ids FROM xp_budget_writer_scopes WHERE company_id=${e.company}::uuid
  AND project_ids @> ARRAY[${c.a}::uuid,${c.b}::uuid]`;
 assert.equal(scope.length,1);assert.deepEqual(scope[0].ids.sort(),[c.a,c.b].sort());
 await unchanged(lost);
 // A again has headroom but B does not: the entire two-Project writer must
 // roll back both project versions, the approval pin, replay and audit.
 await assert.rejects(submit(consolidatedSubmitter,buyer,commands[loserIndex]),err=>err.getResponse?.()?.code==='XP_BUDGET_D02_LIMIT_EXCEEDED');
 await unchanged(lost);assert.equal(await version(c.a),va+1n);assert.equal(await version(c.b),vb+1n);assert.equal(await receipts(),n+1);
 await assert.rejects(submit(consolidatedSubmitter,buyer,commands[winnerIndex]));
 assert.deepEqual(await get(won.id),committed);assert.equal(await version(c.a),va+1n);assert.equal(await version(c.b),vb+1n);assert.equal(await receipts(),n+1);
 console.log('XP_BUDGET_RETAINED_SPLIT_AWARD_CAPACITY_NATIVE_PASS');
 // 240 - 1 discount + 1 freight, plus 1% VAT = 242.40, shared 121.20 each.
 const charged=await get(c.charged.id);
 assert.deepEqual(['discountAmount','freightAmount','vatRatePercent'].map(k=>charged[k].toFixed()),['1','1','1']);
 const admitted=await submit(consolidatedSubmitter,buyer,command(charged));
 for(const id of c.charged.projects){
  const row=admitted.reservationEvidence.find(r=>r.projectId===id);
  assert.deepEqual([row.approvedBudget,row.pendingReservation,row.exposure],['121.2','121.2','121.2']);
 }
 assert.equal((await get(charged.id)).approvalInstance.approvalState,'SUBMITTED');
 console.log('XP_BUDGET_FULL_COST_ALLOCATION_NATIVE_PASS');
 console.log(JSON.stringify({status:'XP_BUDGET_CONSOLIDATED_SUBMISSION_NATIVE_PASS',migrations:migrations[0].n,projects:2,reservedPerProject:'120',oneConcurrentWinner:true,wholeUnionRollback:true,missingAuditRollback:true,partialScopeDenied:true,replayDenied:true,restrictedAcl:true,retainedStageHoldsChanged:false,runtimeAdmission:false,productionAuthorized:false}));
}
// Real service/ACL proof shared by the focused and full lanes, never a
// retained-data grant. A positive reservation on one Project and a reduction
// on the other must replace exactly the same approved family.
async function exerciseConsolidatedDecisions({e,owner,executor,amender,canceller,buyer,checker,pm,outsider,migrations}){
 const c=e.consolidatedDecisionCase;assert.ok(c);
 const ids=[c.a,c.b].sort();
 const deps=db=>({access:new ProjectAccessService(db,new ProjectScopeService(new AuthorizationService())),audit:new AuditService(db)});
 const get=id=>owner.purchaseOrder.findUniqueOrThrow({where:{id},include:{approvalInstance:true,lines:{orderBy:{id:'asc'}}}});
 const version=async id=>(await owner.$queryRaw`SELECT version FROM xp_project_budget_versions WHERE company_id=${e.company}::uuid AND project_id=${id}::uuid`)[0].version;
 const versions=()=>Promise.all(ids.map(version));
 const receipts=async()=> (await owner.$queryRaw`SELECT count(*)::int AS n FROM xp_budget_writer_scopes`)[0].n;
 const target=await get(c.next),prior=await get(c.prior),other=await get(c.unrelated);
 assert.equal(prior.approvalInstance.approvalState,'APPROVED');assert.equal(target.approvalInstance.approvalState,'SUBMITTED');
 assert.equal(target.previousRevisionId,prior.id);assert.equal(target.scopeKind,'CONSOLIDATED');assert.equal(target.projectId,null);
 for(const [po,amounts] of [[prior,['96','96']],[target,['120','84.0012']]]){
  for(const [i,id] of [c.a,c.b].entries())assert.equal(po.lines.find(l=>l.allocationProjectId===id).amount.toFixed(),amounts[i]);
 }
 const v=await versions(),r=await receipts();
 const actions=()=>owner.approvalAction.count({where:{approvalInstanceId:target.approvalInstanceId}});
 const audit=action=>owner.auditLog.count({where:{entityId:target.id,action}});
 const action0=await actions();
 const tx=(db,fn)=>db.$transaction(fn,{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
 const denied=p=>assert.rejects(p,err=>/42501|permission denied/i.test(String(err?.message)));
 const open=async(t,projects,expected)=>{
  for(const id of projects)await t.$queryRaw`SELECT * FROM xp_project_budget_version_advance(${e.company}::uuid,${id}::uuid,${expected[ids.indexOf(id)]})`;
  if(projects.length===1)await t.$queryRaw`SELECT * FROM xp_budget_writer_scope_open(${e.company}::uuid,ARRAY[${projects[0]}::uuid])`;
  else await t.$queryRaw`SELECT * FROM xp_budget_writer_scope_open(${e.company}::uuid,ARRAY[${projects[0]}::uuid,${projects[1]}::uuid])`;
 };
 const unchanged=async()=>{assert.deepEqual(await versions(),v);assert.equal(await receipts(),r);
  assert.deepEqual(await get(c.next),target);assert.deepEqual(await get(c.prior),prior);assert.deepEqual(await get(c.unrelated),other);
  assert.equal(await actions(),action0);assert.equal(await audit('APPROVAL_APPROVE'),0);};
 const approve=(db,actor)=>services(db).po.approveHeldXpBudgetConsolidatedAmendment(ctx(actor),target.id,identity,'Independent protected consolidated replacement');
 await denied(tx(executor,t=>t.$executeRawUnsafe('SET ROLE xp_budget_po_amender')));
 await denied(tx(amender,t=>t.$executeRaw`UPDATE purchase_order_lines SET amount=999 WHERE purchase_order_id=${target.id}::uuid`));
 await denied(tx(canceller,t=>t.$executeRaw`UPDATE approval_instances SET approval_state='REJECTED' WHERE id=${target.approvalInstanceId}::uuid`));
 await assert.rejects(approve(executor,checker),err=>err.getResponse?.()?.code==='XP_BUDGET_PROTECTED_SUBMISSION_HOLD');
 await assert.rejects(approve(amender,buyer));
 await assert.rejects(approve(amender,outsider));
 const step=await owner.approvalStep.findFirstOrThrow({where:{approvalWorkflowId:target.approvalInstance.approvalWorkflowId,stepNo:target.approvalInstance.currentStepNo}});
 const rawAction=t=>t.$executeRaw`INSERT INTO approval_actions(id,approval_instance_id,approval_step_id,action,action_by_user_id,action_at,comment)
   VALUES(${randomUUID()}::uuid,${target.approvalInstanceId}::uuid,${step.id}::uuid,'APPROVE',${checker.userId}::uuid,now(),'Unpaired action')`;
 await assert.rejects(tx(amender,async t=>{await open(t,[ids[0]],v);await rawAction(t);}),/XP_BUDGET_WRITER_PROJECT_HOLD/);
 await unchanged();
 await assert.rejects(tx(amender,async t=>{await open(t,ids,v);await rawAction(t);}),/XP_BUDGET_AMENDMENT_RECIPROCAL_HOLD/);
 await unchanged();
 const race=await Promise.allSettled([approve(amender,checker),approve(amender,checker)]);
 const winners=race.filter(x=>x.status==='fulfilled');assert.equal(winners.length,1,JSON.stringify(race.filter(x=>x.status==='rejected').map(x=>String(x.reason))));
 const replaced=winners[0].value;assert.equal(replaced.result.approvalState,'APPROVED');assert.equal(replaced.runtimeAdmission,false);
 const assertExposure=(result,before,after)=>{
  for(const [i,id] of [c.a,c.b].entries()){
   const x=result.beforeReservationEvidence.find(z=>z.projectId===id),y=result.reservationEvidence.find(z=>z.projectId===id);
   assert.ok(x&&y);assert.equal(x.recognizedActual,'0');assert.equal(y.recognizedActual,'0');
   assert.deepEqual([x.remainingCommitment,x.pendingReservation,x.exposure],before[i]);
   assert.deepEqual([y.remainingCommitment,y.pendingReservation,y.exposure],after[i]);
   assert.equal(x.categories.length,1);assert.equal(y.categories.length,1);
   assert.deepEqual([x.categories[0].remainingCommitment,x.categories[0].pendingReservation,x.categories[0].exposure],before[i]);
   assert.deepEqual([y.categories[0].remainingCommitment,y.categories[0].pendingReservation,y.categories[0].exposure],after[i]);
  }
 };
 assertExposure(replaced,[['96','24','120'],['96','0','96']],[['120','0','120'],['84.0012','0','84.0012']]);
 assert.deepEqual(await get(c.prior),prior);assert.deepEqual(await get(c.unrelated),other);
 assert.deepEqual(await versions(),v.map(x=>x+1n));assert.equal(await receipts(),r+1);
 assert.equal(await actions(),action0+1);assert.equal(await audit('APPROVAL_APPROVE'),1);assert.equal(await audit('PUR01_FINAL_QUOTE_POLICY'),1);
 await assert.rejects(approve(amender,checker));assert.deepEqual(await versions(),v.map(x=>x+1n));assert.equal(await receipts(),r+1);
 const transition=(actor,action,version,event)=>transitionXpPur10(owner,actor,deps(owner),target.id,{action,expectedVersion:version,expectedPreviousEventId:event,note:'Independent reviewed synthetic cancellation'});
 const proposed=await transition(buyer,'PROPOSE',0,null);
 const forwarded=await transition(pm,'PM_FORWARD',proposed.version,proposed.expectedPreviousEventId);
 const reviewed=await transition(checker,'BEN_APPROVE',forwarded.version,forwarded.expectedPreviousEventId);
 const body={expectedVersion:reviewed.version,expectedPreviousEventId:reviewed.expectedPreviousEventId,supplierAgreementEvidence:'Confirmed withdrawal of synthetic consolidated order',supplierAgreed:true,noDepositOrPenalty:true,noDeliveryOrInvoice:true};
 const finalize=async(db,actor,input=body)=>finalizeXpPur10HeldXpBudget(db,actor,deps(db),target.id,input,identity);
 const current=await get(target.id),afterV=await versions();
 await denied(tx(amender,t=>t.$executeRawUnsafe('SET ROLE xp_budget_po_canceller')));
 await denied(tx(canceller,t=>t.$executeRaw`UPDATE purchase_order_lines SET amount=999 WHERE purchase_order_id=${target.id}::uuid`));
 await assert.rejects(finalize(amender,checker));
 await assert.rejects(finalize(canceller,buyer));
 await assert.rejects(finalize(canceller,outsider));
 await assert.rejects(finalize(canceller,checker,{...body,noDeliveryOrInvoice:false}));
 await assert.rejects(finalize(canceller,checker,{...body,expectedPreviousEventId:randomUUID()}));
 await assert.rejects(tx(canceller,async t=>{
  await open(t,ids,afterV);
  await t.$executeRaw`UPDATE purchase_orders SET cancelled_at=now(),cancelled_by_user_id=${checker.userId}::uuid,cancellation_reason='Unpaired raw cancellation' WHERE id=${target.id}::uuid`;
 }),/XP_BUDGET_CANCELLATION_RECIPROCAL_HOLD/);
 assert.deepEqual(await get(target.id),current);assert.deepEqual(await versions(),afterV);assert.equal(await receipts(),r+1);
 assert.equal(await audit('CANCEL'),0);assert.equal(await audit('FINALIZE'),0);
 const cancelRace=await Promise.allSettled([finalize(canceller,checker),finalize(canceller,checker)]);
 const accepted=cancelRace.filter(x=>x.status==='fulfilled');assert.equal(accepted.length,1,JSON.stringify(cancelRace.filter(x=>x.status==='rejected').map(x=>String(x.reason))));
 const released=accepted[0].value;assert.equal(released.result.status,'FINALIZED');assert.equal(released.result.poCancelled,true);
 assert.equal(released.result.financePosted,false);assert.equal(released.runtimeAdmission,false);
 assertExposure(released,[['120','0','120'],['84.0012','0','84.0012']],[['0','0','0'],['0','0','0']]);
 const terminal=await get(target.id);assert.ok(terminal.cancelledAt);assert.equal(terminal.cancelledByUserId,checker.userId);
 assert.deepEqual(terminal.approvalInstance,current.approvalInstance);assert.deepEqual(terminal.lines,current.lines);
 assert.deepEqual(await get(c.prior),prior);assert.deepEqual(await get(c.unrelated),other);
 assert.deepEqual(await versions(),v.map(x=>x+2n));assert.equal(await receipts(),r+2);
 assert.equal(await audit('CANCEL'),1);assert.equal(await audit('FINALIZE'),1);
 await assert.rejects(finalize(canceller,checker));
 assert.deepEqual(await versions(),v.map(x=>x+2n));assert.equal(await receipts(),r+2);
 assert.equal(await audit('CANCEL'),1);assert.equal(await audit('FINALIZE'),1);
 assert.equal(await owner.glJournal.count(),0);assert.equal(await owner.payment.count(),0);
 console.log(JSON.stringify({status:'XP_BUDGET_CONSOLIDATED_DECISIONS_NATIVE_PASS',migrations:migrations[0].n,projects:2,
  before:['96+24','96'],replacement:['120','84.0012'],released:['0','0'],retainedPredecessor:true,unrelatedFamilyPreserved:true,
  partialScopeDenied:true,wholeUnionRollback:true,missingAuditRollback:true,amendmentConcurrency:true,cancellationConcurrency:true,replayDenied:true,
  restrictedAcl:true,retainedStageHoldsChanged:false,runtimeAdmission:false,productionAuthorized:false}));
}
async function exerciseCertificationDecisions({e,owner,certificationSubmitter,certificationApprover,certificationRejector,buyer,checker,outsider,migrations}){
 const mapped=e.mappedSubcontract;assert.ok(mapped?.rejectCertification);
 const submit=subcontractServices(certificationSubmitter).certification,approve=subcontractServices(certificationApprover).certification,
  reject=subcontractServices(certificationRejector).certification;
 const tx=(db,fn)=>db.$transaction(fn,{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
 const denied=promise=>assert.rejects(promise,err=>/42501|permission denied/i.test(String(err?.message)));
 const get=id=>owner.subcontractCertification.findUniqueOrThrow({where:{id},include:{approvalInstance:true,claim:{include:{lines:true}},assessment:true}});
 // Existing protected submit is prerequisite setup, not a rerun of its
 // full D04 acceptance assertions. In the full lane it already submitted the first.
 for(const id of [mapped.certification,mapped.rejectCertification]){
  if((await get(id)).state==='DRAFT')await submit.submitCertificationHeldXpBudget(ctx(buyer),id,mapped.certificationWorkflow,randomUUID(),identity);
 }
 const good=await get(mapped.certification),bad=await get(mapped.rejectCertification);
 assert.equal(good.state,'SUBMITTED');assert.equal(bad.state,'SUBMITTED');
 const version=async()=> (await owner.$queryRaw`SELECT version FROM xp_project_budget_versions WHERE company_id=${e.company}::uuid AND project_id=${mapped.project}::uuid`)[0].version;
 const receipts=async()=> (await owner.$queryRaw`SELECT count(*)::int AS n FROM xp_budget_writer_scopes`)[0].n;
 const n=await receipts(),v=await version();
 const unchanged=async(row,act,key)=>{
  assert.deepEqual(await get(row.id),row);
  assert.equal(await owner.approvalAction.count({where:{approvalInstanceId:row.approvalInstanceId}}),0);
  assert.equal(await owner.subcontractActionReplay.count({where:{actionKey:key}}),0);
  assert.equal(await owner.auditLog.count({where:{entityId:row.id,entityType:'SUBCONTRACT_CERTIFICATION',action:'APPROVAL_'+act}}),0);
 };
 await denied(tx(certificationApprover,t=>t.$executeRawUnsafe('SET ROLE xp_budget_certification_rejector')));
 await denied(tx(certificationRejector,t=>t.$executeRawUnsafe('SET ROLE xp_budget_certification_approver')));
 await denied(tx(certificationApprover,t=>t.$executeRaw`UPDATE subcontract_certifications SET certified_gross=999 WHERE id=${good.id}::uuid`));
 await denied(tx(certificationRejector,t=>t.$executeRaw`UPDATE subcontract_certifications SET retained_amount=999 WHERE id=${bad.id}::uuid`));
 const key=randomUUID();
 await assert.rejects(reject.decideCertificationHeldXpBudget(ctx(checker),good.id,'APPROVE',key,identity),
  err=>err.getResponse?.()?.code==='XP_BUDGET_PROTECTED_SUBMISSION_HOLD');
 await assert.rejects(approve.decideCertificationHeldXpBudget(ctx(buyer),good.id,'APPROVE',key,identity));
 await assert.rejects(approve.decideCertificationHeldXpBudget(ctx(outsider),good.id,'APPROVE',key,identity));
 await unchanged(good,'APPROVE',key);assert.equal(await version(),v);assert.equal(await receipts(),n);
 const actualAudit=new AuditService(certificationApprover),suppress={record:async (entry,t)=>{if(entry.entityType==='SUBCONTRACT_CERTIFICATION'&&entry.action==='APPROVAL_APPROVE')return;return actualAudit.record(entry,t);}};
 const noAudit=randomUUID();
 await assert.rejects(subcontractServices(certificationApprover,suppress).certification.decideCertificationHeldXpBudget(ctx(checker),good.id,'APPROVE',noAudit,identity),
  /XP_BUDGET_CERTIFICATION_DECISION_RECIPROCAL_HOLD/);
 await unchanged(good,'APPROVE',noAudit);assert.equal(await version(),v);assert.equal(await receipts(),n);
 // New source-reader proof: even before deferred SQL reciprocal checks run,
 // the post-decision exposure read itself must refuse missing rejection audit.
 const rejectionAudit=new AuditService(certificationRejector),suppressRejection={record:async(entry,t)=>{
  if(entry.entityType==='SUBCONTRACT_CERTIFICATION'&&entry.action==='APPROVAL_REJECT')return;
  return rejectionAudit.record(entry,t);
 }};
 const missingRejection=randomUUID();
 await assert.rejects(subcontractServices(certificationRejector,suppressRejection).certification.decideCertificationHeldXpBudget(
  ctx(checker),bad.id,'REJECT',missingRejection,identity,'Missing retained rejection evidence'),
  err=>err.getResponse?.()?.code==='XP_BUDGET_D02_SOURCE_HOLD'&&err.getResponse?.()?.detail.includes('certification rejection history'));
 await unchanged(bad,'REJECT',missingRejection);assert.equal(await version(),v);assert.equal(await receipts(),n);
 const keys=[randomUUID(),randomUUID()];
 const race=await Promise.allSettled(keys.map(k=>approve.decideCertificationHeldXpBudget(ctx(checker),good.id,'APPROVE',k,identity,'Independent mapped certification')));
 const winners=race.filter(r=>r.status==='fulfilled');assert.equal(winners.length,1,JSON.stringify(race.filter(r=>r.status==='rejected').map(r=>String(r.reason))));
 const result=winners[0].value;
 assert.equal(result.result.state,'APPROVED');assert.equal(result.beforeReservationEvidence[0].recognizedActual,'0');
 assert.equal(result.reservationEvidence[0].recognizedActual,'40');assert.equal(result.beforeReservationEvidence[0].remainingCommitment,'100');
 assert.equal(result.reservationEvidence[0].remainingCommitment,'60');assert.equal(result.reservationEvidence[0].exposure,result.beforeReservationEvidence[0].exposure);
 assert.equal(await version(),v+1n);assert.equal(await receipts(),n+1);
 const approved=await get(good.id);assert.equal(approved.state,'APPROVED');assert.equal(approved.netCertifiedAmount.toFixed(),'40');
 assert.equal(await owner.subcontractActionReplay.count({where:{entityId:good.id,actionType:'CERTIFICATION_APPROVE'}}),1);
 assert.equal(await owner.auditLog.count({where:{entityId:good.id,entityType:'SUBCONTRACT_CERTIFICATION',action:'APPROVAL_APPROVE'}}),1);
 await assert.rejects(approve.decideCertificationHeldXpBudget(ctx(checker),good.id,'APPROVE',keys[race.findIndex(r=>r.status==='fulfilled')],identity,'Independent mapped certification'));
 assert.deepEqual(await get(good.id),approved);assert.equal(await version(),v+1n);assert.equal(await receipts(),n+1);
 const rejectKey=randomUUID(),rejected=await reject.decideCertificationHeldXpBudget(ctx(checker),bad.id,'REJECT',rejectKey,identity,'Independent mapped rejection');
 assert.equal(rejected.result.state,'REJECTED');assert.deepEqual(rejected.beforeReservationEvidence,rejected.reservationEvidence);
 assert.equal((await get(bad.id)).state,'REJECTED');assert.equal(await owner.subcontractActionReplay.count({where:{entityId:bad.id,actionType:'CERTIFICATION_REJECT'}}),1);
 assert.equal(await owner.auditLog.count({where:{entityId:bad.id,entityType:'SUBCONTRACT_CERTIFICATION',action:'APPROVAL_REJECT'}}),1);
 assert.equal(await version(),v+2n);assert.equal(await receipts(),n+2);
 await assert.rejects(reject.decideCertificationHeldXpBudget(ctx(checker),bad.id,'REJECT',rejectKey,identity,'Independent mapped rejection'));
 assert.equal(await version(),v+2n);assert.equal(await receipts(),n+2);
 console.log(JSON.stringify({status:'XP_BUDGET_MAPPED_CERTIFICATION_DECISIONS_NATIVE_PASS',migrations:migrations[0].n,approvedActual:'40',remainingCommitment:'60',rejectCovered:'20',
  rejectionExposureUnchanged:true,missingAuditRollback:true,historicalRejectionReadDenial:true,concurrency:true,replayDenied:true,restrictedAcl:true,physicalControlledEvidence:false,runtimeAdmission:false,productionAuthorized:false}));
}
// The same three actual commands, now inside the budget fence with one
// restricted login each. A Project held by another open item stays held.
async function exerciseSubcontractReleases({e,owner,buyer,checker,outsider,migrations}){
 const r=e.protectedReleases;assert.ok(r?.certification&&r.agreement&&r.variation);
 const login=async(role,url)=>{const db=connection(role,url);clients.push(db);await dbIdentity(db,role);return db;};
 const reverser=await login('xp_budget_certification_reverser',process.env.ERP_XP_BUDGET_CERTIFICATION_REVERSAL_URL),
  varier=await login('xp_budget_variation_reverser',process.env.ERP_XP_BUDGET_VARIATION_REVERSAL_URL),
  canceller=await login('xp_budget_agreement_canceller',process.env.ERP_XP_BUDGET_AGREEMENT_CANCELLATION_URL);
 const access=db=>new ProjectAccessService(db,new ProjectScopeService(new AuthorizationService()));
 const work=(db,audit=new AuditService(db))=>new SubcontractsWorkflowService(db,access(db),new ApprovalService(db),audit);
 const vary=db=>new SubcontractsVariationService(db,access(db),new ApprovalService(db),new AuditService(db),new NumberSequenceService(db));
 const reverse=(db,auth,key)=>subcontractServices(db).certification.reverseCertificationHeldXpBudget(ctx(auth),r.certification,'Certified in error',key,identity);
 const cancel=(db,auth,key,audit)=>work(db,audit).cancelAgreementHeldXpBudget(ctx(auth),r.agreement,'Scope withdrawn',key,identity);
 const withdraw=(db,auth,key)=>vary(db).reverseVariationHeldXpBudget(ctx(auth),r.variation,'Addition withdrawn',key,identity);
 const state=async()=>JSON.stringify(await owner.$queryRaw`SELECT
  (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM subcontract_certifications c) AS certifications,(SELECT jsonb_agg(to_jsonb(v) ORDER BY v.id) FROM subcontract_variations v) AS variations,
  (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM subcontract_agreements a) AS agreements,(SELECT count(*)::int FROM subcontract_action_replays) AS replays,
  (SELECT count(*)::int FROM audit_logs) AS audits,(SELECT count(*)::int FROM xp_budget_writer_scopes) AS scopes,
  (SELECT jsonb_agg(to_jsonb(p)-'advanced_xid' ORDER BY p.project_id) FROM xp_project_budget_versions p) AS versions`);
 const code=expected=>err=>err.getResponse?.()?.code===expected;
 const denied=/42501|permission denied/i;
 const raw=(db,fn)=>db.$transaction(fn,{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
 const start=await state();
 // Identities cannot be exchanged, and none can touch a value or bypass the fence.
 await assert.rejects(raw(reverser,t=>t.$executeRawUnsafe('SET ROLE xp_budget_agreement_canceller')),denied);
 await assert.rejects(raw(reverser,t=>t.$executeRaw`UPDATE subcontract_certifications SET certified_gross=1 WHERE id=${r.certification}::uuid`),denied);
 await assert.rejects(raw(varier,t=>t.$executeRaw`UPDATE subcontract_variations SET value_delta=1 WHERE id=${r.variation}::uuid`),denied);
 await assert.rejects(raw(canceller,t=>t.$executeRaw`UPDATE subcontract_agreements SET original_value=1 WHERE id=${r.agreement}::uuid`),denied);
 await assert.rejects(raw(canceller,t=>t.$executeRaw`UPDATE subcontract_certifications SET state='REVERSED' WHERE id=${r.certification}::uuid`),denied);
 await assert.rejects(raw(reverser,t=>t.$executeRaw`UPDATE subcontract_certifications SET state='REVERSED' WHERE id=${r.certification}::uuid`),/XP_BUDGET_WRITER_SCOPE_HOLD/);
 // Even with a correctly opened fence, a bare status change has no command evidence.
 await assert.rejects(raw(canceller,async t=>{
  const [pin]=await t.$queryRaw`SELECT version FROM xp_project_budget_version_read(${e.company}::uuid,${r.cancelProject}::uuid)`;
  await t.$queryRaw`SELECT * FROM xp_project_budget_version_advance(${e.company}::uuid,${r.cancelProject}::uuid,${pin.version}::bigint)`;
  await t.$queryRaw`SELECT "transactionId" FROM xp_budget_writer_scope_open(${e.company}::uuid,ARRAY[${r.cancelProject}::uuid])`;
  await t.$executeRaw`UPDATE subcontract_agreements SET approval_state='CANCELLED',cancelled_at=now(),cancelled_by_user_id=${checker.userId}::uuid,cancellation_reason='Forged' WHERE id=${r.agreement}::uuid`;
 }),/XP_BUDGET_SUBCONTRACT_RELEASE_SHAPE_HOLD/);
 await assert.rejects(reverse(canceller,checker,randomUUID()),code('XP_BUDGET_PROTECTED_SUBMISSION_HOLD'));
 await assert.rejects(cancel(canceller,buyer,randomUUID()),code('XP_BUDGET_PROTECTED_SUBMISSION_HOLD'));
 await assert.rejects(cancel(canceller,outsider,randomUUID()),err=>[403,404].includes(err.getStatus?.()));
 // The unrelated unallocated agreement still holds this Project's reversal.
 await assert.rejects(reverse(reverser,checker,randomUUID()),err=>code('XP_BUDGET_D02_SOURCE_HOLD')(err)&&err.getResponse().detail.includes('ceiling is not fully allocated'));
 const real=new AuditService(canceller),silent={record:async(entry,t)=>entry.action==='CANCEL'?undefined:real.record(entry,t)};
 await assert.rejects(cancel(canceller,checker,randomUUID(),silent),err=>code('XP_BUDGET_D02_SOURCE_HOLD')(err)&&err.getResponse().detail.includes('cancellation history'));
 assert.equal(await state(),start);
 const once=async(run,project,actual,remaining,target)=>{
  const version=async()=>(await owner.$queryRaw`SELECT version FROM xp_project_budget_versions WHERE company_id=${e.company}::uuid AND project_id=${project}::uuid`)[0].version;
  const receipts=()=>owner.$queryRaw`SELECT count(*)::int AS n FROM xp_budget_writer_scopes`,v=await version(),n=(await receipts())[0].n;
  const keys=[randomUUID(),randomUUID()],race=await Promise.allSettled(keys.map(run)),won=race.findIndex(x=>x.status==='fulfilled');
  assert.equal(race.filter(x=>x.status==='fulfilled').length,1,JSON.stringify(race.map(x=>String(x.reason))));
  const value=race[won].value,row=value.reservationEvidence.find(p=>p.projectId===project);
  assert.deepEqual([row.recognizedActual,row.remainingCommitment,row.pendingReservation,row.approvedBudget],[actual,remaining,'0','150']);
  assert.deepEqual(value.subcontractRelease,{projectId:project,...target});
  assert.equal(await version(),v+1n);assert.equal((await receipts())[0].n,n+1);
  const settled=await state();await assert.rejects(run(keys[won]));assert.equal(await state(),settled);
 };
 await once(key=>cancel(canceller,checker,key),r.cancelProject,'40','60',{actual:'0',released:'50',restored:'0'});
 await once(key=>reverse(reverser,checker,key),r.cancelProject,'0','100',{actual:'40',released:'0',restored:'40'});
 await once(key=>withdraw(varier,checker,key),r.varyProject,'0','100',{actual:'0',released:'10',restored:'0'});
 console.log(JSON.stringify({status:'XP_BUDGET_PROTECTED_SUBCONTRACT_RELEASES_NATIVE_PASS',migrations:migrations[0].n,agreementCancellation:true,certificationReversal:true,
  variationReversal:true,otherHoldPreserved:true,forgedStatusDenied:true,missingAuditRollback:true,concurrency:true,replayDenied:true,restrictedAcl:true,runtimeAdmission:false,productionAuthorized:false}));
}
// One synthetic Project whose agreements, work orders, certifications and
// variations are all created and approved by the actual services.
async function releaseProject({f,customer,buyer,checker,codes,variationCode,work},code){
 const project=await owner.project.create({data:{companyId:f.company.id,customerId:customer.id,projectCode:code,projectName:'Synthetic subcontract releases',
  contractValue:'1000',plannedStartDate:new Date('2026-01-01'),plannedCompletionDate:new Date('2027-12-31')}});
 await owner.projectMember.createMany({data:[f.buyer,f.buyerChecker].map(actor=>({projectId:project.id,employeeId:actor.employee.id,projectRole:'Synthetic XP scope'}))});
 const wbs=await owner.wbsElement.create({data:{projectId:project.id,wbsCode:'SR',wbsName:'Releases'}});
 const subcontractor=await owner.subcontractor.create({data:{companyId:f.company.id,subcontractorCode:code,subcontractorName:'Synthetic release subcontractor'}});
 const access=new ProjectAccessService(owner,new ProjectScopeService(new AuthorizationService()));
 const variations=new SubcontractsVariationService(owner,access,new ApprovalService(owner),new AuditService(owner),new NumberSequenceService(owner));
 const {claims,certification}=subcontractServices(owner);
 const agree=async(number,value)=>{
  const row=await owner.subcontractAgreement.create({data:{companyId:f.company.id,projectId:project.id,subcontractorId:subcontractor.id,
   agreementNumber:number,originalValue:value,currencyCode:'THB',scopeOfWork:'Synthetic release scope',createdByUserId:buyer.userId}});
  await work.submitInitialAgreement(ctx(buyer),row.id,codes.agreement,randomUUID());
  await work.approveInitialAgreement(ctx(checker),row.id,randomUUID(),'Independent agreement approval');return row;
 };
 const order=async(agreement,amount)=>{
  const wo=await work.createWorkOrder(ctx(buyer),agreement.id,{scopeOfWork:'Entire commitment',amount,wbsElementId:wbs.id,costCodeId:f.costCode.id});
  await work.submitWorkOrder(ctx(buyer),wo.id,codes.workOrder,randomUUID());await work.approveWorkOrder(ctx(checker),wo.id,randomUUID(),'Independent WO approval');
  return wo;
 };
 const certify=async(agreement,wo,amount)=>{
  const claim=await claims.createClaim(ctx(buyer),agreement.id,{periodStart:new Date('2026-03-10'),periodEnd:new Date('2026-03-10')});
  await claims.addLine(ctx(buyer),claim.id,{workOrderId:wo.id,amount});await claims.submitClaim(ctx(buyer),claim.id,randomUUID());
  await claims.assessClaim(ctx(checker),claim.id,{assessedAmount:amount,reason:'Independent assessment',actionKey:randomUUID()});
  const cert=await certification.createCertification(ctx(buyer),claim.id,{certifiedGross:amount});
  await certification.submitCertification(ctx(buyer),cert.id,codes.certification,randomUUID());
  await certification.approveCertification(ctx(checker),cert.id,randomUUID(),'Independent certification');
  return cert;
 };
 const vary=async(agreement,valueDelta)=>{
  const variation=await variations.createVariation(ctx(buyer),agreement.id,{valueDelta,scopeChange:'Synthetic addition',reason:'Synthetic change',createKey:randomUUID()});
  await variations.submitVariation(ctx(buyer),variation.id,variationCode,randomUUID());
  await variations.approveVariation(ctx(checker),variation.id,randomUUID(),'Independent variation');
  return variation;
 };
 return {project,wbs,access,certification,variations,agree,order,certify,vary};
}
// Actual approve, reverse and cancel services in a separate Project, before the
// held writer guard exists. Proves the reader against the canonical cost report.
async function proveSubcontractReleases(input){
 const {f,buyer,checker,costReader,work}=input;
 const {project,access,certification,variations,agree,order,certify,vary}=await releaseProject(input,'XP-D04-R'),report=new CostControlService(owner,access);
 const serial=fn=>owner.$transaction(fn,{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
 const exposure=()=>serial(async t=>{
  const rows=[...(await readHeldSubcontractExposure(t,f.company.id,project.id)).values()];
  const total=key=>rows.reduce((sum,row)=>sum.plus(row[key]),new Prisma.Decimal(0));
  const totals=(await report.readHeldBudgetCategoryExposure(t,costReader,project.id)).totals;
  assert.equal((totals.actualCost.subcontract??new Prisma.Decimal(0)).toFixed(),total('actual').toFixed(),'canonical actual');
  assert.equal((totals.remainingCommitment.subcontract??new Prisma.Decimal(0)).toFixed(),total('remaining').toFixed(),'canonical remaining');
  return [total('actual').toFixed(),total('remaining').toFixed()];
 });
 const holds=(promise,detail)=>assert.rejects(promise,err=>err.getResponse?.()?.code==='XP_BUDGET_D02_SOURCE_HOLD'&&err.getResponse().detail.includes(detail));
 // Decided headers are immutable in PostgreSQL, so contradict the history with
 // a second release audit, inside a transaction that never commits.
 const contradicted=async(entityType,entityId,action,detail)=>{
  const rollback=Error('ROLLBACK_ONLY');
  await assert.rejects(serial(async t=>{await t.auditLog.create({data:{companyId:f.company.id,entityType,entityId,action,actorUserId:buyer.userId,oldValues:{},newValues:{}}});
   await holds(readHeldSubcontractExposure(t,f.company.id,project.id),detail);throw rollback;}),err=>err===rollback);
 };
 const main=await agree('XP-D04-R-MAIN','100.00');
 const wo=await order(main,'100.00');
 assert.deepEqual(await exposure(),['0','100']);
 const cert=await certify(main,wo,'40');
 assert.deepEqual(await exposure(),['40','60']);
 await certification.reverseCertification(ctx(checker),cert.id,'Synthetic certified in error',randomUUID());
 assert.deepEqual(await exposure(),['0','100']);
 await contradicted('SUBCONTRACT_CERTIFICATION',cert.id,'REVERSE','reversal history');
 const variation=await vary(main,'10.00');
 await holds(exposure(),'ceiling is not fully allocated');
 await variations.reverseVariation(ctx(checker),variation.id,'Synthetic addition withdrawn',randomUUID());
 assert.deepEqual(await exposure(),['0','100']);
 await contradicted('SUBCONTRACT_VARIATION',variation.id,'REVERSE','reversal history');
 const spare=await agree('XP-D04-R-CANCEL','50.00');
 await holds(exposure(),'ceiling is not fully allocated');
 await work.cancelAgreement(ctx(checker),spare.id,'Synthetic scope withdrawn',randomUUID());
 assert.deepEqual(await exposure(),['0','100']);
 await contradicted('SUBCONTRACT_AGREEMENT',spare.id,'CANCEL','cancellation history');
 assert.deepEqual(await exposure(),['0','100']);
 console.log(JSON.stringify({status:'XP_BUDGET_SUBCONTRACT_RELEASES_NATIVE_PASS',certificationReversal:['40+60','0+100'],variationReversal:true,
  agreementCancellation:true,canonicalReportEqual:true,contradictoryHistoryDenied:true,protectedWriter:false,runtimeAdmission:false,productionAuthorized:false}));
}
try {
  await dbIdentity(owner,'erp_ci');
  const migrations=await owner.$queryRaw`SELECT count(*)::int AS n FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
  assert.ok(migrations[0].n>0);
  if(['seed','seed-direct-po-rejection','seed-certification','seed-certification-decisions','seed-budget-revision','seed-consolidated','seed-consolidated-decisions','seed-excess','seed-excess-approval','seed-po-rejected','seed-po-rejected-missing-audit'].includes(process.argv[2])){
    const mode=process.argv[2],excess=mode.startsWith('seed-excess'),rejected=mode.startsWith('seed-po-rejected');
    assert.equal(await owner.company.count(),0);
    const f=await receivingFixture(owner,false,0);
    const {finance,budget,supplierFinance}=services(owner);
    const codes=['finance.client_invoice.submit','finance.supplier_invoice.submit','budget.cost.full_view'];
    const perms=await owner.permission.findMany({where:{permissionCode:{in:codes}}});
    assert.equal(perms.length,codes.length);
    await owner.rolePermission.createMany({data:[f.buyer,f.outsider].flatMap(a=>perms.map(p=>({roleId:a.role.id,permissionId:p.id})))});
    const rejectionPermission=await owner.permission.findUniqueOrThrow({where:{permissionCode:'finance.supplier_invoice.reject'}});
    const costPermission=perms.find(p=>p.permissionCode==='budget.cost.full_view');
    const poApprovePermission=await owner.permission.findUniqueOrThrow({where:{permissionCode:'procurement.po.approve'}});
    // Give the outside actor the action capability, but intentionally no
    // Project membership or approval-step role, to isolate scope denial.
    await owner.rolePermission.create({data:{roleId:f.outsider.role.id,permissionId:poApprovePermission.id}});
    const poRejectPermission=await owner.permission.findUniqueOrThrow({where:{permissionCode:'procurement.po.reject'}});
    await owner.rolePermission.create({data:{roleId:f.outsider.role.id,permissionId:poRejectPermission.id}});
    await owner.rolePermission.createMany({data:[... [f.buyer,f.outsider,f.buyerChecker].map(a=>({roleId:a.role.id,permissionId:rejectionPermission.id})),
      {roleId:f.buyerChecker.role.id,permissionId:costPermission.id}],skipDuplicates:true});
    // Isolated named actors only, never retained ERP grants.
    for(const [actor,roleCode] of [[f.buyer,'PROCUREMENT_OFFICER'],[f.pm,'PROJECT_MANAGER'],[f.buyerChecker,'MANAGEMENT']])
      await owner.role.update({where:{id:actor.role.id},data:{roleCode}});
    const viewPermission=await owner.permission.findUniqueOrThrow({where:{permissionCode:'procurement.po.view'}});
    await owner.rolePermission.create({data:{roleId:f.pm.role.id,permissionId:viewPermission.id}});
    await owner.systemSetting.create({data:{companyId:f.company.id,settingKey:'PUR10_NAMED_ACTORS_V1',settingValue:{jai:f.buyer.user.id,khaimook:f.pm.user.id,ben:f.buyerChecker.user.id}}});
    const buyer=await f.sessions.resolve(f.buyer.session.sessionToken);const reviewedChecker=await f.sessions.resolve(f.buyerChecker.session.sessionToken);assert.ok(buyer&&reviewedChecker);
    const customer=await owner.customer.findFirstOrThrow({where:{companyId:f.company.id}});
    const workflow=async(type)=>owner.approvalWorkflow.create({data:{companyId:f.company.id,workflowCode:'XP-'+type,workflowName:'Synthetic '+type,entityType:type,
      steps:{create:[{stepNo:1,stepName:'Independent approval',requiredApprovals:1,stepRoles:{create:[{roleId:f.buyerChecker.role.id}]}}]}}});
    const bw=await workflow('BUDGET_REVISION'),fw=await workflow('CLIENT_INVOICE'),sw=await workflow('SUPPLIER_INVOICE');
    await owner.numberSequence.create({data:{companyId:f.company.id,entityType:'BUDGET_REVISION',sequenceCode:'BUDGET_REVISION',formatTemplate:'BRYYMM-###',resetRule:'MONTHLY'}});
    const boq=await budget.createBoq(ctx(buyer),f.project.id,'Synthetic XP budget');
    const section=await budget.createSection(ctx(buyer),boq.id,{sectionCode:'01',sectionName:'Materials',sortOrder:1});
    const wbs=await owner.wbsElement.findFirstOrThrow({where:{projectId:f.project.id}});
    await budget.createItem(ctx(buyer),boq.id,{sectionId:section.id,itemCode:'MAT',description:'Synthetic cost budget',
      quantity:new Prisma.Decimal(50),rate:new Prisma.Decimal(10),uomId:f.uom.id,wbsId:wbs.id,costCodeId:f.costCode.id,sortOrder:1});
    const other=await owner.costCode.create({data:{companyId:f.company.id,costCode:'OTHER',costName:'Other'}});
    await budget.createItem(ctx(buyer),boq.id,{sectionId:section.id,itemCode:'OTHER',description:'Other cost budget',
      quantity:new Prisma.Decimal(50),rate:new Prisma.Decimal(10),uomId:f.uom.id,wbsId:wbs.id,costCodeId:other.id,sortOrder:2});
    const revision=await budget.createRevisionDraft(ctx(buyer),f.project.id,'Synthetic source only');
    await budget.submitRevision(ctx(buyer),revision.id,bw.workflowCode);
    await budget.approveRevision(ctx(reviewedChecker),revision.id,'Independent synthetic approval');
    const b=await owner.budgetRevision.findUniqueOrThrow({where:{id:revision.id},include:{approvalInstance:true}});
    assert.equal(b.currencyCode,'THB');assert.equal(b.approvalInstance.approvalState,'APPROVED');
    const approvedLine=await owner.purchaseOrderLine.findFirstOrThrow({where:{purchaseOrderId:f.po.id}});
    const actual=await supplierFinance.createInvoice(ctx(buyer),f.project.id,{supplierId:f.supplier.id,supplierReference:'XP-SYN-ACTUAL',
      invoiceDate:new Date('2026-12-17'),createKey:randomUUID(),lines:[
        {description:'Linked recognized actual',amount:new Prisma.Decimal(30),purchaseOrderLineId:approvedLine.id,wbsId:wbs.id,costCodeId:f.costCode.id},
        {description:'Independent recognized actual',amount:new Prisma.Decimal(20),wbsId:wbs.id,costCodeId:f.costCode.id}]});
    await supplierFinance.submit(ctx(buyer),actual.id,sw.workflowCode,randomUUID());
    await supplierFinance.approve(ctx(reviewedChecker),actual.id,randomUUID(),'Independent synthetic supplier actual');
    const supplier=await supplierFinance.createInvoice(ctx(buyer),f.project.id,{supplierId:f.supplier.id,supplierReference:'XP-SYN-PENDING',
      invoiceDate:new Date('2026-12-17'),createKey:randomUUID(),lines:[{description:'Pending independent expense',amount:new Prisma.Decimal(15),wbsId:wbs.id,costCodeId:f.costCode.id}]});
    const extra=async(reference,amount,dimensions,link={})=>supplierFinance.createInvoice(ctx(buyer),f.project.id,{supplierId:f.supplier.id,supplierReference:reference,invoiceDate:new Date('2026-12-17'),createKey:randomUUID(),lines:[{description:reference,amount:new Prisma.Decimal(amount),...dimensions,...link}]});
    const mapped={wbsId:wbs.id,costCodeId:f.costCode.id};
    const categoryOver=await extra('XP-D02-CATEGORY-OVER',400,mapped);
    const projectOver=await extra('XP-D02-PROJECT-OVER',900,mapped);
    const unmapped=await extra('XP-D02-UNMAPPED',1,{});
    // Real Finance domain rejection retained as historical evidence before
    // executor provisioning. It must not become spendable merely from a state
    // label: the protected reader corroborates the exact approval action.
    const rejectedHistory=await extra('XP-D02-REJECTED-HISTORY',400,mapped);
    await supplierFinance.submit(ctx(buyer),rejectedHistory.id,sw.workflowCode,randomUUID());
    await supplierFinance.reject(ctx(reviewedChecker),rejectedHistory.id,randomUUID(),'Independent synthetic rejection');
    const linkedPending=await extra('XP-D02-LINKED',25,mapped,{purchaseOrderLineId:approvedLine.id});
    // Persist a linked reservation on the financially locked PO; its remaining commitment covers it.
    await supplierFinance.submit(ctx(buyer),linkedPending.id,sw.workflowCode,randomUUID());
    await assert.rejects(f.orders.revise(ctx(buyer),f.po.id,'Locked synthetic revision'),
      err=>err.getResponse?.()?.code==='PO_REVISION_FINANCE_SOURCE_LOCKED');
    // Independent approved demand and award for the eligible revision.
    const today=new Date(new Date().toISOString().slice(0,10)+'T00:00:00.000Z');
    const later=new Date(today.getTime()+14*86400000);
    const createDraftAward=async(projectId,wbsId,label,awardQuantity=10,existingDemandId)=>{
    let demandId=existingDemandId;
    if(!demandId){
    const pr=await f.procurement.createRequest(ctx(buyer),projectId,'Independent XP '+label+' demand');
    const line=await f.procurement.createLine(ctx(buyer),pr.id,{lineType:'MATERIAL',materialId:f.material.id,
      quantity:new Prisma.Decimal(10),uomId:f.uom.id,wbsId,costCodeId:f.costCode.id,requiredOnSite:later});
    await f.procurement.submitRequest(ctx(buyer),pr.id,f.prWorkflow.workflowCode);
    await f.procurement.approveRequest(ctx(reviewedChecker),pr.id,'Independent demand approval');
    demandId=line.id;
    }
    const rfq=await f.sourcing.createRfq(ctx(buyer),projectId,{closingDate:later,lines:[{purchaseRequestLineId:demandId,quantity:new Prisma.Decimal(awardQuantity)}]});
    await f.sourcing.inviteSupplier(ctx(buyer),rfq.id,f.supplier.id);
    const quote=await f.sourcing.createQuotation(ctx(buyer),rfq.id,f.supplier.id,{quotationDate:today,supplierReference:'XP-'+label+'-Q'});
    const rfqLine=(await f.sourcing.getRfq(buyer,rfq.id)).lines[0];
    const quoted=await f.sourcing.upsertQuotationLine(ctx(buyer),quote.id,rfqLine.id,{quantity:new Prisma.Decimal(awardQuantity),unitPrice:new Prisma.Decimal(12)});
    const award=await f.sourcing.selectAward(ctx(buyer),rfqLine.id,quoted.id,'Independent revision award');
    return award;
    };
    const createDraftOrder=async(projectId,wbsId,label)=>{
    const award=await createDraftAward(projectId,wbsId,label);
    const eligible=await f.orders.createOrder(ctx(buyer),projectId,[award.id],'Independent XP '+label+' PO');
    await f.orders.updateOrder(ctx(buyer),eligible.id,{discountAmount:new Prisma.Decimal(0),freightAmount:new Prisma.Decimal(0),
      additionalChargeAmount:new Prisma.Decimal(0),vatRatePercent:new Prisma.Decimal(0)});
    return eligible;
    };
    const eligible=await createDraftOrder(f.project.id,wbs.id,'REV');
    await f.orders.submit(ctx(buyer),eligible.id,f.poWorkflow.workflowCode);
    await f.orders.approve(ctx(reviewedChecker),eligible.id,'Independent revision PO approval');
    const draft=await f.orders.revise(ctx(buyer),eligible.id,'Synthetic revision');
    const draftLine=await owner.purchaseOrderLine.findFirstOrThrow({where:{purchaseOrderId:draft.id}});
    await f.orders.updateLine(ctx(buyer),draftLine.id,{quantity:new Prisma.Decimal(8),...(excess?{unitPrice:new Prisma.Decimal(60)}:rejected?{unitPrice:new Prisma.Decimal(20)}:{})});
    if(mode==='seed-excess-approval'||rejected){
      // Existing submitted history from before protected admission. An
      // over-limit approval must still deny without changing that history.
      await f.orders.submit(ctx(buyer),draft.id,f.poWorkflow.workflowCode);
      if(mode==='seed-po-rejected')await f.orders.reject(ctx(reviewedChecker),draft.id,'Independent rejected amendment');
      if(mode==='seed-po-rejected-missing-audit'){
        const saved=await owner.purchaseOrder.findUniqueOrThrow({where:{id:draft.id}});
        // Deliberately simulate historical incomplete PO evidence using the
        // actual shared approval domain, without its matching PO audit.
        await services(owner).approvals.reject(saved.approvalInstanceId,reviewedChecker,buyer.userId,'Orphaned historical PO rejection');
      }
    }
    // A separate assigned project intentionally lacks an approved cost budget.
    await owner.projectMember.create({data:{projectId:f.unassigned.id,employeeId:f.buyer.employee.id,projectRole:'Buyer'}});
    const missingBudget=await finance.create(ctx(buyer),f.unassigned.id,{customerId:customer.id,invoiceDate:new Date('2026-12-17'),
      createKey:randomUUID(),lines:[{description:'No approved budget source',amount:new Prisma.Decimal(25)}]});
    const invoice=await finance.create(ctx(buyer),f.project.id,{customerId:customer.id,invoiceDate:new Date('2026-12-17'),
      createKey:randomUUID(),lines:[{description:'Synthetic invoice',amount:new Prisma.Decimal(50)}]});
    // Distinct Project: actual approved Cost BOQ revision and fully mapped
    // subcontract/work order, exercised at the end without another DB/CI run.
    let mappedSubcontract=null, protectedReleases=null, poRejection=null, reviewedRevision=null, consolidatedCase=null, consolidatedDecisionCase=null;
    if(mode==='seed'||mode==='seed-certification'||mode==='seed-certification-decisions'||mode==='seed-budget-revision'){
      const project=await owner.project.create({data:{companyId:f.company.id,customerId:customer.id,projectCode:'XP-D04',projectName:'Synthetic mapped subcontract',
        contractValue:'1000',plannedStartDate:new Date('2026-01-01'),plannedCompletionDate:new Date('2027-12-31')}});
      await owner.projectMember.createMany({data:[f.buyer,f.buyerChecker].map(actor=>({projectId:project.id,employeeId:actor.employee.id,projectRole:'Synthetic XP scope'}))});
      const dimension=await owner.wbsElement.create({data:{projectId:project.id,wbsCode:'SC',wbsName:'Mapped subcontract'}});
      const boq2=await budget.createBoq(ctx(buyer),project.id,'Synthetic mapped Cost BOQ');
      const sec=await budget.createSection(ctx(buyer),boq2.id,{sectionCode:'01',sectionName:'Subcontract',sortOrder:1});
      const item=await budget.createItem(ctx(buyer),boq2.id,{sectionId:sec.id,itemCode:'SC',description:'Mapped subcontract budget',
        quantity:new Prisma.Decimal(1),rate:new Prisma.Decimal(140),uomId:f.uom.id,wbsId:dimension.id,costCodeId:f.costCode.id,sortOrder:1});
      const prior=await budget.createRevisionDraft(ctx(buyer),project.id,'Original 140');
      await budget.submitRevision(ctx(buyer),prior.id,bw.workflowCode);
      await budget.approveRevision(ctx(reviewedChecker),prior.id,'Independent original');
      await budget.updateItem(ctx(buyer),item.id,{rate:new Prisma.Decimal(150)});
      const revised=await budget.createRevisionDraft(ctx(buyer),project.id,'Revised 150');
      await budget.submitRevision(ctx(buyer),revised.id,bw.workflowCode);
      await budget.approveRevision(ctx(reviewedChecker),revised.id,'Independent revision');
      const subcontractor=await owner.subcontractor.create({data:{companyId:f.company.id,subcontractorCode:'XP-SC',subcontractorName:'Synthetic mapped subcontractor'}});
      const agreement=await owner.subcontractAgreement.create({data:{companyId:f.company.id,projectId:project.id,subcontractorId:subcontractor.id,
        agreementNumber:'XP-D04-AGREEMENT',originalValue:'100.00',currencyCode:'THB',scopeOfWork:'Synthetic fully mapped scope',createdByUserId:buyer.userId}});
      const agreementWorkflow=await workflow('SUBCONTRACT_AGREEMENT'),woWorkflow=await workflow('SUBCONTRACT_WORK_ORDER');
      const work=new SubcontractsWorkflowService(owner,new ProjectAccessService(owner,new ProjectScopeService(new AuthorizationService())),new ApprovalService(owner),new AuditService(owner));
      await work.submitInitialAgreement(ctx(buyer),agreement.id,agreementWorkflow.workflowCode,randomUUID());
      await work.approveInitialAgreement(ctx(reviewedChecker),agreement.id,randomUUID(),'Independent agreement approval');
      const wo=await work.createWorkOrder(ctx(buyer),agreement.id,{scopeOfWork:'Entire mapped commitment',amount:'100.00',wbsElementId:dimension.id,costCodeId:f.costCode.id});
      await work.submitWorkOrder(ctx(buyer),wo.id,woWorkflow.workflowCode,randomUUID());
      await work.approveWorkOrder(ctx(reviewedChecker),wo.id,randomUUID(),'Independent WO approval');
      const create=async(amount,reference)=>supplierFinance.createInvoice(ctx(buyer),project.id,{
        supplierId:f.supplier.id,supplierReference:reference,invoiceDate:new Date('2026-12-17'),createKey:randomUUID(),
        lines:[{description:reference,amount:new Prisma.Decimal(amount),wbsId:dimension.id,costCodeId:f.costCode.id}]});
      const exact=await create(50,'XP-D04-EXACT'),over=await create(1,'XP-D04-OVER');
      const certCodes=['subcontracts.claim.view','subcontracts.claim.create','subcontracts.claim.edit','subcontracts.claim.submit','subcontracts.assessment.assess',
        'subcontracts.assessment.view','subcontracts.certification.view','subcontracts.certification.create','subcontracts.certification.submit','subcontracts.certification.approve','subcontracts.certification.reject'];
      const certPerms=await owner.permission.findMany({where:{permissionCode:{in:certCodes}}});assert.equal(certPerms.length,certCodes.length);
      await owner.rolePermission.createMany({data:[f.buyer,f.buyerChecker,f.outsider].flatMap(actor=>certPerms.map(permission=>({roleId:actor.role.id,permissionId:permission.id}))),skipDuplicates:true});
      const sourceBuyer=await f.sessions.resolve(f.buyer.session.sessionToken),sourceChecker=await f.sessions.resolve(f.buyerChecker.session.sessionToken);
      assert.ok(sourceBuyer&&sourceChecker);
      const {claims,certification}=subcontractServices(owner);
      const certWorkflow=await workflow('SUBCONTRACT_CERTIFICATION');
      const draftCert=async(day,amount,gross)=>{
        const claim=await claims.createClaim(ctx(sourceBuyer),agreement.id,{periodStart:new Date('2026-02-'+day),periodEnd:new Date('2026-02-'+day)});
        await claims.addLine(ctx(sourceBuyer),claim.id,{workOrderId:wo.id,amount});
        await claims.submitClaim(ctx(sourceBuyer),claim.id,randomUUID());
        await claims.assessClaim(ctx(sourceChecker),claim.id,{assessedAmount:amount,reason:'Independent synthetic assessed allocation',actionKey:randomUUID()});
        return certification.createCertification(ctx(sourceBuyer),claim.id,{certifiedGross:gross});
      };
      const cert=await draftCert('10','40','40'),partialCert=await draftCert('20','25','20'),rejectCert=await draftCert('25','20','20');
      if(mode==='seed'||mode==='seed-certification-decisions'){
        const variationWorkflow=await workflow('SUBCONTRACT_VARIATION');
        const input={f,customer,buyer:sourceBuyer,checker:sourceChecker,costReader:sourceBuyer,work,variationCode:variationWorkflow.workflowCode,
          codes:{agreement:agreementWorkflow.workflowCode,workOrder:woWorkflow.workflowCode,certification:certWorkflow.workflowCode}};
        await proveSubcontractReleases(input);
        // Two budgeted Projects for the protected lane. Approved Cost BOQ 150.
        const budgeted=async code=>{
          const scope=await releaseProject(input,code),costBoq=await budget.createBoq(ctx(buyer),scope.project.id,'Synthetic release Cost BOQ');
          const section=await budget.createSection(ctx(buyer),costBoq.id,{sectionCode:'01',sectionName:'Subcontract',sortOrder:1});
          await budget.createItem(ctx(buyer),costBoq.id,{sectionId:section.id,itemCode:'SC',description:'Release budget',quantity:new Prisma.Decimal(1),
            rate:new Prisma.Decimal(150),uomId:f.uom.id,wbsId:scope.wbs.id,costCodeId:f.costCode.id,sortOrder:1});
          const approved=await budget.createRevisionDraft(ctx(buyer),scope.project.id,'Release 150');
          await budget.submitRevision(ctx(buyer),approved.id,bw.workflowCode);await budget.approveRevision(ctx(reviewedChecker),approved.id,'Independent release budget');
          const agreement=await scope.agree(code+'-MAIN','100.00'),wo=await scope.order(agreement,'100.00');
          return {...scope,agreement,wo};
        };
        const cancelScope=await budgeted('XP-D04-PC'),varyScope=await budgeted('XP-D04-PV');
        const releaseCert=await cancelScope.certify(cancelScope.agreement,cancelScope.wo,'40'),spare=await cancelScope.agree('XP-D04-PC-SPARE','50.00');
        const releaseVariation=await varyScope.vary(varyScope.agreement,'10.00');
        protectedReleases={cancelProject:cancelScope.project.id,certification:releaseCert.id,agreement:spare.id,varyProject:varyScope.project.id,variation:releaseVariation.id};
        const releaseCodes=['subcontracts.certification.reverse','subcontracts.variation.view','subcontracts.variation.reverse','subcontracts.agreement.view','subcontracts.agreement.cancel'];
        const releasePerms=await owner.permission.findMany({where:{permissionCode:{in:releaseCodes}}});assert.equal(releasePerms.length,releaseCodes.length);
        await owner.rolePermission.createMany({data:[f.buyerChecker,f.outsider].flatMap(actor=>releasePerms.map(p=>({roleId:actor.role.id,permissionId:p.id}))),skipDuplicates:true});
      }
      mappedSubcontract={project:project.id,agreement:agreement.id,wo:wo.id,prior:prior.id,revised:revised.id,exact:exact.id,over:over.id,
        certification:cert.id,partialCertification:partialCert.id,rejectCertification:rejectCert.id,certificationWorkflow:certWorkflow.workflowCode};
      if(mode==='seed'||mode==='seed-budget-revision'){
        // Downsize the reviewed budget below its already covered WO amount,
        // while preserving the existing approved revision until approval.
        await budget.updateItem(ctx(sourceBuyer),item.id,{rate:new Prisma.Decimal(90)});
        const down=await budget.createRevisionDraft(ctx(sourceBuyer),project.id,'Unsafe below existing commitments');
        await budget.submitRevision(ctx(sourceBuyer),down.id,bw.workflowCode);
        // Independent existing Project: raise the material category while
        // retaining its actuals, approved POs and pending reservations.
        const mainItem=await owner.boqItem.findFirstOrThrow({where:{boqId:boq.id,itemCode:'MAT'}});
        await budget.updateItem(ctx(sourceBuyer),mainItem.id,{rate:new Prisma.Decimal(12)});
        const up=await budget.createRevisionDraft(ctx(sourceBuyer),f.project.id,'Reviewed increase of material category');
        await budget.submitRevision(ctx(sourceBuyer),up.id,bw.workflowCode);
        const approvalPermission=await owner.permission.findUniqueOrThrow({where:{permissionCode:'budget.revision.approve'}});
        await owner.rolePermission.createMany({data:[f.buyer,f.buyerChecker,f.outsider].map(actor=>({roleId:actor.role.id,permissionId:approvalPermission.id})),skipDuplicates:true});
        reviewedRevision={down:down.id,downProject:project.id,downPrior:revised.id,up:up.id,upProject:f.project.id,upPrior:revision.id};
      }
    }
    if(mode==='seed'||mode==='seed-direct-po-rejection'){
      // Independent project avoids changing any existing exposure witness.
      const project=await owner.project.create({data:{companyId:f.company.id,customerId:customer.id,projectCode:'XP-D03',projectName:'Synthetic direct PO rejection',
        contractValue:'1000',plannedStartDate:new Date('2026-01-01'),plannedCompletionDate:new Date('2027-12-31')}});
      await owner.projectMember.createMany({data:[f.buyer,f.buyerChecker].map(actor=>({projectId:project.id,employeeId:actor.employee.id,projectRole:'Synthetic XP scope'}))});
      const dimension=await owner.wbsElement.create({data:{projectId:project.id,wbsCode:'D03',wbsName:'PO rejection'}});
      const b3=await budget.createBoq(ctx(buyer),project.id,'Synthetic PO rejection budget');
      const sec=await budget.createSection(ctx(buyer),b3.id,{sectionCode:'01',sectionName:'Materials',sortOrder:1});
      await budget.createItem(ctx(buyer),b3.id,{sectionId:sec.id,itemCode:'MAT',description:'Synthetic rejection budget',
        quantity:new Prisma.Decimal(50),rate:new Prisma.Decimal(10),uomId:f.uom.id,wbsId:dimension.id,costCodeId:f.costCode.id,sortOrder:1});
      const rev=await budget.createRevisionDraft(ctx(buyer),project.id,'Synthetic rejection baseline');
      await budget.submitRevision(ctx(buyer),rev.id,bw.workflowCode);
      await budget.approveRevision(ctx(reviewedChecker),rev.id,'Independent synthetic rejection budget');
      const previous=await createDraftOrder(project.id,dimension.id,'REJECT-REV');
      await f.orders.submit(ctx(buyer),previous.id,f.poWorkflow.workflowCode);
      await f.orders.approve(ctx(reviewedChecker),previous.id,'Independent predecessor approval');
      const next=await f.orders.revise(ctx(buyer),previous.id,'Increased pending amendment');
      const nextLine=await owner.purchaseOrderLine.findFirstOrThrow({where:{purchaseOrderId:next.id}});
      await f.orders.updateLine(ctx(buyer),nextLine.id,{quantity:new Prisma.Decimal(8),unitPrice:new Prisma.Decimal(20)});
      const standalone=await createDraftOrder(project.id,dimension.id,'REJECT-INITIAL');
      poRejection={project:project.id,previous:previous.id,next:next.id,standalone:standalone.id};
    }
    if(mode==='seed'||mode==='seed-consolidated'||mode==='seed-consolidated-decisions'){
      const makeProject=async(label,limit)=>{
        const project=await owner.project.create({data:{companyId:f.company.id,customerId:customer.id,projectCode:'XP-D05-'+label,projectName:'Synthetic consolidated '+label,
          contractValue:'1000',plannedStartDate:new Date('2026-01-01'),plannedCompletionDate:new Date('2027-12-31')}});
        await owner.projectMember.createMany({data:[f.buyer,f.buyerChecker,f.pm].map(actor=>({projectId:project.id,employeeId:actor.employee.id,projectRole:'Synthetic XP scope'}))});
        const dim=await owner.wbsElement.create({data:{projectId:project.id,wbsCode:'D05',wbsName:'Allocated materials'}});
        const boq5=await budget.createBoq(ctx(buyer),project.id,'Synthetic consolidated budget');
        const section=await budget.createSection(ctx(buyer),boq5.id,{sectionCode:'01',sectionName:'Materials',sortOrder:1});
        await budget.createItem(ctx(buyer),boq5.id,{sectionId:section.id,itemCode:'MAT',description:'Allocated budget',quantity:new Prisma.Decimal(1),rate:new Prisma.Decimal(limit),
          uomId:f.uom.id,wbsId:dim.id,costCodeId:f.costCode.id,sortOrder:1});
        const rev=await budget.createRevisionDraft(ctx(buyer),project.id,'Reviewed consolidated limit '+limit);
        await budget.submitRevision(ctx(buyer),rev.id,bw.workflowCode);await budget.approveRevision(ctx(reviewedChecker),rev.id,'Independent consolidated budget');
        return {project:project.id,dim:dim.id};
      };
      const a=await makeProject('A',240),b=await makeProject('B',120);
      await owner.projectMember.create({data:{projectId:a.project,employeeId:f.outsider.employee.id,projectRole:'A only'}});
      const submitPermission=await owner.permission.findUniqueOrThrow({where:{permissionCode:'procurement.po.submit'}});
      await owner.rolePermission.createMany({data:[{roleId:f.outsider.role.id,permissionId:submitPermission.id}],skipDuplicates:true});
      const deps={access:new ProjectAccessService(owner,new ProjectScopeService(new AuthorizationService())),numbers:new NumberSequenceService(owner),audit:new AuditService(owner),approvals:new ApprovalService(owner)};
      const draft=async(label,pa=a,pb=b,component,componentValue=1)=>{
        const split=label==='FIRST'||label==='SECOND';
        const aa=await createDraftAward(pa.project,pa.dim,'D05-'+label+'-A',split?5:10),bb=await createDraftAward(pb.project,pb.dim,'D05-'+label+'-B');
        const awardIds=[aa.id,bb.id];
        if(split){
          const source=await owner.rfqLine.findUniqueOrThrow({where:{id:aa.rfqLineId},select:{purchaseRequestLineId:true}});
          const other=await createDraftAward(pa.project,pa.dim,'D05-'+label+'-A2',5,source.purchaseRequestLineId);
          awardIds.push(other.id);
        }
        const created=await createConsolidatedPo(owner,buyer,deps,{requestKey:randomUUID(),awardIds,remarks:'Owned fixture consolidated draft '+label});
        // Explicit synthetic fixture commercial source. The existing quote
        // policy intentionally holds UNKNOWN; don't default it in the writer.
        const fields=['discountAmount','freightAmount','additionalChargeAmount','vatRatePercent'];
        const zero=Object.fromEntries(fields.map(k=>[k,new Prisma.Decimal(0)]));
        const read=()=>owner.purchaseOrder.findUniqueOrThrow({where:{id:created.id}});
        const seed=data=>owner.purchaseOrder.update({where:{id:created.id},data});
        const stageHold=err=>String(err?.message).includes('XP_BUDGET_CONSOLIDATED_STAGE_HOLD');
        const fresh=await read();assert.ok(fields.every(k=>fresh[k]===null));
        if(component&&componentValue===null){
          const other=fields.find(k=>k!==component);
          // Prove the narrow seed exception denies ambiguous and mixed
          // commercial basis, and does not allow unrelated header edits.
          for(const data of [{...zero,[component]:null,[other]:null},
            {...zero,[component]:null,[other]:new Prisma.Decimal(1)},
            {...zero,[component]:null,remarks:'Unrelated seed header edit'}]){
            await assert.rejects(seed(data),stageHold);assert.deepEqual(await read(),fresh);
          }
        }
        const basis={...zero,...(component?{[component]:componentValue===null?null:new Prisma.Decimal(componentValue)}:{}),
          ...(label==='CHARGED'?{discountAmount:new Prisma.Decimal(1),freightAmount:new Prisma.Decimal(1),vatRatePercent:new Prisma.Decimal(1)}:{})};
        const seeded=await seed(basis);
        for(const k of fields)assert.equal(seeded[k]?.toFixed()??null,basis[k]?.toFixed()??null);
        if(component&&componentValue===null){
          // Once seeded, the exact unknown must not be silently normalized.
          await assert.rejects(seed(zero),stageHold);assert.deepEqual(await read(),seeded);
        }
        return created;
      };
      const first=await draft('FIRST'),second=await draft('SECOND');
      const componentOrders=[];
      for(const component of ['discountAmount','freightAmount','additionalChargeAmount','vatRatePercent']){
        // A discount lowers the cost and is admissible; CHARGED covers it.
        if(component!=='discountAmount')componentOrders.push({id:(await draft('HOLD-'+component,a,b,component)).id,component,expected:'1'});
        componentOrders.push({id:(await draft('UNKNOWN-'+component,a,b,component,null)).id,component,expected:null});
      }
      const ea=await makeProject('E','121.2'),eb=await makeProject('F','121.2');
      const charged={id:(await draft('CHARGED',ea,eb)).id,projects:[ea.project,eb.project]};
      consolidatedCase={a:a.project,b:b.project,first:first.id,second:second.id,componentOrders,charged};
      if(mode==='seed'||mode==='seed-consolidated-decisions'){
        const ca=await makeProject('C',120),cb=await makeProject('D',120);
        await owner.projectMember.create({data:{projectId:ca.project,employeeId:f.outsider.employee.id,projectRole:'C only'}});
        const head=await draft('DECISIONS',ca,cb);
        const current=async id=>owner.purchaseOrder.findUniqueOrThrow({where:{id},include:{lines:true}});
        const cmd=o=>({orderId:o.id,expectedUpdatedAt:o.updatedAt.toISOString(),requestKey:randomUUID()});
        let base=await current(head.id);
        await editConsolidatedPoDraft(owner,buyer,deps,{...cmd(base),lines:base.lines.map(l=>({lineId:l.id,quantity:'8'}))});
        base=await current(head.id);
        await submitConsolidatedPo(owner,buyer,deps,{...cmd(base),workflowCode:f.poWorkflow.workflowCode});
        await f.orders.decideConsolidatedXp(ctx(reviewedChecker),base.id,'APPROVE','Independent initial consolidated approval');
        base=await current(base.id);
        const next=await reviseConsolidatedPo(owner,buyer,deps,{...cmd(base),reason:'Synthetic independent atomic replacement'});
        let amended=await current(next.id);
        await editConsolidatedPoDraft(owner,buyer,deps,{...cmd(amended),lines:amended.lines.map(l=>({lineId:l.id,quantity:l.allocationProjectId===ca.project?'10':'7.0001'}))});
        amended=await current(next.id);
        await submitConsolidatedPo(owner,buyer,deps,{...cmd(amended),workflowCode:f.poWorkflow.workflowCode});
        consolidatedDecisionCase={a:ca.project,b:cb.project,prior:base.id,next:next.id,unrelated:first.id};
      }
    }
    writeFileSync(evidenceFile,JSON.stringify({mappedSubcontract,protectedReleases,poRejection,reviewedRevision,consolidatedCase,consolidatedDecisionCase,buyerSession:f.buyer.session.sessionToken,checkerSession:f.buyerChecker.session.sessionToken,
      outsiderSession:f.outsider.session.sessionToken,pmSession:f.pm.session.sessionToken,company:f.company.id,project:f.project.id,unassigned:f.unassigned.id,
      originalPo:eligible.id,po:draft.id,invoice:invoice.id,supplier:supplier.id,categoryOver:categoryOver.id,projectOver:projectOver.id,unmapped:unmapped.id,rejectedHistory:rejectedHistory.id,linkedPending:linkedPending.id,missingBudget:missingBudget.id,poWorkflow:f.poWorkflow.workflowCode,invoiceWorkflow:fw.workflowCode,supplierWorkflow:sw.workflowCode}),{mode:0o600});
    console.log('XP_BUDGET_MIGRATED_SEED_PASS');
  } else if(['exercise-excess-approval','exercise-po-rejected','exercise-po-rejected-missing-audit'].includes(process.argv[2])){
    const mode=process.argv[2],e=JSON.parse(readFileSync(evidenceFile,'utf8'));
    const approving=mode==='exercise-excess-approval';
    const actor=connection(approving?'xp_budget_po_amender':'xp_budget_executor',
      approving?process.env.ERP_XP_BUDGET_AMENDER_URL:process.env.ERP_XP_BUDGET_EXECUTOR_URL);
    clients.push(actor);await dbIdentity(actor,approving?'xp_budget_po_amender':'xp_budget_executor');
    const buyer=await new SessionService(owner).resolve(e.buyerSession),checker=await new SessionService(owner).resolve(e.checkerSession);assert.ok(buyer&&checker);
    const version=async()=> (await owner.$queryRaw`SELECT version FROM xp_project_budget_versions WHERE company_id=${e.company}::uuid AND project_id=${e.project}::uuid`)[0].version;
    const receipts=async()=> (await owner.$queryRaw`SELECT count(*)::int AS n FROM xp_budget_writer_scopes`)[0].n;
    const v=await version(),n=await receipts();
    const prior=await owner.purchaseOrder.findUniqueOrThrow({where:{id:e.originalPo},include:{approvalInstance:true,lines:true}});
    const draft=await owner.purchaseOrder.findUniqueOrThrow({where:{id:e.po},include:{approvalInstance:true,lines:true}});
    const readDraft=()=>owner.purchaseOrder.findUniqueOrThrow({where:{id:e.po},include:{approvalInstance:true,lines:true}});
    const readPrior=()=>owner.purchaseOrder.findUniqueOrThrow({where:{id:e.originalPo},include:{approvalInstance:true,lines:true}});
    assert.equal(prior.approvalInstance.approvalState,'APPROVED');assert.equal(prior.lines[0].amount.toFixed(),'120');
    const priorActionCount=await owner.approvalAction.count({where:{approvalInstanceId:draft.approvalInstanceId}});
    if(approving){
      assert.equal(draft.approvalInstance.approvalState,'SUBMITTED');assert.equal(draft.lines[0].amount.toFixed(),'480');
      await assert.rejects(services(actor).po.approveHeldXpBudgetAmendment(ctx(checker),e.po,identity,'Over-limit final approval'),
        err=>err.getResponse?.()?.code==='XP_BUDGET_D02_LIMIT_EXCEEDED'&&err.getResponse?.()?.detail.includes('category'));
      assert.deepEqual(await readDraft(),draft);assert.deepEqual(await readPrior(),prior);
      assert.equal(await owner.approvalAction.count({where:{approvalInstanceId:draft.approvalInstanceId}}),priorActionCount);
      assert.equal(await owner.auditLog.count({where:{entityId:e.po,action:'APPROVAL_APPROVE'}}),0);
      assert.equal(await version(),v);assert.equal(await receipts(),n);
      console.log(JSON.stringify({status:'XP_BUDGET_AMENDMENT_EXCESS_APPROVAL_NATIVE_PASS',migrations:migrations[0].n,categoryDenial:true,priorRetained:true,atomicRollback:true,runtimeAdmission:false}));
    }else{
      assert.equal(draft.approvalInstance.approvalState,'REJECTED');assert.equal(draft.lines[0].amount.toFixed(),'160');assert.equal(priorActionCount,1);
      const auditCount=await owner.auditLog.count({where:{entityId:e.po,entityType:'PURCHASE_ORDER',action:'APPROVAL_REJECT'}});
      const key=randomUUID(),submit=()=>services(actor).supplierFinance.submitHeldXpBudget(ctx(buyer),e.supplier,e.supplierWorkflow,key,identity);
      if(mode==='exercise-po-rejected'){
        assert.equal(auditCount,1);const result=await submit();
        assert.equal(result.reservationEvidence[0].remainingCommitment,'210');assert.equal(result.reservationEvidence[0].recognizedActual,'50');
        assert.equal(result.reservationEvidence[0].pendingReservation,'15');assert.equal(result.reservationEvidence[0].exposure,'275');
        assert.equal(await version(),v+1n);assert.equal(await receipts(),n+1);
      }else{
        assert.equal(auditCount,0);await assert.rejects(submit(),err=>err.getResponse?.()?.code==='XP_BUDGET_D02_SOURCE_HOLD'&&err.getResponse?.()?.detail.includes('PO rejection audit'));
        assert.equal((await owner.supplierInvoice.findUniqueOrThrow({where:{id:e.supplier}})).state,'DRAFT');
        assert.equal(await owner.financeActionReplay.count({where:{actionKey:key}}),0);assert.equal(await version(),v);assert.equal(await receipts(),n);
      }
      assert.deepEqual(await readDraft(),draft);assert.deepEqual(await readPrior(),prior);
      console.log(JSON.stringify({status:'XP_BUDGET_PO_REJECTION_AUDIT_NATIVE_PASS',mode,migrations:migrations[0].n,priorRetained:true,missingAuditDenied:mode!=='exercise-po-rejected',runtimeAdmission:false}));
    }
  } else if(process.argv[2]==='exercise-consolidated'){
    const e=JSON.parse(readFileSync(evidenceFile,'utf8'));
    const executor=connection('xp_budget_executor',process.env.ERP_XP_BUDGET_EXECUTOR_URL);
    const consolidatedSubmitter=connection('xp_budget_consolidated_submitter',process.env.ERP_XP_BUDGET_CONSOLIDATED_URL);
    clients.push(executor,consolidatedSubmitter);await dbIdentity(executor,'xp_budget_executor');await dbIdentity(consolidatedSubmitter,'xp_budget_consolidated_submitter');
    const sessions=new SessionService(owner),buyer=await sessions.resolve(e.buyerSession),outsider=await sessions.resolve(e.outsiderSession);assert.ok(buyer&&outsider);
    await exerciseConsolidatedSubmission({e,owner,executor,consolidatedSubmitter,buyer,outsider,migrations});
  } else if(process.argv[2]==='exercise-consolidated-decisions'){
    const e=JSON.parse(readFileSync(evidenceFile,'utf8'));
    const executor=connection('xp_budget_executor',process.env.ERP_XP_BUDGET_EXECUTOR_URL);
    const amender=connection('xp_budget_po_amender',process.env.ERP_XP_BUDGET_AMENDER_URL);
    const canceller=connection('xp_budget_po_canceller',process.env.ERP_XP_BUDGET_CANCELLER_URL);
    clients.push(executor,amender,canceller);
    await dbIdentity(executor,'xp_budget_executor');await dbIdentity(amender,'xp_budget_po_amender');await dbIdentity(canceller,'xp_budget_po_canceller');
    const sessions=new SessionService(owner),buyer=await sessions.resolve(e.buyerSession),checker=await sessions.resolve(e.checkerSession),pm=await sessions.resolve(e.pmSession),outsider=await sessions.resolve(e.outsiderSession);
    assert.ok(buyer&&checker&&pm&&outsider);
    await exerciseConsolidatedDecisions({e,owner,executor,amender,canceller,buyer,checker,pm,outsider,migrations});
  } else if(process.argv[2]==='exercise-budget-revision'){
    const e=JSON.parse(readFileSync(evidenceFile,'utf8'));
    const executor=connection('xp_budget_executor',process.env.ERP_XP_BUDGET_EXECUTOR_URL);
    const revisionApprover=connection('xp_budget_revision_approver',process.env.ERP_XP_BUDGET_REVISION_URL);
    clients.push(executor,revisionApprover);await dbIdentity(executor,'xp_budget_executor');await dbIdentity(revisionApprover,'xp_budget_revision_approver');
    const sessions=new SessionService(owner),buyer=await sessions.resolve(e.buyerSession),checker=await sessions.resolve(e.checkerSession),outsider=await sessions.resolve(e.outsiderSession);assert.ok(buyer&&checker&&outsider);
    await exerciseReviewedRevision({e,owner,executor,revisionApprover,buyer,checker,outsider,migrations});
  } else if(process.argv[2]==='exercise-certification-decisions'){
    const e=JSON.parse(readFileSync(evidenceFile,'utf8'));
    const certificationSubmitter=connection('xp_budget_certification_submitter',process.env.ERP_XP_BUDGET_CERTIFICATION_URL),
      certificationApprover=connection('xp_budget_certification_approver',process.env.ERP_XP_BUDGET_CERTIFICATION_APPROVAL_URL),
      certificationRejector=connection('xp_budget_certification_rejector',process.env.ERP_XP_BUDGET_CERTIFICATION_REJECTION_URL);
    clients.push(certificationSubmitter,certificationApprover,certificationRejector);
    await dbIdentity(certificationSubmitter,'xp_budget_certification_submitter');await dbIdentity(certificationApprover,'xp_budget_certification_approver');await dbIdentity(certificationRejector,'xp_budget_certification_rejector');
    const sessions=new SessionService(owner),buyer=await sessions.resolve(e.buyerSession),checker=await sessions.resolve(e.checkerSession),outsider=await sessions.resolve(e.outsiderSession);assert.ok(buyer&&checker&&outsider);
    await exerciseCertificationDecisions({e,owner,certificationSubmitter,certificationApprover,certificationRejector,buyer,checker,outsider,migrations});
    await exerciseSubcontractReleases({e,owner,buyer,checker,outsider,migrations});
  } else if(process.argv[2]==='exercise-certification'){
    const e=JSON.parse(readFileSync(evidenceFile,'utf8'));
    const executor=connection('xp_budget_executor',process.env.ERP_XP_BUDGET_EXECUTOR_URL);
    const certificationSubmitter=connection('xp_budget_certification_submitter',process.env.ERP_XP_BUDGET_CERTIFICATION_URL);
    clients.push(executor,certificationSubmitter);
    await dbIdentity(executor,'xp_budget_executor');await dbIdentity(certificationSubmitter,'xp_budget_certification_submitter');
    const sessions=new SessionService(owner),buyer=await sessions.resolve(e.buyerSession),outsider=await sessions.resolve(e.outsiderSession);assert.ok(buyer&&outsider);
    await exerciseMappedCertification({e,owner,executor,certificationSubmitter,buyer,outsider,migrations});
  } else if(process.argv[2]==='exercise-direct-po-rejection'){
    const e=JSON.parse(readFileSync(evidenceFile,'utf8'));
    const executor=connection('xp_budget_executor',process.env.ERP_XP_BUDGET_EXECUTOR_URL);
    const amender=connection('xp_budget_po_amender',process.env.ERP_XP_BUDGET_AMENDER_URL);
    const poRejector=connection('xp_budget_po_rejector',process.env.ERP_XP_BUDGET_PO_REJECTOR_URL);
    clients.push(executor,amender,poRejector);
    await dbIdentity(executor,'xp_budget_executor');await dbIdentity(amender,'xp_budget_po_amender');await dbIdentity(poRejector,'xp_budget_po_rejector');
    const sessions=new SessionService(owner),buyer=await sessions.resolve(e.buyerSession),checker=await sessions.resolve(e.checkerSession),outsider=await sessions.resolve(e.outsiderSession);
    assert.ok(buyer&&checker&&outsider);
    await exerciseDirectPoRejection({e,owner,executor,amender,poRejector,buyer,checker,outsider,migrations});
  } else if(process.argv[2]==='exercise-excess'){
    const e=JSON.parse(readFileSync(evidenceFile,'utf8'));
    const executor=connection('xp_budget_executor',process.env.ERP_XP_BUDGET_EXECUTOR_URL);
    clients.push(executor);await dbIdentity(executor,'xp_budget_executor');
    const buyer=await new SessionService(owner).resolve(e.buyerSession);assert.ok(buyer);
    const version=async()=> (await owner.$queryRaw`SELECT version FROM xp_project_budget_versions WHERE company_id=${e.company}::uuid AND project_id=${e.project}::uuid`)[0].version;
    const receipts=async()=> (await owner.$queryRaw`SELECT count(*)::int AS n FROM xp_budget_writer_scopes`)[0].n;
    const v=await version(),n=await receipts();
    const prior=await owner.purchaseOrder.findUniqueOrThrow({where:{id:e.originalPo},include:{approvalInstance:true,lines:true}});
    const draft=await owner.purchaseOrder.findUniqueOrThrow({where:{id:e.po},include:{lines:true}});
    assert.equal(prior.approvalInstance.approvalState,'APPROVED');assert.equal(prior.lines[0].amount.toFixed(),'120');
    assert.equal(draft.lines[0].amount.toFixed(),'480');assert.equal(draft.approvalInstanceId,null);
    await assert.rejects(services(executor).po.submitHeldXpBudget(ctx(buyer),e.po,e.poWorkflow,identity),
      err=>err.getResponse?.()?.code==='XP_BUDGET_D02_LIMIT_EXCEEDED'&&err.getResponse?.()?.detail.includes('category'));
    assert.deepEqual(await owner.purchaseOrder.findUniqueOrThrow({where:{id:e.po},include:{lines:true}}),draft);
    assert.deepEqual(await owner.purchaseOrder.findUniqueOrThrow({where:{id:e.originalPo},include:{approvalInstance:true,lines:true}}),prior);
    assert.equal(await owner.approvalInstance.count({where:{entityId:e.po,companyId:e.company}}),0);
    assert.equal(await owner.auditLog.count({where:{entityId:e.po,action:'SUBMIT'}}),0);
    assert.equal(await version(),v);assert.equal(await receipts(),n);
    console.log(JSON.stringify({status:'XP_BUDGET_AMENDMENT_EXCESS_NATIVE_PASS',migrations:migrations[0].n,oldCommitment:'120',attemptedReplacement:'480',categoryDenial:true,priorRetained:true,atomicRollback:true,runtimeAdmission:false,productionAuthorized:false}));
  } else {
    assert.equal(process.argv[2],'exercise');
    const e=JSON.parse(readFileSync(evidenceFile,'utf8'));
    const executor=connection('xp_budget_executor',process.env.ERP_XP_BUDGET_EXECUTOR_URL);
    const ordinary=connection('xp_budget_ordinary',process.env.ERP_XP_BUDGET_ORDINARY_URL);
    const rejector=connection('xp_budget_rejector',process.env.ERP_XP_BUDGET_REJECTOR_URL);
    const amender=connection('xp_budget_po_amender',process.env.ERP_XP_BUDGET_AMENDER_URL);
    const canceller=connection('xp_budget_po_canceller',process.env.ERP_XP_BUDGET_CANCELLER_URL);
    const poRejector=connection('xp_budget_po_rejector',process.env.ERP_XP_BUDGET_PO_REJECTOR_URL);
    clients.push(executor,ordinary,rejector,amender,canceller,poRejector);await dbIdentity(poRejector,'xp_budget_po_rejector');await dbIdentity(canceller,'xp_budget_po_canceller');await dbIdentity(amender,'xp_budget_po_amender');await dbIdentity(executor,'xp_budget_executor');await dbIdentity(ordinary,'xp_budget_ordinary');await dbIdentity(rejector,'xp_budget_rejector');
    const buyer=await new SessionService(owner).resolve(e.buyerSession);
    const outsider=await new SessionService(owner).resolve(e.outsiderSession);assert.ok(buyer&&outsider);
    const checker=await new SessionService(owner).resolve(e.checkerSession);assert.ok(checker);
    const rejection=services(rejector).supplierFinance;
    const {finance,po,supplierFinance}=services(executor);
    const version=async()=> (await owner.$queryRaw`SELECT version FROM xp_project_budget_versions WHERE company_id=${e.company}::uuid AND project_id=${e.project}::uuid`)[0].version;
    const receipts=async()=> (await owner.$queryRaw`SELECT count(*)::int AS n FROM xp_budget_writer_scopes`)[0].n;
    const v=await version(),n=await receipts();
    const missingVersion=async()=> (await owner.$queryRaw`SELECT version FROM xp_project_budget_versions WHERE company_id=${e.company}::uuid AND project_id=${e.unassigned}::uuid`)[0].version;
    const mv=await missingVersion();
    // Ordinary client cannot impersonate executor, call primitives, or mutate
    // the guarded tables. Use concrete rows, not no-op queries.
    const tx=(db,fn)=>db.$transaction(fn,{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
    const denied=(promise)=>assert.rejects(promise,err=>/42501|permission denied/i.test(String(err?.message)));
    await denied(tx(ordinary,t=>t.$queryRaw`SELECT * FROM xp_project_budget_version_advance(${e.company}::uuid,${e.project}::uuid,${v})`));
    await denied(tx(ordinary,t=>t.$queryRaw`SELECT * FROM xp_budget_writer_scope_open(${e.company}::uuid,ARRAY[${e.project}::uuid])`));
    await denied(tx(ordinary,t=>t.$executeRawUnsafe('SET ROLE xp_budget_executor')));
    await denied(tx(ordinary,t=>t.$executeRaw`UPDATE client_invoices SET state='SUBMITTED' WHERE id=${e.invoice}::uuid`));
    await denied(tx(ordinary,t=>t.$executeRaw`UPDATE supplier_invoices SET state='SUBMITTED' WHERE id=${e.supplier}::uuid`));
    await denied(tx(ordinary,t=>t.$executeRaw`UPDATE purchase_orders SET submitted_at=now() WHERE id=${e.po}::uuid`));
    // The executor can update only designated columns; even these fail if
    // it bypasses the transaction fence.
    await denied(tx(executor,t=>t.$executeRaw`UPDATE supplier_invoices SET total_amount=999 WHERE id=${e.supplier}::uuid`));
    await denied(tx(executor,t=>t.$executeRaw`UPDATE client_invoices SET total_amount=999 WHERE id=${e.invoice}::uuid`));
    // DEC-033 lock-only grants must permit genuine provenance row locks, but
    // never let the dedicated executor edit the source value or even timestamp.
    const refs=await owner.purchaseOrderLine.findFirstOrThrow({where:{purchaseOrderId:e.po},select:{quotationAwardId:true,supplierQuotationId:true}});
    for(const [table,column,id] of [['companies','updated_at',e.company],['projects','updated_at',e.project],
      ['supplier_quotations','updated_at',refs.supplierQuotationId],['quotation_awards','selected_at',refs.quotationAwardId]]){
      // Identifiers come exclusively from the closed literal list above. Values bound.
      assert.equal((await tx(executor,t=>t.$queryRawUnsafe('SELECT id FROM public.'+table+' WHERE id=$1::uuid FOR SHARE',id))).length,1);
      await assert.rejects(tx(executor,t=>t.$executeRawUnsafe('UPDATE public.'+table+' SET '+column+'='+column+' WHERE id=$1::uuid',id)),/XP_BUDGET_LOCK_ONLY_SOURCE_HOLD/);
    }
    await assert.rejects(tx(executor,t=>t.$executeRaw`UPDATE client_invoices SET state=state WHERE id=${e.invoice}::uuid`),/XP_BUDGET_WRITER_SCOPE_HOLD/);
    const key=randomUUID();
    await assert.rejects(finance.submitHeldXpBudget(ctx(outsider),e.invoice,e.invoiceWorkflow,key,identity),err=>err.getResponse?.()?.code==='PROJECT_ACCESS_DENIED');
    await assert.rejects(finance.submitHeldXpBudget(ctx(buyer),e.missingBudget,e.invoiceWorkflow,randomUUID(),identity),/XP_BUDGET_SOURCE_HOLD/);
    assert.equal(await missingVersion(),mv);
    assert.equal((await owner.clientInvoice.findUniqueOrThrow({where:{id:e.missingBudget}})).state,'DRAFT');
    // Even a trusted executor that intentionally opens a receipt must not use
    // its column privileges for final approval or unrelated shared approvals.
    await assert.rejects(tx(executor,async t=>{
      await t.$queryRaw`SELECT * FROM xp_project_budget_version_advance(${e.company}::uuid,${e.project}::uuid,${v})`;
      await t.$queryRaw`SELECT * FROM xp_budget_writer_scope_open(${e.company}::uuid,ARRAY[${e.project}::uuid])`;
      await t.$executeRaw`UPDATE client_invoices SET state='APPROVED' WHERE id=${e.invoice}::uuid`;
    }));
    assert.equal(await version(),v);assert.equal(await receipts(),n);
    await assert.rejects(finance.submitHeldXpBudget(ctx(buyer),e.invoice,'ABSENT_WORKFLOW',key,identity),err=>err.getResponse?.()?.code==='APPROVAL_WORKFLOW_NOT_AVAILABLE');
    assert.equal(await version(),v);assert.equal(await receipts(),n);
    assert.equal(await owner.financeActionReplay.count({where:{actionKey:key}}),0);
    assert.equal((await owner.clientInvoice.findUniqueOrThrow({where:{id:e.invoice}})).state,'DRAFT');
    const inv=await finance.submitHeldXpBudget(ctx(buyer),e.invoice,e.invoiceWorkflow,key,identity);
    assert.equal(inv.result.state,'SUBMITTED');assert.equal(inv.result.approvalInstance.approvalState,'SUBMITTED');
    assert.equal(inv.budgetEvidence.projects[0].approvedBudgetLineTotal,'1000.00000000');
    assert.equal(inv.budgetEvidence.projects[0].approvedPoLineTotal,'240.00000000');
    assert.equal(inv.completeBudgetAvailability,false);assert.equal(inv.runtimeAdmission,false);
    const cost=inv.budgetEvidence.costExposure[0];
    assert.equal(cost.revisedBudget,'1000');assert.equal(cost.recognizedActual,'50');
    assert.equal(cost.remainingCommitment,'210');assert.equal(cost.actualPlusRemaining,'260');
    assert.equal(cost.unconsumedBaseline,'740');assert.equal(cost.spendAdmission,false);
    const supplierKey=randomUUID();
    await assert.rejects(supplierFinance.submitHeldXpBudget(ctx(outsider),e.supplier,e.supplierWorkflow,supplierKey,identity),
      err=>err.getResponse?.()?.code==='PROJECT_ACCESS_DENIED');
    await assert.rejects(supplierFinance.submitHeldXpBudget(ctx(buyer),e.supplier,'ABSENT_WORKFLOW',supplierKey,identity),
      err=>err.getResponse?.()?.code==='APPROVAL_WORKFLOW_NOT_AVAILABLE');
    assert.equal((await owner.supplierInvoice.findUniqueOrThrow({where:{id:e.supplier}})).state,'DRAFT');
    assert.equal(await owner.financeActionReplay.count({where:{actionKey:supplierKey}}),0);
    assert.equal(await version(),v+1n);assert.equal(await receipts(),n+1);
    const sup=await supplierFinance.submitHeldXpBudget(ctx(buyer),e.supplier,e.supplierWorkflow,supplierKey,identity);
    assert.equal(sup.result.state,'SUBMITTED');assert.equal(sup.result.approvalInstance.approvalState,'SUBMITTED');
    assert.deepEqual(sup.budgetEvidence.costExposure,inv.budgetEvidence.costExposure);
    assert.equal(sup.reservationEvidence[0].pendingReservation,'15');
    assert.equal(sup.reservationEvidence[0].exposure,'275');
    const historical=await owner.supplierInvoice.findUniqueOrThrow({where:{id:e.rejectedHistory},include:{approvalInstance:true}});
    assert.equal(historical.state,'REJECTED');assert.equal(historical.approvalInstance.approvalState,'REJECTED');
    assert.equal(await owner.approvalAction.count({where:{approvalInstanceId:historical.approvalInstanceId,action:'REJECT',actionByUserId:historical.rejectedByUserId}}),1);
    assert.equal(historical.totalAmount.toFixed(),'400');
    const beforeRejectedVersion=await version(),beforeRejectedReceipts=await receipts();
    for(const [invoiceId,code,detail] of [[e.categoryOver,'XP_BUDGET_D02_LIMIT_EXCEEDED','category'],[e.projectOver,'XP_BUDGET_D02_LIMIT_EXCEEDED','Project'],[e.unmapped,'XP_BUDGET_D02_SOURCE_HOLD','mapping']]){
      const rejectedKey=randomUUID();
      await assert.rejects(supplierFinance.submitHeldXpBudget(ctx(buyer),invoiceId,e.supplierWorkflow,rejectedKey,identity),err=>err.getResponse?.()?.code===code&&err.getResponse?.()?.detail.includes(detail));
      const rejected=await owner.supplierInvoice.findUniqueOrThrow({where:{id:invoiceId}});
      assert.equal(rejected.state,'DRAFT');assert.equal(rejected.approvalInstanceId,null);
      assert.equal(await owner.financeActionReplay.count({where:{actionKey:rejectedKey}}),0);
      assert.equal(await owner.auditLog.count({where:{entityId:invoiceId,action:'SUBMIT'}}),0);
    }
    assert.equal(await version(),beforeRejectedVersion);assert.equal(await receipts(),beforeRejectedReceipts);
    const order=await po.submitHeldXpBudget(ctx(buyer),e.po,e.poWorkflow,identity);
    assert.equal(order.result.lifecycleState,'SUBMITTED');
    assert.equal(order.budgetEvidence.projects[0].approvedPoLineTotal,'240.00000000');
    assert.equal(order.completeBudgetAvailability,false);
    assert.equal(order.reservationEvidence[0].pendingReservation,'15');
    assert.equal(order.reservationEvidence[0].exposure,'275');
    assert.equal(await version(),v+3n);assert.equal(await receipts(),n+3);
    const approvals=await owner.approvalInstance.findMany({where:{entityId:{in:[e.invoice,e.po,e.supplier]},companyId:e.company}});
    assert.equal(approvals.length,3);assert.ok(approvals.every(a=>a.approvalState==='SUBMITTED'));
    assert.equal(await owner.approvalAction.count({where:{approvalInstanceId:{in:approvals.map(a=>a.id)}}}),0);
    assert.equal(await owner.auditLog.count({where:{entityId:{in:[e.invoice,e.po,e.supplier]},action:'SUBMIT'}}),3);
    const prior=await owner.purchaseOrder.findUniqueOrThrow({where:{id:e.originalPo},include:{approvalInstance:true}});
    assert.equal(prior.approvalInstance.approvalState,'APPROVED');
    assert.equal(await owner.glJournal.count(),0);assert.equal(await owner.payment.count(),0);
    assert.equal(await missingVersion(),mv);
    // The decision-specific login is not an ordinary or submission executor.
    await denied(tx(ordinary,t=>t.$executeRawUnsafe('SET ROLE xp_budget_rejector')));
    await denied(tx(executor,t=>t.$executeRawUnsafe('SET ROLE xp_budget_rejector')));
    await denied(tx(rejector,t=>t.$executeRaw`UPDATE supplier_invoices SET total_amount=999 WHERE id=${e.supplier}::uuid`));
    // SS16's original-approval guards need only four lookup/order columns.
    // Prove exact read capability and refusal of payload reads and DML.
    assert.deepEqual(await tx(rejector,t=>t.$queryRaw`SELECT id,approval_instance_id,source_approval_instance_id,source_posted_at
      FROM movement_correction_requests WHERE false`),[]);
    await denied(tx(rejector,t=>t.$queryRaw`SELECT reason FROM movement_correction_requests WHERE false`));
    await denied(tx(rejector,t=>t.$executeRaw`UPDATE movement_correction_requests SET source_posted_at=NULL WHERE false`));
    await denied(tx(rejector,t=>t.$executeRaw`DELETE FROM movement_correction_requests WHERE false`));
    await denied(tx(executor,t=>t.$queryRaw`SELECT id FROM movement_correction_requests WHERE false`));
    await denied(tx(ordinary,t=>t.$queryRaw`SELECT id FROM movement_correction_requests WHERE false`));
    // The deferred MPI receipt trigger reads the complete linked authorization
    // row, even for non-MPI actions, before returning when no row matches.
    // The pinned SELECT list permits this lookup only; no mutation or new
    // authorization, and no equivalent access for other fixture logins.
    assert.deepEqual(await tx(rejector,t=>t.$queryRaw`SELECT * FROM material_plan_issue_authorizations WHERE false`),[]);
    await denied(tx(rejector,t=>t.$executeRaw`UPDATE material_plan_issue_authorizations SET mode=mode WHERE false`));
    await denied(tx(rejector,t=>t.$executeRaw`DELETE FROM material_plan_issue_authorizations WHERE false`));
    await denied(tx(executor,t=>t.$queryRaw`SELECT id FROM material_plan_issue_authorizations WHERE false`));
    await denied(tx(ordinary,t=>t.$queryRaw`SELECT id FROM material_plan_issue_authorizations WHERE false`));
    // The historical invoice header trigger runs before the budget guards.
    // Prove its denial separately, then supply valid header metadata to
    // isolate the scope fence and the reciprocal rejection-shape guard.
    await assert.rejects(tx(rejector,t=>t.$executeRaw`UPDATE supplier_invoices SET state='REJECTED' WHERE id=${e.supplier}::uuid`),/SUPPLIER_INVOICE_REJECTION_METADATA_INVALID/);
    const rawRejection=t=>t.$executeRaw`UPDATE supplier_invoices
      SET state='REJECTED',rejected_by_user_id=${checker.userId}::uuid,
        rejected_at=CURRENT_TIMESTAMP,decided_at=CURRENT_TIMESTAMP,rejection_reason='Unpaired raw rejection'
      WHERE id=${e.supplier}::uuid`;
    await assert.rejects(tx(rejector,rawRejection),/XP_BUDGET_WRITER_SCOPE_HOLD/);
    await assert.rejects(tx(rejector,async t=>{
      await t.$queryRaw`SELECT * FROM xp_project_budget_version_advance(${e.company}::uuid,${e.project}::uuid,${v+3n})`;
      await t.$queryRaw`SELECT * FROM xp_budget_writer_scope_open(${e.company}::uuid,ARRAY[${e.project}::uuid])`;
      await rawRejection(t);
    }),/XP_BUDGET_REJECTION_SHAPE_HOLD/);
    assert.equal(await version(),v+3n);assert.equal(await receipts(),n+3);
    assert.equal((await owner.supplierInvoice.findUniqueOrThrow({where:{id:e.supplier}})).state,'SUBMITTED');
    assert.equal(await owner.approvalAction.count({where:{approvalInstanceId:sup.result.approvalInstanceId}}),0);
    assert.equal(await owner.auditLog.count({where:{entityId:e.supplier,action:'REJECT'}}),0);
    const rejectKey=randomUUID(),pin=sup.result.reviewPin,reason='Independent held rejection';
    assert.match(pin,/^[a-f0-9]{64}$/);
    const failureCodes=[[supplierFinance,checker,pin,'XP_BUDGET_PROTECTED_SUBMISSION_HOLD'],
      [rejection,outsider,pin,'PROJECT_ACCESS_DENIED'],[rejection,checker,'0'.repeat(64),'SUPPLIER_INVOICE_REVIEW_STALE'],
      [rejection,buyer,pin,'MAKER_CHECKER_VIOLATION']];
    for(const [service,actor,reviewPin,code] of failureCodes){
      await assert.rejects(service.rejectHeldXpBudget(ctx(actor),e.supplier,rejectKey,identity,reviewPin,reason),err=>err.getResponse?.()?.code===code);
      assert.equal(await version(),v+3n);assert.equal(await receipts(),n+3);
      assert.equal(await owner.financeActionReplay.count({where:{actionKey:rejectKey}}),0);
      assert.equal(await owner.approvalAction.count({where:{approvalInstanceId:sup.result.approvalInstanceId}}),0);
      assert.equal(await owner.auditLog.count({where:{entityId:e.supplier,action:'REJECT'}}),0);
      assert.equal((await owner.supplierInvoice.findUniqueOrThrow({where:{id:e.supplier}})).state,'SUBMITTED');
    }
    await assert.rejects(rejection.submitHeldXpBudget(ctx(buyer),e.categoryOver,e.supplierWorkflow,randomUUID(),identity),err=>err.getResponse?.()?.code==='XP_BUDGET_PROTECTED_SUBMISSION_HOLD');
    const released=await rejection.rejectHeldXpBudget(ctx(checker),e.supplier,rejectKey,identity,pin,reason);
    assert.equal(released.result.state,'REJECTED');assert.equal(released.result.approvalInstance.approvalState,'REJECTED');
    assert.equal(released.beforeReservationEvidence[0].pendingReservation,'15');
    assert.equal(released.reservationEvidence[0].pendingReservation,'0');
    assert.equal(released.reservationEvidence[0].recognizedActual,'50');
    assert.equal(released.reservationEvidence[0].remainingCommitment,'210');
    assert.equal(released.reservationEvidence[0].exposure,'260');
    assert.equal(released.runtimeAdmission,false);
    const retained=await owner.supplierInvoice.findUniqueOrThrow({where:{id:e.supplier},include:{approvalInstance:true}});
    assert.equal(retained.totalAmount.toFixed(),'15');assert.equal(retained.rejectedByUserId,checker.userId);
    assert.equal(retained.rejectionReason,reason);assert.equal(retained.approvalInstance.approvalState,'REJECTED');
    assert.equal(await owner.approvalAction.count({where:{approvalInstanceId:retained.approvalInstanceId,action:'REJECT',actionByUserId:checker.userId}}),1);
    assert.equal(await owner.auditLog.count({where:{entityId:e.supplier,action:'REJECT',actorUserId:checker.userId}}),1);
    assert.equal(await owner.financeActionReplay.count({where:{actionKey:rejectKey}}),1);
    assert.equal(await version(),v+4n);assert.equal(await receipts(),n+4);
    await assert.rejects(rejection.rejectHeldXpBudget(ctx(checker),e.supplier,rejectKey,identity,pin,reason),err=>err.getResponse?.()?.code==='SUPPLIER_INVOICE_NOT_SUBMITTED');
    assert.equal(await version(),v+4n);assert.equal(await receipts(),n+4);
    assert.equal(await owner.financeActionReplay.count({where:{actionKey:rejectKey}}),1);
    assert.equal(await owner.auditLog.count({where:{entityId:e.supplier,action:'REJECT'}}),1);
    assert.equal((await owner.supplierInvoice.findUniqueOrThrow({where:{id:e.linkedPending}})).state,'SUBMITTED');
    // A genuine reviewed revision replaces the earlier approved commitment of
    // 120 THB with 96 THB, without touching actuals or duplicating commitment.
    // Independently verify which category moved, rather than relying only on
    // the aggregate project total returned by the mutation.
    const assertCategoryChange=(result,oldCommitment,newCommitment,oldExposure,newExposure)=>{
      const before=result.beforeReservationEvidence[0],after=result.reservationEvidence[0];
      const selected=before.categories.filter(c=>c.remainingCommitment===oldCommitment&&c.recognizedActual==='50');
      assert.equal(selected.length,1);
      const old=selected[0],next=after.categories.find(c=>c.category===old.category);
      assert.ok(next);
      assert.equal(old.exposure,oldExposure);assert.equal(next.exposure,newExposure);
      assert.equal(next.remainingCommitment,newCommitment);assert.equal(next.recognizedActual,old.recognizedActual);
      assert.equal(next.approvedBudget,old.approvedBudget);assert.equal(next.pendingReservation,old.pendingReservation);
      assert.deepEqual(after.categories.filter(c=>c.category!==old.category),before.categories.filter(c=>c.category!==old.category));
    };
    const amendment=services(amender).po;
    await denied(tx(executor,t=>t.$executeRawUnsafe('SET ROLE xp_budget_po_amender')));
    await denied(tx(rejector,t=>t.$executeRawUnsafe('SET ROLE xp_budget_po_amender')));
    await denied(tx(amender,t=>t.$executeRaw`UPDATE purchase_order_lines SET quantity=999 WHERE purchase_order_id=${e.po}::uuid`));
    assert.equal((await tx(amender,t=>t.$queryRaw`SELECT id FROM purchase_orders WHERE id=${e.po}::uuid FOR UPDATE NOWAIT`)).length,1);
    await assert.rejects(tx(amender,t=>t.$executeRaw`UPDATE purchase_orders SET updated_at=updated_at WHERE id=${e.po}::uuid`),/XP_BUDGET_AMENDMENT_HEADER_LOCK_ONLY/);
    const current=await owner.purchaseOrder.findUniqueOrThrow({where:{id:e.po},include:{approvalInstance:true}});
    const actionCount=await owner.approvalAction.count({where:{approvalInstanceId:current.approvalInstanceId}});
    const auditCount=await owner.auditLog.count({where:{entityId:e.po,action:'APPROVAL_APPROVE'}});
    // Missing the decisive action fails even inside a genuine scope receipt.
    await assert.rejects(tx(amender,async t=>{
      await t.$queryRaw`SELECT * FROM xp_project_budget_version_advance(${e.company}::uuid,${e.project}::uuid,${v+4n})`;
      await t.$queryRaw`SELECT * FROM xp_budget_writer_scope_open(${e.company}::uuid,ARRAY[${e.project}::uuid])`;
      await t.$executeRaw`UPDATE approval_instances SET approval_state='APPROVED',completed_at=now() WHERE id=${current.approvalInstanceId}::uuid`;
    }),/XP_BUDGET_AMENDMENT_SHAPE_HOLD/);
    const step=await owner.approvalStep.findFirstOrThrow({where:{approvalWorkflowId:current.approvalInstance.approvalWorkflowId,stepNo:current.approvalInstance.currentStepNo}});
    // The permitted action alone also cannot commit; the deferred guard
    // requires the terminal decision and both same-transaction audit receipts.
    await assert.rejects(tx(amender,async t=>{
      await t.$queryRaw`SELECT * FROM xp_project_budget_version_advance(${e.company}::uuid,${e.project}::uuid,${v+4n})`;
      await t.$queryRaw`SELECT * FROM xp_budget_writer_scope_open(${e.company}::uuid,ARRAY[${e.project}::uuid])`;
      await t.$executeRaw`INSERT INTO approval_actions(id,approval_instance_id,approval_step_id,action,action_by_user_id,action_at,comment)
        VALUES(${randomUUID()}::uuid,${current.approvalInstanceId}::uuid,${step.id}::uuid,'APPROVE',${checker.userId}::uuid,now(),'Unpaired action')`;
    }),/XP_BUDGET_AMENDMENT_RECIPROCAL_HOLD/);
    await assert.rejects(amendment.approveHeldXpBudgetAmendment(ctx(buyer),e.po,identity,'Maker must not approve'),
      err=>err.getResponse?.()?.code==='XP_APPROVAL_ENTRY_DENIED');
    await assert.rejects(amendment.approveHeldXpBudgetAmendment(ctx(outsider),e.po,identity,'Outside Project'),
      err=>err.getResponse?.()?.code==='PROJECT_ACCESS_DENIED');
    assert.equal(await version(),v+4n);assert.equal(await receipts(),n+4);
    assert.equal(await owner.approvalAction.count({where:{approvalInstanceId:current.approvalInstanceId}}),actionCount);
    assert.equal(await owner.auditLog.count({where:{entityId:e.po,action:'APPROVAL_APPROVE'}}),auditCount);
    const race=await Promise.allSettled([1,2].map(()=>amendment.approveHeldXpBudgetAmendment(ctx(checker),e.po,identity,'Independent protected amendment')));
    const winners=race.filter(r=>r.status==='fulfilled'),losers=race.filter(r=>r.status==='rejected');
    assert.equal(winners.length,1);assert.equal(losers.length,1);
    const amended=winners[0].value;
    assert.equal(amended.result.lifecycleState,'APPROVED');
    assert.equal(amended.beforeReservationEvidence[0].remainingCommitment,'210');
    assert.equal(amended.beforeReservationEvidence[0].pendingReservation,'0');
    assert.equal(amended.reservationEvidence[0].pendingReservation,'0');
    assert.equal(amended.reservationEvidence[0].remainingCommitment,'186');
    assert.equal(amended.reservationEvidence[0].recognizedActual,'50');
    assert.equal(amended.reservationEvidence[0].exposure,'236');
    assertCategoryChange(amended,'210','186','260','236');
    assert.equal(current.previousRevisionId,e.originalPo);
    assert.equal(amended.runtimeAdmission,false);
    assert.equal((await owner.purchaseOrder.findUniqueOrThrow({where:{id:e.originalPo},include:{approvalInstance:true}})).approvalInstance.approvalState,'APPROVED');
    assert.equal(await owner.approvalAction.count({where:{approvalInstanceId:current.approvalInstanceId,action:'APPROVE'}}),actionCount+1);
    assert.equal(await owner.auditLog.count({where:{entityId:e.po,action:'APPROVAL_APPROVE'}}),auditCount+1);
    assert.equal(await version(),v+5n);assert.equal(await receipts(),n+5);
    await assert.rejects(amendment.approveHeldXpBudgetAmendment(ctx(checker),e.po,identity,'Duplicate protected amendment'),
      err=>err.getResponse?.()?.code==='XP_BUDGET_AMENDMENT_SOURCE_HOLD');
    assert.equal(await version(),v+5n);assert.equal(await receipts(),n+5);
    assert.equal(await owner.approvalAction.count({where:{approvalInstanceId:current.approvalInstanceId,action:'APPROVE'}}),actionCount+1);
    // The amended latest approved PO has no invoices/receipts. Carry the
    // genuine independent PUR10 decisions into the protected finalizer.
    const pm=await new SessionService(owner).resolve(e.pmSession);assert.ok(pm);
    const caseService=services(owner).cancellation;
    const proposal=await caseService.transition(ctx(buyer),e.po,'PROPOSE',0,null,'Supplier confirmed cancellation request');
    const forwarded=await caseService.transition(ctx(pm),e.po,'PM_FORWARD',proposal.version,proposal.expectedPreviousEventId,'Independent site check; nothing delivered');
    const approved=await caseService.transition(ctx(checker),e.po,'BEN_APPROVE',forwarded.version,forwarded.expectedPreviousEventId,'Independent management approval');
    const attestation={supplierAgreementEvidence:'Confirmed supplier withdrawal of all remaining items',supplierAgreed:true,noDepositOrPenalty:true,noDeliveryOrInvoice:true};
    const protectedCase=services(canceller).cancellation;
    await denied(tx(executor,t=>t.$executeRawUnsafe('SET ROLE xp_budget_po_canceller')));
    await denied(tx(amender,t=>t.$executeRawUnsafe('SET ROLE xp_budget_po_canceller')));
    await denied(tx(canceller,t=>t.$executeRaw`UPDATE purchase_order_lines SET quantity=999 WHERE purchase_order_id=${e.po}::uuid`));
    await denied(tx(canceller,t=>t.$executeRaw`UPDATE approval_instances SET approval_state='REJECTED' WHERE id=${current.approvalInstanceId}::uuid`));
    // Genuine scope and Ben review are insufficient without reciprocal
    // same-transaction source and finalization audits.
    await assert.rejects(tx(canceller,async t=>{
      await t.$queryRaw`SELECT * FROM xp_project_budget_version_advance(${e.company}::uuid,${e.project}::uuid,${v+5n})`;
      await t.$queryRaw`SELECT * FROM xp_budget_writer_scope_open(${e.company}::uuid,ARRAY[${e.project}::uuid])`;
      await t.$executeRaw`UPDATE purchase_orders SET cancelled_at=now(),cancelled_by_user_id=${checker.userId}::uuid,cancellation_reason='Unpaired raw cancellation' WHERE id=${e.po}::uuid`;
    }),/XP_BUDGET_CANCELLATION_RECIPROCAL_HOLD/);
    await assert.rejects(protectedCase.finalizeHeldXpBudget(ctx(buyer),e.po,approved.version,approved.expectedPreviousEventId,attestation,identity));
    await assert.rejects(async()=>protectedCase.finalizeHeldXpBudget(ctx(checker),e.po,approved.version,approved.expectedPreviousEventId,{...attestation,noDeliveryOrInvoice:false},identity),err=>err.getResponse?.()?.code==='PUR10_EXPLICIT_BEN_SUPPLIER_AND_NO_EXCEPTION_ATTESTATION_REQUIRED');
    await assert.rejects(protectedCase.finalizeHeldXpBudget(ctx(checker),e.po,approved.version,randomUUID(),attestation,identity));
    assert.equal(await version(),v+5n);assert.equal(await receipts(),n+5);
    assert.equal((await owner.purchaseOrder.findUniqueOrThrow({where:{id:e.po}})).cancelledAt,null);
    assert.equal(await owner.auditLog.count({where:{entityId:e.po,entityType:'PURCHASE_ORDER_CANCELLATION'}}),3);
    const cancelRace=await Promise.allSettled([1,2].map(()=>protectedCase.finalizeHeldXpBudget(ctx(checker),e.po,approved.version,approved.expectedPreviousEventId,attestation,identity)));
    const cancelWinners=cancelRace.filter(r=>r.status==='fulfilled');assert.equal(cancelWinners.length,1,JSON.stringify(cancelRace.filter(r=>r.status==='rejected').map(r=>String(r.reason))));
    assert.equal(cancelRace.filter(r=>r.status==='rejected').length,1);
    const cancelled=cancelWinners[0].value;
    assert.equal(cancelled.result.status,'FINALIZED');assert.equal(cancelled.result.poCancelled,true);assert.equal(cancelled.result.financePosted,false);
    assert.equal(cancelled.beforeReservationEvidence[0].remainingCommitment,'186');assert.equal(cancelled.reservationEvidence[0].remainingCommitment,'90');
    assert.equal(cancelled.reservationEvidence[0].recognizedActual,'50');assert.equal(cancelled.reservationEvidence[0].pendingReservation,'0');assert.equal(cancelled.reservationEvidence[0].exposure,'140');
    assertCategoryChange(cancelled,'186','90','236','140');
    assert.equal(cancelled.runtimeAdmission,false);
    assert.equal((await owner.purchaseOrder.findUniqueOrThrow({where:{id:e.po},include:{approvalInstance:true}})).approvalInstance.approvalState,'APPROVED');
    assert.equal((await owner.purchaseOrder.findUniqueOrThrow({where:{id:e.originalPo}})).cancelledAt,null);
    assert.equal(await owner.auditLog.count({where:{entityId:e.po,entityType:'PURCHASE_ORDER_CANCELLATION',action:'FINALIZE'}}),1);
    assert.equal(await owner.auditLog.count({where:{entityId:e.po,entityType:'PURCHASE_ORDER',action:'CANCEL'}}),1);
    assert.equal(await version(),v+6n);assert.equal(await receipts(),n+6);
    await assert.rejects(protectedCase.finalizeHeldXpBudget(ctx(checker),e.po,approved.version,approved.expectedPreviousEventId,attestation,identity));
    assert.equal(await version(),v+6n);assert.equal(await receipts(),n+6);
    assert.equal(await owner.glJournal.count(),0);assert.equal(await owner.payment.count(),0);
    const mapped=e.mappedSubcontract;
    assert.ok(mapped);
    const mappedVersion=async()=> (await owner.$queryRaw`SELECT version FROM xp_project_budget_versions WHERE company_id=${e.company}::uuid AND project_id=${mapped.project}::uuid`)[0].version;
    const mvBefore=await mappedVersion(), receiptsBefore=await receipts();
    const exact=await supplierFinance.submitHeldXpBudget(ctx(buyer),mapped.exact,e.supplierWorkflow,randomUUID(),identity);
    const mappedExposure=exact.reservationEvidence.find(r=>r.projectId===mapped.project);
    assert.equal(mappedExposure.approvedBudget,'150');assert.equal(mappedExposure.remainingCommitment,'100');
    assert.equal(mappedExposure.pendingReservation,'50');assert.equal(mappedExposure.exposure,'150');
    assert.equal(await mappedVersion(),mvBefore+1n);assert.equal(await receipts(),receiptsBefore+1);
    const overKey=randomUUID();
    await assert.rejects(supplierFinance.submitHeldXpBudget(ctx(buyer),mapped.over,e.supplierWorkflow,overKey,identity),
      err=>err.getResponse?.()?.code==='XP_BUDGET_D02_LIMIT_EXCEEDED');
    assert.equal((await owner.supplierInvoice.findUniqueOrThrow({where:{id:mapped.over}})).state,'DRAFT');
    assert.equal(await owner.financeActionReplay.count({where:{actionKey:overKey}}),0);
    assert.equal(await mappedVersion(),mvBefore+1n);assert.equal(await receipts(),receiptsBefore+1);
    assert.equal((await owner.subcontractWorkOrder.findUniqueOrThrow({where:{id:mapped.wo}})).amount.toFixed(),'100');
    console.log(JSON.stringify({status:'XP_BUDGET_MAPPED_SUBCONTRACT_REVISED_LIMIT_NATIVE_PASS',originalBudget:'140',revisedBudget:'150',remaining:'100',pending:'50',excessRolledBack:true}));
    const certificationSubmitter=connection('xp_budget_certification_submitter',process.env.ERP_XP_BUDGET_CERTIFICATION_URL);
    clients.push(certificationSubmitter);await dbIdentity(certificationSubmitter,'xp_budget_certification_submitter');
    await exerciseMappedCertification({e,owner,executor,certificationSubmitter,buyer,outsider,migrations});
    const certificationApprover=connection('xp_budget_certification_approver',process.env.ERP_XP_BUDGET_CERTIFICATION_APPROVAL_URL),
      certificationRejector=connection('xp_budget_certification_rejector',process.env.ERP_XP_BUDGET_CERTIFICATION_REJECTION_URL);
    clients.push(certificationApprover,certificationRejector);
    await dbIdentity(certificationApprover,'xp_budget_certification_approver');await dbIdentity(certificationRejector,'xp_budget_certification_rejector');
    await exerciseCertificationDecisions({e,owner,certificationSubmitter,certificationApprover,certificationRejector,buyer,checker,outsider,migrations});
    await exerciseSubcontractReleases({e,owner,buyer,checker,outsider,migrations});
    await exerciseDirectPoRejection({e,owner,executor,amender,poRejector,buyer,checker,outsider,migrations});
    const revisionApprover=connection('xp_budget_revision_approver',process.env.ERP_XP_BUDGET_REVISION_URL);
    clients.push(revisionApprover);await dbIdentity(revisionApprover,'xp_budget_revision_approver');
    await exerciseReviewedRevision({e,owner,executor,revisionApprover,buyer,checker,outsider,migrations});
    const consolidatedSubmitter=connection('xp_budget_consolidated_submitter',process.env.ERP_XP_BUDGET_CONSOLIDATED_URL);
    clients.push(consolidatedSubmitter);await dbIdentity(consolidatedSubmitter,'xp_budget_consolidated_submitter');
    await exerciseConsolidatedSubmission({e,owner,executor,consolidatedSubmitter,buyer,outsider,migrations});
    await exerciseConsolidatedDecisions({e,owner,executor,amender,canceller,buyer,checker,pm,outsider,migrations});
    console.log(JSON.stringify({status:'XP_BUDGET_MIGRATED_SUBMISSION_PASS',migrations:migrations[0].n,finance:true,supplierInvoice:true,costExposure:true,d02BoundedReservation:true,categoryAndProjectDenial:true,linkedNoDoubleCount:true,supplierRejectionRelease:true,rejectionRollback:true,atomicAmendmentReplacement:true,amendmentConcurrency:true,protectedCancellationRelease:true,cancellationConcurrency:true,cancellationRollback:true,procurement:true,sharedApproval:true,protectedOrdinaryDenials:true,rollback:true,completeBudgetAvailability:false,runtimeAdmission:false,productionAuthorized:false}));
  }
} finally { await Promise.all(clients.map(db=>db.$disconnect())); }
