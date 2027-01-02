import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Prisma } from '@prisma/client';

import { NumberSequenceService } from '../administration/number-sequence.service';
import { AppModule } from '../app.module';
import { ApprovalService } from '../approval/approval.service';
import { AuditService } from '../audit/audit.service';
import { randomOpaqueToken, sha256Hex } from '../auth/crypto.util';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { SessionService } from '../auth/session.service';
import { AuthorizationService } from '../authorization/authorization.service';
import { ProjectScopeService } from '../authorization/project-scope.service';
import { REQUIRED_PERMISSIONS_KEY } from '../authorization/permissions.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { CashFlowService } from './cash-flow.service';
import { ClientInvoiceController } from './client-invoice.controller';
import { ClientInvoiceService } from './client-invoice.service';
import { FinanceController } from './finance.controller';
import { FinanceService } from './finance.service';
import { PaymentController } from './payment.controller';
import { PaymentService } from './payment.service';
import {
  readSyntheticSettlementDraft,
  verifyCurrentSyntheticSettlementDraft,
  readSyntheticSettlementLedgerBoundary,
  verifyCurrentSyntheticSettlementLedgerBoundary,
  reviewCurrentSyntheticSettlementJournalDraft,
  reviewCurrentSyntheticSettlementJournalBatch,
  reviewPersistedSyntheticSettlementJournalDraft,
  reviewPersistedSyntheticSettlementJournalBatch,
  saveCurrentSyntheticSettlementJournalBatch, recoverCurrentSyntheticSettlementJournalBatch,
} from '../accounting/settlement-draft-reader';
import type { SyntheticSettlementJournalDraft } from '../accounting/settlement-ledger-boundary';
import { SyntheticLedgerService } from '../accounting/synthetic-ledger.service';

import { readSyntheticTaxSource, readSyntheticTaxSourceSet, reviewSyntheticTaxSourceSet, readSyntheticCancelledPaymentEvidence } from '../accounting/acc05-synthetic-tax-source';
import { taxPaymentAllocationPin } from '../accounting/acc05-payment-allocation-pin';

// Called only by the existing owned-disposable Finance integration suite.
// Expected recorded amounts/dates are fixture constants, not copied from
// the observation. Explicit illustrative components are never statutory rates.
async function assertBoundTaxFixture(
  prisma:PrismaService,access:ProjectAccessService,actor:AuthenticatedUserContext,
  projectId:string,sourceKind:'SUPPLIER_INVOICE'|'CLIENT_INVOICE'|'PAYMENT',sourceId:string,
  component:'INPUT_VAT'|'OUTPUT_VAT'|'WHT_OUT'|'WHT_IN',expectedRecordedAmount:string,
  expectedRecordedDate:string,expectedDirection:'OUTBOUND'|'INBOUND'|null,
){
  const selection={fixture:'DISPOSABLE_TAX_SOURCE_ONLY' as const,companyId:actor.companyId,projectId,sourceKind,sourceId};
  const source=await readSyntheticTaxSource(prisma,access,actor,selection);
  assert.deepEqual(await readSyntheticTaxSource(prisma,access,actor,selection),source);
  assert.equal(source.recordedAmount,expectedRecordedAmount);
  assert.equal(source.recordedDate,expectedRecordedDate);
  assert.equal(source.direction,expectedDirection);
  assert.equal(source.sourceApprovalCorroborated,true);
  if(sourceKind==='PAYMENT'){
    assert.ok('paymentAllocationEvidence' in source&&source.paymentAllocationEvidence);
    assert.match(source.paymentAllocationEvidence.pin,/^[a-f0-9]{64}$/);
    assert.equal(source.paymentAllocationEvidence.recordedAllocatedAmount,expectedRecordedAmount);
    assert.equal(source.paymentAllocationEvidence.recordedUnallocatedAmount,'0.00');
    assert.ok(source.paymentAllocationEvidence.allocationCount>0);
    assert.equal(source.paymentAllocationEvidence.settlementVerified,false);
  }
  const {
    projectBoundSyntheticTaxEvidence:project,
    prepareSyntheticTaxEvidenceReview:prepareReview,
    verifySyntheticTaxEvidenceReview:verifyReview,
  }=require('../../../../deploy/uat/tax-source-binding.mjs') as {
    projectBoundSyntheticTaxEvidence:(scope:unknown,rules:unknown,observations:unknown,facts:unknown)=>{
      uniqueCount:number;selectedSourceCount:number;replayCount:number;
      totals:Record<string,{componentSatang:string}>;postingAuthorized:boolean;
      taxPointEstablished:boolean;taxBaseEstablished:boolean;filingAuthorized:boolean;
      settlementVerified:boolean;databaseCompletenessProven:boolean;
    };
    prepareSyntheticTaxEvidenceReview:(scope:unknown,rules:unknown,observations:unknown,facts:unknown)=>{reviewPin:string};
    verifySyntheticTaxEvidenceReview:(scope:unknown,rules:unknown,observations:unknown,facts:unknown,reviewPin:string)=>unknown;
  };
  const scope={fixture:'DISPOSABLE_TAX_EVIDENCE_ONLY',companyId:actor.companyId};
  const rule={id:'fixture-rule-'+component,companyId:actor.companyId,component,sourceKind,version:1,from:'2026-01-01',to:null,evidenceReference:'DISPOSABLE_RULE_FIXTURE_ONLY'};
  const vat=component==='INPUT_VAT'||component==='OUTPUT_VAT';
  const fact={companyId:actor.companyId,projectId,sourceKind,sourceId,sourceRevisionId:source.sourceRevisionId,sourceState:'APPROVED',currencyCode:'THB',component,documentEvidenceId:'synthetic-document-only',fixtureDate:'2026-06-01',ruleId:rule.id,base:'10.00',componentAmount:'1.23',gross:vat?'11.23':'10.00',net:vat?null:'8.77',correctionOf:null,expectedRecordedAmount,expectedRecordedDate,expectedDirection,...(source.paymentAllocationEvidence?{expectedPaymentAllocationPin:source.paymentAllocationEvidence.pin}:{})};
  const result=project(scope,[rule],[source],[fact,{...fact}]);
  assert.equal(result.uniqueCount,1);
  assert.equal(result.selectedSourceCount,1);
  assert.equal(result.replayCount,1);
  assert.equal(result.totals[component]?.componentSatang,'123');
  assert.equal(result.postingAuthorized,false);
  assert.equal(result.taxPointEstablished,false);
  assert.equal(result.taxBaseEstablished,false);
  assert.equal(result.filingAuthorized,false);
  assert.equal(result.settlementVerified,false);
  assert.equal(result.databaseCompletenessProven,false);
  for(const bad of [{...fact,sourceRevisionId:'0'.repeat(64)},{...fact,expectedRecordedAmount:'0.01'},{...fact,expectedRecordedDate:'2026-01-01'},{...fact,projectId:randomUUID()}]){
    assert.throws(()=>project(scope,[rule],[source],[bad]),/ACC05_SYNTHETIC_SOURCE_BINDING_HOLD/);
  }
  return { source, rule, fact, project, scope, prepareReview, verifyReview };
}

function auth(
  companyId: string,
  userId: string,
  roleCodes: string[] = [],
  permissions: string[] = ['projects.access_all'],
): AuthenticatedUserContext {
  return {
    sessionId: randomUUID(),
    userId,
    companyId,
    email: userId + '@example.com',
    displayName: 'Finance Test User',
    roleCodes,
    permissions,
    csrfTokenHash: '0'.repeat(64),
  };
}

test('V0.6-A routes retain explicit Supplier Invoice permissions', () => {
  const routes = [
    ['projects', ['finance.supplier_invoice.view']],
    ['workflowOptions', ['finance.supplier_invoice.submit']],
    ['options', ['finance.supplier_invoice.view']],
    ['invoiceOptions', ['finance.supplier_invoice.view']],
    ['list', ['finance.supplier_invoice.view']],
    ['get', ['finance.supplier_invoice.view']],
    ['exportAccountsPayable', ['finance.ap.view']],
    ['byPurchaseOrderLine', ['finance.supplier_invoice.view']],
    ['byGoodsReceiptItem', ['finance.supplier_invoice.view']],
    ['create', ['finance.supplier_invoice.create']],
    ['update', ['finance.supplier_invoice.edit']],
    ['addLine', ['finance.supplier_invoice.edit']],
    ['updateLine', ['finance.supplier_invoice.edit']],
    ['deleteLine', ['finance.supplier_invoice.edit']],
    ['submit', ['finance.supplier_invoice.submit']],
    ['approve', ['finance.supplier_invoice.approve']],
    ['reject', ['finance.supplier_invoice.reject']],
  ] as const;
  for (const [method, permissions] of routes) {
    assert.deepEqual(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        FinanceController.prototype[method],
      ),
      permissions,
    );
  }
});

test('V0.6-A Supplier Invoice preserves Project scope, approval history, totals and idempotency', async () => {
  const prisma = new PrismaService();
  await prisma.$connect();

  try {
    const suffix = randomUUID().slice(0, 8);
    const company = await prisma.company.create({
      data: {
        companyCode: 'FIN-' + suffix,
        companyName: 'Finance Test ' + suffix,
        baseCurrencyCode: 'THB',
      },
    });
    const customer = await prisma.customer.create({
      data: {
        companyId: company.id,
        customerCode: 'FIN-C-' + suffix,
        customerName: 'Finance Customer',
      },
    });
    const makerEmployee = await prisma.employee.create({
      data: {
        companyId: company.id,
        employeeCode: 'FIN-M-' + suffix,
        employeeName: 'Finance Maker',
      },
    });
    const checkerEmployee = await prisma.employee.create({
      data: {
        companyId: company.id,
        employeeCode: 'FIN-CHECK-' + suffix,
        employeeName: 'Finance Checker',
      },
    });
    const outsiderEmployee = await prisma.employee.create({
      data: {
        companyId: company.id,
        employeeCode: 'FIN-OUT-' + suffix,
        employeeName: 'Finance Outsider',
      },
    });
    const maker = await prisma.user.create({
      data: {
        companyId: company.id,
        employeeId: makerEmployee.id,
        email: 'fin-maker-' + suffix + '@example.com',
        displayName: 'Finance Maker',
        passwordHash: 'x',
      },
    });
    const checker = await prisma.user.create({
      data: {
        companyId: company.id,
        employeeId: checkerEmployee.id,
        email: 'fin-checker-' + suffix + '@example.com',
        displayName: 'Finance Checker',
        passwordHash: 'x',
      },
    });
    const outsider = await prisma.user.create({
      data: {
        companyId: company.id,
        employeeId: outsiderEmployee.id,
        email: 'fin-outsider-' + suffix + '@example.com',
        displayName: 'Finance Outsider',
        passwordHash: 'x',
      },
    });
    const project = await prisma.project.create({
      data: {
        companyId: company.id,
        projectCode: 'FIN-P-' + suffix,
        projectName: 'Finance Project',
        customerId: customer.id,
        contractValue: '1000000',
        plannedStartDate: new Date('2026-10-01T00:00:00.000Z'),
        plannedCompletionDate: new Date('2027-12-31T00:00:00.000Z'),
      },
    });
    const otherProject = await prisma.project.create({
      data: {
        companyId: company.id,
        projectCode: 'FIN-X-' + suffix,
        projectName: 'Finance Other Project',
        customerId: customer.id,
        contractValue: '500000',
        plannedStartDate: new Date('2026-10-01T00:00:00.000Z'),
        plannedCompletionDate: new Date('2027-12-31T00:00:00.000Z'),
      },
    });
    await prisma.projectMember.createMany({
      data: [
        {
          projectId: project.id,
          employeeId: makerEmployee.id,
          projectRole: 'Finance Maker',
        },
        {
          projectId: project.id,
          employeeId: checkerEmployee.id,
          projectRole: 'Finance Approver',
        },
      ],
    });
    const supplier = await prisma.supplier.create({
      data: {
        companyId: company.id,
        supplierCode: 'FIN-S-' + suffix,
        supplierName: 'Finance Supplier',
      },
    });
    const wbs = await prisma.wbsElement.create({
      data: {
        projectId: project.id,
        wbsCode: '01',
        wbsName: 'Finance WBS',
      },
    });
    const otherWbs = await prisma.wbsElement.create({
      data: {
        projectId: otherProject.id,
        wbsCode: '99',
        wbsName: 'Other Project WBS',
      },
    });
    const costCode = await prisma.costCode.create({
      data: {
        companyId: company.id,
        costCode: 'FIN-' + suffix,
        costName: 'Finance Cost',
      },
    });
    const role = await prisma.role.create({
      data: {
        companyId: company.id,
        roleCode: 'FIN_APPROVER_' + suffix,
        roleName: 'Finance Approver',
      },
    });
    const workflow = await prisma.approvalWorkflow.create({
      data: {
        companyId: company.id,
        workflowCode: 'FIN_SI_' + suffix,
        entityType: 'SUPPLIER_INVOICE',
        workflowName: 'Supplier Invoice Approval',
        steps: {
          create: {
            stepNo: 1,
            stepName: 'Finance Checker',
            requiredApprovals: 1,
            stepRoles: { create: { roleId: role.id } },
          },
        },
      },
    });

    const access = new ProjectAccessService(
      prisma,
      new ProjectScopeService(new AuthorizationService()),
    );
    const supplierReviewAudit = new AuditService(prisma);
    const finance = new FinanceService(
      prisma,
      access,
      new ApprovalService(prisma),
      supplierReviewAudit,
      new NumberSequenceService(prisma),
    );
    const makerAuth = auth(company.id, maker.id);
    const checkerAuth = auth(company.id, checker.id, [role.roleCode]);
    const sysAdminAuth = auth(company.id, outsider.id, ['SYS_ADMIN']);
    const outsiderAuth = auth(company.id, outsider.id, [], []);

    const draftInput = {
      supplierId: supplier.id,
      supplierReference: 'SUP-INV-' + suffix,
      invoiceDate: new Date('2026-10-01T00:00:00.000Z'),
      dueDate: new Date('2026-10-31T00:00:00.000Z'),
      createKey: randomUUID(),
      lines: [
        {
          description: 'Concrete delivered',
          amount: new (await import('@prisma/client')).Prisma.Decimal('120.50'),
          wbsId: wbs.id,
          costCodeId: costCode.id,
        },
        {
          description: 'Formwork delivered',
          amount: new (await import('@prisma/client')).Prisma.Decimal('79.50'),
          wbsId: wbs.id,
          costCodeId: costCode.id,
        },
      ],
    };

    const created = await finance.createInvoice(
      { auth: makerAuth },
      project.id,
      draftInput,
    );
    assert.match(created.supplierInvoiceNumber, /^SI2610-\d{3}$/);
    assert.equal(created.currencyCode, company.baseCurrencyCode);
    assert.equal(created.totalAmount.toFixed(2), '200.00');
    assert.equal(created.projectId, project.id);
    assert.equal(created.items.length, 2);

    const replay = await finance.createInvoice(
      { auth: makerAuth },
      project.id,
      draftInput,
    );
    assert.equal(replay.id, created.id);

    await assert.rejects(
      () =>
        finance.createInvoice(
          { auth: makerAuth },
          project.id,
          {
            ...draftInput,
            supplierReference: 'DIFFERENT-' + suffix,
          },
        ),
      (error: unknown) => error instanceof ConflictException,
    );

    await assert.rejects(
      () =>
        finance.createInvoice(
          { auth: makerAuth },
          project.id,
          {
            ...draftInput,
            createKey: randomUUID(),
          },
        ),
      (error: unknown) => error instanceof ConflictException,
    );

    await assert.rejects(
      () =>
        finance.createInvoice(
          { auth: makerAuth },
          project.id,
          {
            ...draftInput,
            createKey: randomUUID(),
            supplierReference: 'CROSS-' + suffix,
            lines: [
              {
                description: 'Cross project dimension',
                amount: draftInput.lines[0]!.amount,
                wbsId: otherWbs.id,
              },
            ],
          },
        ),
      (error: unknown) => error instanceof UnprocessableEntityException,
    );

    // Hold a pre-lock edit while submission commits. The waiter must decide
    // against the locked current row, rather than rely on a trigger error.
    const intercepted = finance as unknown as {
      lockInvoice: (companyId: string, invoiceId: string, tx: Prisma.TransactionClient) => Promise<void>;
    };
    const originalLock = intercepted.lockInvoice.bind(finance);
    for (const edit of ['add','update','delete'] as const) {
      const race = await finance.createInvoice({auth:makerAuth},project.id,{
        ...draftInput,createKey:randomUUID(),supplierReference:'RACE-'+edit+'-'+suffix,
      });
      let signal!:()=>void,release!:()=>void;
      const entered=new Promise<void>(resolve=>{signal=resolve;});
      const permit=new Promise<void>(resolve=>{release=resolve;});
      let intercept=true;
      intercepted.lockInvoice=async(companyId,invoiceId,tx)=>{
        if(invoiceId===race.id&&intercept){intercept=false;signal();await permit;}
        await originalLock(companyId,invoiceId,tx);
      };
      const pending=(edit==='add'?finance.addLine({auth:makerAuth},race.id,draftInput.lines[0]!):
        edit==='update'?finance.updateLine({auth:makerAuth},race.items[0]!.id,{description:'Must not edit submitted line'}):
        finance.deleteLine({auth:makerAuth},race.items[0]!.id)).then(()=>({error:null}),(error:unknown)=>({error}));
      try {
        await Promise.race([entered,pending.then(()=>{throw Error('Draft edit did not reach lock');})]);
        await finance.submit({auth:makerAuth},race.id,workflow.workflowCode,randomUUID());
      } finally {release();intercepted.lockInvoice=originalLock;}
      const outcome=await pending;
      assert.ok(outcome.error instanceof ConflictException);
      assert.equal((outcome.error.getResponse() as {code:string}).code,'SUPPLIER_INVOICE_NOT_DRAFT');
      const after=await finance.getInvoice(makerAuth,race.id);
      assert.equal(after.state,'SUBMITTED');
      assert.equal(after.totalAmount.toFixed(2),'200.00');
      assert.deepEqual(after.items.map(i=>[i.id,i.description,i.amount.toFixed(2)]),race.items.map(i=>[i.id,i.description,i.amount.toFixed(2)]));
      assert.equal(await prisma.auditLog.count({where:{entityId:race.id,action:{in:['ADD_LINE','UPDATE_LINE','DELETE_LINE']}}}),0);
    }

    // Exercise the new review fence against real persisted source, approval and replay rows.
    const pinnedDraft = await finance.createInvoice({auth:makerAuth},project.id,{
      ...draftInput, createKey:randomUUID(), supplierReference:'PINNED-'+suffix,
    });
    const oldReview = await finance.getInvoice(makerAuth,pinnedDraft.id);
    assert.match(oldReview.reviewPin,/^[a-f0-9]{64}$/);
    await finance.updateLine({auth:makerAuth},pinnedDraft.items[0]!.id,{description:'Updated after review'});
    let freshReview=await finance.getInvoice(makerAuth,pinnedDraft.id);
    assert.notEqual(freshReview.reviewPin,oldReview.reviewPin);
    const submitPinKey=randomUUID();
    const staleSupplierReview=(error:unknown)=>error instanceof ConflictException &&
      (error.getResponse() as {code:string}).code==='SUPPLIER_INVOICE_REVIEW_STALE';
    const originalLine=pinnedDraft.items[0]!;
    const lineInputForPin={description:'Pinned temporary line',amount:originalLine.amount,purchaseOrderLineId:originalLine.purchaseOrderLineId,goodsReceiptItemId:originalLine.goodsReceiptItemId,wbsId:originalLine.wbsId,costCodeId:originalLine.costCodeId};
    const editAuditWhere={entityId:pinnedDraft.id,action:{in:['UPDATE_DRAFT','UPDATE_LINE','ADD_LINE','DELETE_LINE']}};
    const editAuditBefore=await prisma.auditLog.count({where:editAuditWhere});
    await assert.rejects(()=>finance.updateInvoice({auth:makerAuth},pinnedDraft.id,{supplierReference:'STALE-'+suffix},oldReview.reviewPin),staleSupplierReview);
    await assert.rejects(()=>finance.addLine({auth:makerAuth},pinnedDraft.id,lineInputForPin,oldReview.reviewPin),staleSupplierReview);
    await assert.rejects(()=>finance.updateLine({auth:makerAuth},originalLine.id,{description:'Stale edit'},oldReview.reviewPin),staleSupplierReview);
    await assert.rejects(()=>finance.deleteLine({auth:makerAuth},originalLine.id,oldReview.reviewPin),staleSupplierReview);
    assert.equal((await finance.getInvoice(makerAuth,pinnedDraft.id)).reviewPin,freshReview.reviewPin);
    assert.equal(await prisma.auditLog.count({where:editAuditWhere}),editAuditBefore);
    await finance.updateInvoice({auth:makerAuth},pinnedDraft.id,{supplierReference:'PINNED-EDIT-'+suffix},freshReview.reviewPin);
    const afterHeader=await finance.getInvoice(makerAuth,pinnedDraft.id);
    assert.notEqual(afterHeader.reviewPin,freshReview.reviewPin);
    await finance.updateLine({auth:makerAuth},originalLine.id,{description:'Current pinned line'},afterHeader.reviewPin);
    freshReview=await finance.getInvoice(makerAuth,pinnedDraft.id);
    assert.notEqual(freshReview.reviewPin,afterHeader.reviewPin);
    await assert.rejects(()=>finance.submit({auth:makerAuth},pinnedDraft.id,workflow.workflowCode,submitPinKey,oldReview.reviewPin),staleSupplierReview);
    assert.equal(await prisma.financeActionReplay.count({where:{companyId:company.id,actionKey:submitPinKey}}),0);
    assert.equal(await prisma.auditLog.count({where:{entityId:pinnedDraft.id,action:'SUBMIT'}}),0);
    assert.equal((await finance.getInvoice(makerAuth,pinnedDraft.id)).reviewPin,freshReview.reviewPin);
    const pinnedSubmission=await finance.submit({auth:makerAuth},pinnedDraft.id,workflow.workflowCode,submitPinKey,freshReview.reviewPin);
    assert.equal(pinnedSubmission.state,'SUBMITTED');
    const submittedReview=await finance.getInvoice(makerAuth,pinnedDraft.id);
    assert.notEqual(submittedReview.reviewPin,freshReview.reviewPin);
    assert.equal(pinnedSubmission.reviewPin,submittedReview.reviewPin);
    const submittedReplay=await finance.submit({auth:makerAuth},pinnedDraft.id,workflow.workflowCode,submitPinKey,freshReview.reviewPin);
    assert.equal(submittedReplay.approvalInstanceId,pinnedSubmission.approvalInstanceId);
    assert.equal(submittedReplay.reviewPin,submittedReview.reviewPin);
    await assert.rejects(()=>finance.submit({auth:makerAuth},pinnedDraft.id,workflow.workflowCode,submitPinKey,submittedReview.reviewPin),(error:unknown)=>error instanceof ConflictException);
    assert.equal(await prisma.auditLog.count({where:{entityId:pinnedDraft.id,action:'SUBMIT'}}),1);
    for(const action of ['approve','reject'] as const){
      const staleKey=randomUUID();
      await assert.rejects(()=>finance[action]({auth:checkerAuth},pinnedDraft.id,staleKey,'Stale review',freshReview.reviewPin),staleSupplierReview);
      assert.equal(await prisma.financeActionReplay.count({where:{companyId:company.id,actionKey:staleKey}}),0);
    }
    assert.equal((await finance.getInvoice(makerAuth,pinnedDraft.id)).reviewPin,submittedReview.reviewPin);
    await assert.rejects(()=>finance.approve({auth:auth(company.id,maker.id,[role.roleCode])},pinnedDraft.id,randomUUID(),'Self approval',submittedReview.reviewPin),(error:unknown)=>error instanceof ForbiddenException);
    const pinnedApproveKey=randomUUID();
    const pinnedApproved=await finance.approve({auth:checkerAuth},pinnedDraft.id,pinnedApproveKey,'Reviewed approval',submittedReview.reviewPin);
    assert.equal(pinnedApproved.state,'APPROVED');
    const pinnedApproveReplay=await finance.approve({auth:checkerAuth},pinnedDraft.id,pinnedApproveKey,'Reviewed approval',submittedReview.reviewPin);
    assert.equal(pinnedApproveReplay.approvalInstanceId,pinnedApproved.approvalInstanceId);
    const approvedSupplierReview=await finance.getInvoice(makerAuth,pinnedDraft.id);
    assert.equal(pinnedApproved.reviewPin,approvedSupplierReview.reviewPin);
    assert.equal(pinnedApproveReplay.reviewPin,approvedSupplierReview.reviewPin);
    assert.notEqual(approvedSupplierReview.reviewPin,submittedReview.reviewPin);
    // Lost submit response recovered after a separate checker has advanced the invoice.
    const recoveredSupplierSubmit=await finance.submit({auth:makerAuth},pinnedDraft.id,workflow.workflowCode,submitPinKey,freshReview.reviewPin);
    assert.equal(recoveredSupplierSubmit.state,'APPROVED');
    assert.equal(recoveredSupplierSubmit.approvalInstanceId,pinnedApproved.approvalInstanceId);
    assert.equal(recoveredSupplierSubmit.reviewPin,approvedSupplierReview.reviewPin);
    await assert.rejects(()=>finance.submit({auth:makerAuth},pinnedDraft.id,workflow.workflowCode,submitPinKey,approvedSupplierReview.reviewPin),e=>e instanceof ConflictException);
    await assert.rejects(()=>finance.submit({auth:outsiderAuth},pinnedDraft.id,workflow.workflowCode,submitPinKey,freshReview.reviewPin),e=>e instanceof ForbiddenException);
    assert.equal(await prisma.auditLog.count({where:{entityId:pinnedDraft.id,action:'SUBMIT'}}),1);
    assert.equal(await prisma.financeActionReplay.count({where:{companyId:company.id,actionKey:{in:[submitPinKey,pinnedApproveKey]}}}),2);
    assert.equal(await prisma.approvalAction.count({where:{approvalInstanceId:pinnedApproved.approvalInstanceId!,action:'APPROVE'}}),1);
    assert.equal(await prisma.auditLog.count({where:{entityId:pinnedDraft.id,action:'APPROVE'}}),1);

    const submitted = await finance.submit(
      { auth: makerAuth },
      created.id,
      workflow.workflowCode,
      randomUUID(),
    );
    assert.equal(submitted.state, 'SUBMITTED');

    await assert.rejects(
      () =>
        finance.approve(
          { auth: auth(company.id, maker.id, [role.roleCode]) },
          created.id,
          randomUUID(),
        ),
      (error: unknown) => error instanceof ForbiddenException,
    );

    await assert.rejects(
      () =>
        finance.approve(
          { auth: sysAdminAuth },
          created.id,
          randomUUID(),
        ),
      (error: unknown) => error instanceof ForbiddenException,
    );

    await prisma.wbsElement.update({
      where: { id: wbs.id },
      data: { isActive: false },
    });
    await assert.rejects(
      () =>
        finance.approve(
          { auth: checkerAuth },
          created.id,
          randomUUID(),
          'Source changed after submission',
        ),
      (error: unknown) => error instanceof UnprocessableEntityException,
    );
    await prisma.wbsElement.update({
      where: { id: wbs.id },
      data: { isActive: true },
    });

    const approvedKey = randomUUID();
    const approved = await finance.approve(
      { auth: checkerAuth },
      created.id,
      approvedKey,
      'Approved for payment processing',
    );
    assert.equal(approved.state, 'APPROVED');
    assert.equal(approved.approvalInstance?.approvalState, 'APPROVED');
    assert.equal(approved.approvedByUserId, checker.id);
    const retainedSupplierApproval = approved.approvalInstance!.actions.find(
      row => row.action === 'APPROVE' && row.actionByUserId === checker.id,
    );
    assert.ok(retainedSupplierApproval);
    assert.equal(approved.approvedAt?.getTime(), retainedSupplierApproval.actionAt.getTime());
    assert.equal(approved.decidedAt?.getTime(), retainedSupplierApproval.actionAt.getTime());

    const approvedReplay = await finance.approve(
      { auth: checkerAuth },
      created.id,
      approvedKey,
      'Approved for payment processing',
    );
    assert.equal(approvedReplay.state, 'APPROVED');

    await assert.rejects(
      () =>
        finance.updateInvoice(
          { auth: makerAuth },
          created.id,
          { supplierReference: 'MUTATED-' + suffix },
        ),
      (error: unknown) => error instanceof ConflictException,
    );

    await assert.rejects(
      () =>
        prisma.$executeRawUnsafe(
          'UPDATE "supplier_invoices" SET "supplier_reference" = $1 WHERE "id" = $2::uuid',
          'SQL-MUTATION-' + suffix,
          created.id,
        ),
    );
    await assert.rejects(
      () =>
        prisma.$executeRawUnsafe(
          'DELETE FROM "supplier_invoice_items" WHERE "id" = $1::uuid',
          created.items[0]!.id,
        ),
    );
    await assert.rejects(
      () =>
        prisma.$executeRawUnsafe(
          'UPDATE "supplier_invoices" SET "approval_instance_id" = NULL WHERE "id" = $1::uuid',
          created.id,
        ),
      /SUPPLIER_INVOICE_HISTORY_IMMUTABLE/,
    );
    await assert.rejects(
      () =>
        prisma.$executeRawUnsafe(
          'UPDATE "supplier_invoices" SET "approved_by_user_id" = $1::uuid WHERE "id" = $2::uuid',
          maker.id,
          created.id,
        ),
      /SUPPLIER_INVOICE_HISTORY_IMMUTABLE/,
    );

    await assert.rejects(
      () => finance.getInvoice(outsiderAuth, created.id),
      (error: unknown) => error instanceof ForbiddenException,
    );

    const rejectedDraft = await finance.createInvoice(
      { auth: makerAuth },
      project.id,
      {
        ...draftInput,
        createKey: randomUUID(),
        supplierReference: 'REJECT-' + suffix,
      },
    );
    await finance.submit(
      { auth: makerAuth },
      rejectedDraft.id,
      workflow.workflowCode,
      randomUUID(),
    );
    const rejectionReview = await finance.getInvoice(checkerAuth,rejectedDraft.id);
    const rejectionKey = randomUUID();
    const rejectionComment = 'Rejected with retained decision history';
    const originalReviewAudit = supplierReviewAudit.record.bind(supplierReviewAudit);
    supplierReviewAudit.record=async(...args:Parameters<typeof originalReviewAudit>)=>{
      if(args[0].entityId===rejectedDraft.id&&args[0].action==='REJECT')throw Error('Synthetic supplier rejection audit failure');
      return originalReviewAudit(...args);
    };
    try {
      await assert.rejects(()=>finance.reject({auth:checkerAuth},rejectedDraft.id,rejectionKey,rejectionComment,rejectionReview.reviewPin),/Synthetic supplier rejection audit failure/);
    } finally {supplierReviewAudit.record=originalReviewAudit;}
    const afterRejectedAudit=await finance.getInvoice(checkerAuth,rejectedDraft.id);
    assert.equal(afterRejectedAudit.state,'SUBMITTED');
    assert.equal(afterRejectedAudit.reviewPin,rejectionReview.reviewPin);
    assert.equal(await prisma.financeActionReplay.count({where:{companyId:company.id,actionKey:rejectionKey}}),0);
    assert.equal(await prisma.approvalAction.count({where:{approvalInstanceId:rejectionReview.approvalInstanceId!,action:'REJECT'}}),0);
    assert.equal(await prisma.auditLog.count({where:{entityId:rejectedDraft.id,action:'REJECT'}}),0);
    const rejected = await finance.reject(
      { auth: checkerAuth },
      rejectedDraft.id,
      rejectionKey,
      rejectionComment,
      rejectionReview.reviewPin,
    );
    const replayRejected=await finance.reject({auth:checkerAuth},rejectedDraft.id,rejectionKey,rejectionComment,rejectionReview.reviewPin);
    assert.equal(replayRejected.state,'REJECTED');
    assert.equal(replayRejected.approvalInstanceId,rejected.approvalInstanceId);
    assert.equal(rejected.reviewPin,(await finance.getInvoice(checkerAuth,rejectedDraft.id)).reviewPin);
    assert.equal(replayRejected.reviewPin,rejected.reviewPin);
    assert.notEqual(rejected.reviewPin,rejectionReview.reviewPin);
    assert.equal(await prisma.approvalAction.count({where:{approvalInstanceId:rejectionReview.approvalInstanceId!,action:'REJECT'}}),1);
    assert.equal(await prisma.auditLog.count({where:{entityId:rejectedDraft.id,action:'REJECT'}}),1);
    await assert.rejects(()=>finance.reject({auth:checkerAuth},rejectedDraft.id,rejectionKey,'Changed comment',rejectionReview.reviewPin),(error:unknown)=>error instanceof ConflictException);
    assert.equal(rejected.state, 'REJECTED');
    assert.equal(rejected.approvalInstance?.approvalState, 'REJECTED');
    assert.equal(rejected.rejectedByUserId, checker.id);
    const retainedSupplierRejection = rejected.approvalInstance!.actions.find(
      row => row.action === 'REJECT' && row.actionByUserId === checker.id,
    );
    assert.ok(retainedSupplierRejection);
    assert.equal(rejected.rejectedAt?.getTime(), retainedSupplierRejection.actionAt.getTime());
    assert.equal(rejected.decidedAt?.getTime(), retainedSupplierRejection.actionAt.getTime());
    assert.equal(rejected.rejectionReason, retainedSupplierRejection.comment);
    assert.equal(
      rejected.rejectionReason,
      'Rejected with retained decision history',
    );
    await assert.rejects(
      () =>
        finance.updateInvoice(
          { auth: makerAuth },
          rejectedDraft.id,
          { supplierReference: 'REJECT-MUTATED-' + suffix },
        ),
      (error: unknown) => error instanceof ConflictException,
    );

    const concurrentDraft = await finance.createInvoice(
      { auth: makerAuth },
      project.id,
      {
        ...draftInput,
        createKey: randomUUID(),
        supplierReference: 'CONCURRENT-' + suffix,
      },
    );
    const concurrentSubmitted = await finance.submit(
      { auth: makerAuth },
      concurrentDraft.id,
      workflow.workflowCode,
      randomUUID(),
    );
    assert.ok(concurrentSubmitted.approvalInstanceId);

    const concurrentResults = await Promise.allSettled([
      finance.approve(
        { auth: checkerAuth },
        concurrentDraft.id,
        randomUUID(),
        'Concurrent decision A',
      ),
      finance.approve(
        { auth: checkerAuth },
        concurrentDraft.id,
        randomUUID(),
        'Concurrent decision B',
      ),
    ]);
    assert.equal(
      concurrentResults.filter((result) => result.status === 'fulfilled').length,
      1,
      'Exactly one concurrent approval transaction must commit.',
    );
    assert.equal(
      concurrentResults.filter((result) => result.status === 'rejected').length,
      1,
      'The competing concurrent approval transaction must not duplicate the decision.',
    );
    const concurrentAfter = await finance.getInvoice(
      makerAuth,
      concurrentDraft.id,
    );
    assert.equal(concurrentAfter.state, 'APPROVED');
    assert.equal(
      await prisma.approvalAction.count({
        where: {
          approvalInstanceId: concurrentSubmitted.approvalInstanceId!,
        },
      }),
      1,
      'Concurrent approval must retain exactly one approval action.',
    );

    const auditRows = await prisma.auditLog.findMany({
      where: {
        companyId: company.id,
        entityType: 'SUPPLIER_INVOICE',
        entityId: created.id,
      },
    });
    assert.ok(auditRows.some((row) => row.action === 'CREATE_DRAFT'));
    assert.ok(auditRows.some((row) => row.action === 'SUBMIT'));
    assert.ok(auditRows.some((row) => row.action === 'APPROVE'));
  } finally {
    await prisma.$disconnect();
  }
});


test('V0.6-B routes retain explicit Client Invoice and AP-AR permissions', () => {
  const clientRoutes = [
    ['projects', ['finance.client_invoice.view']],
    ['workflows', ['finance.client_invoice.submit']],
    ['options', ['finance.client_invoice.view']],
    ['list', ['finance.client_invoice.view']],
    ['creationReceipt', ['finance.client_invoice.view', 'finance.client_invoice.create']],
    ['accountsReceivableProjects', ['finance.ar.view']],
    ['accountsReceivable', ['finance.ar.view']],
    ['exportAccountsReceivable', ['finance.ar.view']],
    ['get', ['finance.client_invoice.view']],
    ['create', ['finance.client_invoice.create']],
    ['update', ['finance.client_invoice.edit']],
    ['addLine', ['finance.client_invoice.edit']],
    ['updateLine', ['finance.client_invoice.edit']],
    ['deleteLine', ['finance.client_invoice.edit']],
    ['submit', ['finance.client_invoice.submit']],
    ['approve', ['finance.client_invoice.approve']],
    ['reject', ['finance.client_invoice.reject']],
  ] as const;
  for (const [method, permissions] of clientRoutes) {
    assert.deepEqual(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        ClientInvoiceController.prototype[method],
      ),
      permissions,
    );
  }
  assert.deepEqual(
    Reflect.getMetadata(
      REQUIRED_PERMISSIONS_KEY,
      FinanceController.prototype.accountsPayableProjects,
    ),
    ['finance.ap.view'],
  );
  assert.deepEqual(
    Reflect.getMetadata(
      REQUIRED_PERMISSIONS_KEY,
      FinanceController.prototype.accountsPayable,
    ),
    ['finance.ap.view'],
  );
});

test('V0.6-B Client Invoice viewer Project selector preserves archived history', async () => {
  const companyId = randomUUID();
  const userId = randomUUID();
  const viewerAuth = auth(companyId, userId, [], [
    'finance.client_invoice.view',
    'projects.access_all',
  ]);
  const archivedProject = {
    id: randomUUID(),
    projectCode: 'ARCHIVED-CI',
    projectName: 'Archived Client Invoice Project',
    isActive: false,
  };
  let balanceSelectorCalled = false;
  const controller = new ClientInvoiceController({
    balanceProjects: async (receivedAuth: AuthenticatedUserContext) => {
      balanceSelectorCalled = true;
      assert.equal(receivedAuth.userId, userId);
      return [archivedProject];
    },
  } as unknown as ClientInvoiceService);

  const result = await controller.projects({ auth: viewerAuth } as never);
  assert.equal(balanceSelectorCalled, true);
  assert.deepEqual(result.data, [archivedProject]);
});

test('V0.6-B Client Invoice preserves scope, maker-checker, retained history and derived AP-AR', async () => {
  const prisma = new PrismaService();
  await prisma.$connect();

  try {
    const suffix = randomUUID().slice(0, 8);
    const company = await prisma.company.create({
      data: {
        companyCode: 'FINB-' + suffix,
        companyName: 'Finance B Test ' + suffix,
        baseCurrencyCode: 'THB',
      },
    });
    await assert.rejects(
      () =>
        prisma.numberSequence.create({
          data: {
            companyId: company.id,
            entityType: 'CUSTOM',
            sequenceCode: 'CLIENT_INVOICE',
            formatTemplate: 'BAD-###',
            resetRule: 'NONE',
            nextValue: 1,
          },
        }),
      (error: unknown) =>
        error instanceof Error &&
        error.message.includes('number_sequences_client_invoice_policy_check'),
    );
    assert.equal(
      await prisma.numberSequence.count({
        where: { companyId: company.id, sequenceCode: 'CLIENT_INVOICE' },
      }),
      0,
      'Post-migration database policy must reject malformed reserved Client Invoice sequences.',
    );

    const customer = await prisma.customer.create({
      data: {
        companyId: company.id,
        customerCode: 'FINB-C-' + suffix,
        customerName: 'Finance B Customer',
      },
    });
    const otherCustomer = await prisma.customer.create({
      data: {
        companyId: company.id,
        customerCode: 'FINB-X-' + suffix,
        customerName: 'Alternate Same-Company Customer',
      },
    });
    const foreignCompany = await prisma.company.create({
      data: {
        companyCode: 'FINB-F-' + suffix,
        companyName: 'Finance B Foreign Company ' + suffix,
        baseCurrencyCode: 'THB',
      },
    });
    const foreignCustomer = await prisma.customer.create({
      data: {
        companyId: foreignCompany.id,
        customerCode: 'FINB-FC-' + suffix,
        customerName: 'Foreign Company Customer',
      },
    });
    const makerEmployee = await prisma.employee.create({
      data: {
        companyId: company.id,
        employeeCode: 'FINB-M-' + suffix,
        employeeName: 'Finance B Maker',
      },
    });
    const checkerEmployee = await prisma.employee.create({
      data: {
        companyId: company.id,
        employeeCode: 'FINB-CHECK-' + suffix,
        employeeName: 'Finance B Checker',
      },
    });
    const checker2Employee = await prisma.employee.create({
      data: {
        companyId: company.id,
        employeeCode: 'FINB-CHECK2-' + suffix,
        employeeName: 'Finance B Checker Two',
      },
    });
    const outsiderEmployee = await prisma.employee.create({
      data: {
        companyId: company.id,
        employeeCode: 'FINB-OUT-' + suffix,
        employeeName: 'Finance B Outsider',
      },
    });
    const permissionDeniedEmployee = await prisma.employee.create({
      data: {
        companyId: company.id,
        employeeCode: 'FINB-NOPERM-' + suffix,
        employeeName: 'Finance B No Permission',
      },
    });
    const scopeDeniedEmployee = await prisma.employee.create({
      data: {
        companyId: company.id,
        employeeCode: 'FINB-NOSCOPE-' + suffix,
        employeeName: 'Finance B No Project Scope',
      },
    });
    const maker = await prisma.user.create({
      data: {
        companyId: company.id,
        employeeId: makerEmployee.id,
        email: 'finb-maker-' + suffix + '@example.com',
        displayName: 'Finance B Maker',
        passwordHash: 'x',
      },
    });
    const checker = await prisma.user.create({
      data: {
        companyId: company.id,
        employeeId: checkerEmployee.id,
        email: 'finb-checker-' + suffix + '@example.com',
        displayName: 'Finance B Checker',
        passwordHash: 'x',
      },
    });
    const checker2 = await prisma.user.create({
      data: {
        companyId: company.id,
        employeeId: checker2Employee.id,
        email: 'finb-checker2-' + suffix + '@example.com',
        displayName: 'Finance B Checker Two',
        passwordHash: 'x',
      },
    });
    const outsider = await prisma.user.create({
      data: {
        companyId: company.id,
        employeeId: outsiderEmployee.id,
        email: 'finb-outsider-' + suffix + '@example.com',
        displayName: 'Finance B Outsider',
        passwordHash: 'x',
      },
    });
    const permissionDeniedUser = await prisma.user.create({
      data: {
        companyId: company.id,
        employeeId: permissionDeniedEmployee.id,
        email: 'finb-noperm-' + suffix + '@example.com',
        displayName: 'Finance B No Permission',
        passwordHash: 'x',
      },
    });
    const scopeDeniedUser = await prisma.user.create({
      data: {
        companyId: company.id,
        employeeId: scopeDeniedEmployee.id,
        email: 'finb-noscope-' + suffix + '@example.com',
        displayName: 'Finance B No Project Scope',
        passwordHash: 'x',
      },
    });
    const project = await prisma.project.create({
      data: {
        companyId: company.id,
        projectCode: 'FINB-P-' + suffix,
        projectName: 'Finance B Project',
        customerId: customer.id,
        contractValue: '1000000',
        plannedStartDate: new Date('2026-10-01T00:00:00.000Z'),
        plannedCompletionDate: new Date('2027-12-31T00:00:00.000Z'),
      },
    });
    await prisma.projectMember.createMany({
      data: [
        { projectId: project.id, employeeId: makerEmployee.id, projectRole: 'Finance Maker' },
        { projectId: project.id, employeeId: checkerEmployee.id, projectRole: 'Finance Approver' },
        { projectId: project.id, employeeId: checker2Employee.id, projectRole: 'Finance Approver' },
        { projectId: project.id, employeeId: permissionDeniedEmployee.id, projectRole: 'Finance Permission Test' },
      ],
    });
    const supplier = await prisma.supplier.create({
      data: {
        companyId: company.id,
        supplierCode: 'FINB-S-' + suffix,
        supplierName: 'Finance B Supplier',
      },
    });
    const role = await prisma.role.create({
      data: {
        companyId: company.id,
        roleCode: 'FINB_APPROVER_' + suffix,
        roleName: 'Finance B Approver',
      },
    });
    const noPermissionRole = await prisma.role.create({
      data: {
        companyId: company.id,
        roleCode: 'FINB_NOPERM_' + suffix,
        roleName: 'Finance B Workflow Role Without Finance Permission',
      },
    });
    const decisionPermissions = await prisma.permission.findMany({
      where: {
        permissionCode: {
          in: ['finance.client_invoice.approve', 'finance.client_invoice.reject'],
        },
      },
      select: { id: true, permissionCode: true },
    });
    assert.equal(decisionPermissions.length, 2);
    await prisma.rolePermission.createMany({
      data: decisionPermissions.map((permission) => ({
        roleId: role.id,
        permissionId: permission.id,
      })),
    });
    await prisma.userRole.createMany({
      data: [
        { companyId: company.id, userId: checker.id, roleId: role.id },
        { companyId: company.id, userId: checker2.id, roleId: role.id },
        {
          companyId: company.id,
          userId: permissionDeniedUser.id,
          roleId: noPermissionRole.id,
        },
        {
          companyId: company.id,
          userId: scopeDeniedUser.id,
          roleId: role.id,
        },
      ],
    });
    const clientWorkflow = await prisma.approvalWorkflow.create({
      data: {
        companyId: company.id,
        workflowCode: 'FINB_CI_' + suffix,
        entityType: 'CLIENT_INVOICE',
        workflowName: 'Client Invoice Approval',
        steps: {
          create: {
            stepNo: 1,
            stepName: 'Finance Checker',
            requiredApprovals: 1,
            stepRoles: {
              create: [
                { roleId: role.id },
                { roleId: noPermissionRole.id },
              ],
            },
          },
        },
      },
    });
    const multiApproverWorkflow = await prisma.approvalWorkflow.create({
      data: {
        companyId: company.id,
        workflowCode: 'FINB_CI_MULTI_' + suffix,
        entityType: 'CLIENT_INVOICE',
        workflowName: 'Client Invoice Two-Approver Workflow',
        steps: {
          create: {
            stepNo: 1,
            stepName: 'Two Finance Checkers',
            requiredApprovals: 2,
            stepRoles: { create: { roleId: role.id } },
          },
        },
      },
    });
    const supplierWorkflow = await prisma.approvalWorkflow.create({
      data: {
        companyId: company.id,
        workflowCode: 'FINB_SI_' + suffix,
        entityType: 'SUPPLIER_INVOICE',
        workflowName: 'Supplier Invoice Approval',
        steps: {
          create: {
            stepNo: 1,
            stepName: 'Finance Checker',
            requiredApprovals: 1,
            stepRoles: { create: { roleId: role.id } },
          },
        },
      },
    });

    const access = new ProjectAccessService(
      prisma,
      new ProjectScopeService(new AuthorizationService()),
    );
    const approvals = new ApprovalService(prisma);
    const audit = new AuditService(prisma);
    const numbers = new NumberSequenceService(prisma);
    const clientFinance = new ClientInvoiceService(
      prisma,
      access,
      approvals,
      audit,
      numbers,
    );
    const supplierFinance = new FinanceService(
      prisma,
      access,
      approvals,
      audit,
      numbers,
    );
    const makerAuth = auth(company.id, maker.id);
    const checkerAuth = auth(company.id, checker.id, [role.roleCode]);
    const sysAdminAuth = auth(company.id, outsider.id, ['SYS_ADMIN']);
    const outsiderAuth = auth(company.id, outsider.id, [], []);
    const Decimal = (await import('@prisma/client')).Prisma.Decimal;

    const draft = await clientFinance.create(
      { auth: makerAuth },
      project.id,
      {
        customerId: customer.id,
        invoiceDate: new Date('2026-10-02T00:00:00.000Z'),
        dueDate: new Date('2026-10-31T00:00:00.000Z'),
        createKey: randomUUID(),
        lines: [{ description: 'Progress billing', amount: new Decimal('125.50') }],
      },
    );
    assert.match(draft.clientInvoiceNumber, /^CI2610-\d{3}$/);
    assert.equal(draft.currencyCode, company.baseCurrencyCode);
    assert.equal(draft.totalAmount.toFixed(2), '125.50');

    const samePeriodDateEdit = await clientFinance.update(
      { auth: makerAuth },
      draft.id,
      { invoiceDate: new Date('2026-10-15T00:00:00.000Z') },
      draft.reviewPin,
    );
    assert.equal(
      samePeriodDateEdit.invoiceDate.toISOString().slice(0, 10),
      '2026-10-15',
    );
    assert.match(draft.reviewPin,/^[a-f0-9]{64}$/);
    assert.notEqual(samePeriodDateEdit.reviewPin,draft.reviewPin);
    const staleInvoiceKey=randomUUID();
    await assert.rejects(()=>clientFinance.update({auth:makerAuth},draft.id,{dueDate:new Date('2026-10-30T00:00:00Z')},draft.reviewPin),e=>e instanceof ConflictException&&JSON.stringify(e.getResponse()).includes('CLIENT_INVOICE_REVIEW_STALE'));
    await assert.rejects(()=>clientFinance.submit({auth:makerAuth},draft.id,clientWorkflow.workflowCode,staleInvoiceKey,draft.reviewPin),e=>e instanceof ConflictException&&JSON.stringify(e.getResponse()).includes('CLIENT_INVOICE_REVIEW_STALE'));
    assert.equal((await clientFinance.get(makerAuth,draft.id)).reviewPin,samePeriodDateEdit.reviewPin);
    assert.equal(await prisma.financeActionReplay.count({where:{companyId:company.id,actionKey:staleInvoiceKey}}),0);
    await assert.rejects(
      () =>
        clientFinance.update(
          { auth: makerAuth },
          draft.id,
          {
            invoiceDate: new Date('2026-11-01T00:00:00.000Z'),
            dueDate: new Date('2026-11-30T00:00:00.000Z'),
          },
        ),
      (error: unknown) => error instanceof ConflictException,
    );
    await assert.rejects(
      () =>
        prisma.clientInvoice.update({
          where: { id: draft.id },
          data: { invoiceDate: new Date('2026-11-01T00:00:00.000Z') },
        }),
      /CLIENT_INVOICE_NUMBER_PERIOD_MISMATCH/,
    );
    await assert.rejects(
      () =>
        prisma.clientInvoice.update({
          where: { id: draft.id },
          data: { dueDate: new Date('2026-10-10T00:00:00.000Z') },
        }),
      (error: unknown) =>
        error instanceof Error &&
        error.message.includes('client_invoices_due_date_order_check'),
    );

    const dateRaceDraft = await clientFinance.create(
      { auth: makerAuth },
      project.id,
      {
        customerId: customer.id,
        invoiceDate: new Date('2026-10-02T00:00:00.000Z'),
        dueDate: new Date('2026-10-31T00:00:00.000Z'),
        createKey: randomUUID(),
        lines: [{ description: 'Concurrent header date validation', amount: new Decimal('6.00') }],
      },
    );
    const dateRaceResults = await Promise.allSettled([
      clientFinance.update(
        { auth: makerAuth },
        dateRaceDraft.id,
        { dueDate: new Date('2026-10-10T00:00:00.000Z') },
      ),
      clientFinance.update(
        { auth: makerAuth },
        dateRaceDraft.id,
        { invoiceDate: new Date('2026-10-20T00:00:00.000Z') },
      ),
    ]);
    assert.equal(
      dateRaceResults.filter((result) => result.status === 'fulfilled').length,
      1,
      'Exactly one competing Draft header date update may commit.',
    );
    const rejectedDateRace = dateRaceResults.find(
      (result) => result.status === 'rejected',
    );
    assert.ok(rejectedDateRace && rejectedDateRace.status === 'rejected');
    assert.ok(
      rejectedDateRace.reason instanceof UnprocessableEntityException,
      'The waiter must reload the locked Draft and reject the stale date pair in service validation.',
    );
    const dateRaceAfter = await clientFinance.get(makerAuth, dateRaceDraft.id);
    assert.ok(
      dateRaceAfter.dueDate === null ||
        dateRaceAfter.dueDate.getTime() >= dateRaceAfter.invoiceDate.getTime(),
    );

    // Exact review pins serialize draft line editing without inventing a new
    // financial policy. A stale command must leave both lines and totals intact.
    const pinnedLineBase=await clientFinance.get(makerAuth,dateRaceDraft.id);
    const pinnedLineRace=await Promise.allSettled([
      clientFinance.addLine({auth:makerAuth},dateRaceDraft.id,{description:'Reviewed addition A',amount:new Decimal('1.00')},pinnedLineBase.reviewPin),
      clientFinance.addLine({auth:makerAuth},dateRaceDraft.id,{description:'Reviewed addition B',amount:new Decimal('2.00')},pinnedLineBase.reviewPin),
    ]);
    assert.equal(pinnedLineRace.filter(result=>result.status==='fulfilled').length,1);
    const staleLineRace=pinnedLineRace.find(result=>result.status==='rejected');
    assert.ok(staleLineRace?.status==='rejected'&&staleLineRace.reason instanceof ConflictException&&JSON.stringify(staleLineRace.reason.getResponse()).includes('CLIENT_INVOICE_REVIEW_STALE'));
    const pinnedLineAdded=await clientFinance.get(makerAuth,dateRaceDraft.id);
    const addedLine=pinnedLineAdded.items.find(line=>!pinnedLineBase.items.some(old=>old.id===line.id));
    assert.ok(addedLine);
    assert.notEqual(pinnedLineAdded.reviewPin,pinnedLineBase.reviewPin);
    const isStaleReview=(error:unknown)=>error instanceof ConflictException&&JSON.stringify(error.getResponse()).includes('CLIENT_INVOICE_REVIEW_STALE');
    await assert.rejects(()=>clientFinance.updateLine({auth:makerAuth},addedLine.id,{description:'Stale change'},pinnedLineBase.reviewPin),isStaleReview);
    await assert.rejects(()=>clientFinance.deleteLine({auth:makerAuth},addedLine.id,pinnedLineBase.reviewPin),isStaleReview);
    assert.equal((await clientFinance.get(makerAuth,dateRaceDraft.id)).reviewPin,pinnedLineAdded.reviewPin);
    const pinnedLineEdited=await clientFinance.updateLine({auth:makerAuth},addedLine.id,{description:'Reviewed edit',amount:new Decimal('3.00')},pinnedLineAdded.reviewPin);
    assert.notEqual(pinnedLineEdited.reviewPin,pinnedLineAdded.reviewPin);
    assert.equal(pinnedLineEdited.totalAmount.toFixed(2),'9.00');
    await assert.rejects(()=>clientFinance.deleteLine({auth:makerAuth},addedLine.id,pinnedLineAdded.reviewPin),isStaleReview);
    const pinnedLineRemoved=await clientFinance.deleteLine({auth:makerAuth},addedLine.id,pinnedLineEdited.reviewPin);
    assert.equal(pinnedLineRemoved.totalAmount.toFixed(2),'6.00');
    assert.equal(pinnedLineRemoved.items.length,1);

    const lineSubmissionRaceDraft = await clientFinance.create(
      { auth: makerAuth },
      project.id,
      {
        customerId: customer.id,
        invoiceDate: new Date('2026-10-04T00:00:00.000Z'),
        dueDate: new Date('2026-10-31T00:00:00.000Z'),
        createKey: randomUUID(),
        lines: [{ description: 'Line/submission serialization', amount: new Decimal('10.00') }],
      },
    );
    const interceptedClientFinance = clientFinance as unknown as {
      lock: (
        companyId: string,
        invoiceId: string,
        tx: Prisma.TransactionClient,
      ) => Promise<void>;
    };
    const originalClientInvoiceLock =
      interceptedClientFinance.lock.bind(clientFinance);
    let releaseSubmissionLock!: () => void;
    const permitSubmission = new Promise<void>((resolve) => {
      releaseSubmissionLock = resolve;
    });
    let submissionLocked!: () => void;
    const submissionHasLock = new Promise<void>((resolve) => {
      submissionLocked = resolve;
    });
    interceptedClientFinance.lock = async (companyId, invoiceId, tx) => {
      await originalClientInvoiceLock(companyId, invoiceId, tx);
      if (invoiceId === lineSubmissionRaceDraft.id) {
        submissionLocked();
        await permitSubmission;
      }
    };
    try {
      const racingLineSubmission = clientFinance.submit(
        { auth: makerAuth },
        lineSubmissionRaceDraft.id,
        clientWorkflow.workflowCode,
        randomUUID(),
      );
      await submissionHasLock;
      const directLineMutation = prisma.clientInvoiceItem
        .create({
          data: {
            companyId: company.id,
            projectId: project.id,
            clientInvoiceId: lineSubmissionRaceDraft.id,
            lineNo: 2,
            description: 'Must not cross submission boundary',
            amount: new Decimal('5.00'),
          },
        })
        .then(
          (value) => ({ status: 'fulfilled' as const, value }),
          (error: unknown) => ({ status: 'rejected' as const, error }),
        );
      const mutationState = await Promise.race([
        directLineMutation.then((result) => result.status),
        new Promise<'pending'>((resolve) =>
          setTimeout(() => resolve('pending'), 200),
        ),
      ]);
      assert.equal(
        mutationState,
        'pending',
        'Direct Client Invoice line mutation must wait while submission owns the parent invoice lock.',
      );

      releaseSubmissionLock();
      const retainedSubmission = await racingLineSubmission;
      assert.equal(retainedSubmission.state, 'SUBMITTED');

      const mutationOutcome = await directLineMutation;
      assert.equal(mutationOutcome.status, 'rejected');
      assert.ok(
        mutationOutcome.status === 'rejected' &&
          mutationOutcome.error instanceof Error &&
          mutationOutcome.error.message.includes(
            'CLIENT_INVOICE_HISTORY_IMMUTABLE',
          ),
        'A direct line mutation waiting behind submission must re-check the committed parent state and reject.',
      );
      const retainedAfterLineRace = await clientFinance.get(
        makerAuth,
        lineSubmissionRaceDraft.id,
      );
      assert.equal(retainedAfterLineRace.items.length, 1);
      assert.equal(retainedAfterLineRace.totalAmount.toFixed(2), '10.00');

      const directDecisionAt = new Date();
      await assert.rejects(
        () =>
          prisma.clientInvoice.update({
            where: { id: lineSubmissionRaceDraft.id },
            data: {
              state: 'APPROVED',
              approvedByUserId: checker.id,
              approvedAt: directDecisionAt,
              decidedAt: directDecisionAt,
            },
          }),
        /CLIENT_INVOICE_APPROVAL_STATE_MISMATCH/,
      );
      await assert.rejects(
        () =>
          prisma.clientInvoice.update({
            where: { id: lineSubmissionRaceDraft.id },
            data: {
              state: 'REJECTED',
              rejectedByUserId: checker.id,
              rejectedAt: directDecisionAt,
              decidedAt: directDecisionAt,
              rejectionReason: 'Direct decision bypass must fail',
            },
          }),
        /CLIENT_INVOICE_APPROVAL_STATE_MISMATCH/,
      );
      const afterDecisionBypass = await clientFinance.get(
        makerAuth,
        lineSubmissionRaceDraft.id,
      );
      assert.equal(afterDecisionBypass.state, 'SUBMITTED');
      assert.equal(
        afterDecisionBypass.approvalInstance?.approvalState,
        'SUBMITTED',
      );

      const linkedApproval = await prisma.approvalInstance.findUniqueOrThrow({
        where: { id: retainedSubmission.approvalInstanceId! },
        include: {
          workflow: {
            include: {
              steps: { orderBy: { stepNo: 'asc' } },
            },
          },
        },
      });
      const currentApprovalStep = linkedApproval.workflow.steps.find(
        (step) => step.stepNo === linkedApproval.currentStepNo,
      );
      assert.ok(currentApprovalStep);

      await assert.rejects(
        () =>
          prisma.approvalInstance.update({
            where: { id: linkedApproval.id },
            data: {
              approvalState: 'APPROVED',
              completedAt: new Date(),
            },
          }),
        /CLIENT_INVOICE_APPROVAL_EVIDENCE_INVALID/,
      );
      await assert.rejects(
        () =>
          prisma.approvalAction.create({
            data: {
              approvalInstanceId: linkedApproval.id,
              approvalStepId: currentApprovalStep!.id,
              action: 'APPROVE',
              actionByUserId: maker.id,
            },
          }),
        /CLIENT_INVOICE_MAKER_CHECKER_VIOLATION/,
      );
      await assert.rejects(
        () =>
          prisma.approvalAction.create({
            data: {
              approvalInstanceId: linkedApproval.id,
              approvalStepId: currentApprovalStep!.id,
              action: 'APPROVE',
              actionByUserId: outsider.id,
            },
          }),
        /CLIENT_INVOICE_APPROVAL_ROLE_DENIED/,
      );
      await assert.rejects(
        () =>
          prisma.approvalAction.create({
            data: {
              approvalInstanceId: linkedApproval.id,
              approvalStepId: currentApprovalStep!.id,
              action: 'APPROVE',
              actionByUserId: permissionDeniedUser.id,
            },
          }),
        /CLIENT_INVOICE_APPROVAL_PERMISSION_DENIED/,
      );
      await assert.rejects(
        () =>
          prisma.approvalAction.create({
            data: {
              approvalInstanceId: linkedApproval.id,
              approvalStepId: currentApprovalStep!.id,
              action: 'APPROVE',
              actionByUserId: scopeDeniedUser.id,
            },
          }),
        /CLIENT_INVOICE_APPROVAL_PROJECT_ACCESS_DENIED/,
      );

      const actorBindingDraft = await clientFinance.create(
        { auth: makerAuth },
        project.id,
        {
          customerId: customer.id,
          invoiceDate: new Date('2026-10-05T00:00:00.000Z'),
          dueDate: new Date('2026-10-31T00:00:00.000Z'),
          createKey: randomUUID(),
          lines: [{ description: 'Decision evidence binding', amount: new Decimal('8.00') }],
        },
      );
      const actorBindingSubmission = await clientFinance.submit(
        { auth: makerAuth },
        actorBindingDraft.id,
        clientWorkflow.workflowCode,
        randomUUID(),
      );
      const actorBindingInstance = await prisma.approvalInstance.findUniqueOrThrow({
        where: { id: actorBindingSubmission.approvalInstanceId! },
      });
      const actorBindingStep = await prisma.approvalStep.findFirstOrThrow({
        where: {
          approvalWorkflowId: actorBindingInstance.approvalWorkflowId,
          stepNo: actorBindingInstance.currentStepNo,
        },
      });
      const actorBindingAction = await prisma.approvalAction.create({
        data: {
          approvalInstanceId: actorBindingInstance.id,
          approvalStepId: actorBindingStep.id,
          action: 'APPROVE',
          actionByUserId: checker.id,
        },
      });
      await prisma.approvalInstance.update({
        where: { id: actorBindingInstance.id },
        data: { approvalState: 'APPROVED', completedAt: actorBindingAction.actionAt },
      });
      await assert.rejects(
        () =>
          prisma.clientInvoice.update({
            where: { id: actorBindingDraft.id },
            data: {
              state: 'APPROVED',
              approvedByUserId: outsider.id,
              approvedAt: actorBindingAction.actionAt,
              decidedAt: actorBindingAction.actionAt,
            },
          }),
        /CLIENT_INVOICE_APPROVAL_METADATA_EVIDENCE_MISMATCH/,
      );
      const forgedDecisionAt = new Date(actorBindingAction.actionAt.getTime() + 1000);
      await assert.rejects(
        () =>
          prisma.clientInvoice.update({
            where: { id: actorBindingDraft.id },
            data: {
              state: 'APPROVED',
              approvedByUserId: checker.id,
              approvedAt: forgedDecisionAt,
              decidedAt: forgedDecisionAt,
            },
          }),
        /CLIENT_INVOICE_APPROVAL_METADATA_EVIDENCE_MISMATCH/,
      );
      const evidenceBoundInvoice = await prisma.clientInvoice.update({
        where: { id: actorBindingDraft.id },
        data: {
          state: 'APPROVED',
          approvedByUserId: actorBindingAction.actionByUserId,
          approvedAt: actorBindingAction.actionAt,
          decidedAt: actorBindingAction.actionAt,
        },
      });
      assert.equal(evidenceBoundInvoice.approvedByUserId, checker.id);
      assert.equal(
        evidenceBoundInvoice.approvedAt?.getTime(),
        actorBindingAction.actionAt.getTime(),
      );

      const rejectionBindingDraft = await clientFinance.create(
        { auth: makerAuth },
        project.id,
        {
          customerId: customer.id,
          invoiceDate: new Date('2026-10-06T00:00:00.000Z'),
          dueDate: new Date('2026-10-31T00:00:00.000Z'),
          createKey: randomUUID(),
          lines: [{ description: 'Rejection reason evidence binding', amount: new Decimal('8.50') }],
        },
      );
      const rejectionBindingSubmission = await clientFinance.submit(
        { auth: makerAuth },
        rejectionBindingDraft.id,
        clientWorkflow.workflowCode,
        randomUUID(),
      );
      const rejectionBindingInstance = await prisma.approvalInstance.findUniqueOrThrow({
        where: { id: rejectionBindingSubmission.approvalInstanceId! },
      });
      const rejectionBindingStep = await prisma.approvalStep.findFirstOrThrow({
        where: {
          approvalWorkflowId: rejectionBindingInstance.approvalWorkflowId,
          stepNo: rejectionBindingInstance.currentStepNo,
        },
      });
      const retainedRejectionReason = 'Retained rejection evidence';
      const rejectionBindingAction = await prisma.approvalAction.create({
        data: {
          approvalInstanceId: rejectionBindingInstance.id,
          approvalStepId: rejectionBindingStep.id,
          action: 'REJECT',
          actionByUserId: checker.id,
          comment: retainedRejectionReason,
        },
      });
      await prisma.approvalInstance.update({
        where: { id: rejectionBindingInstance.id },
        data: {
          approvalState: 'REJECTED',
          completedAt: rejectionBindingAction.actionAt,
        },
      });
      await assert.rejects(
        () =>
          prisma.clientInvoice.update({
            where: { id: rejectionBindingDraft.id },
            data: {
              state: 'REJECTED',
              rejectedByUserId: rejectionBindingAction.actionByUserId,
              rejectedAt: rejectionBindingAction.actionAt,
              decidedAt: rejectionBindingAction.actionAt,
              rejectionReason: 'Forged rejection reason',
            },
          }),
        /CLIENT_INVOICE_REJECTION_METADATA_EVIDENCE_MISMATCH/,
      );
      const evidenceBoundRejectedInvoice = await prisma.clientInvoice.update({
        where: { id: rejectionBindingDraft.id },
        data: {
          state: 'REJECTED',
          rejectedByUserId: rejectionBindingAction.actionByUserId,
          rejectedAt: rejectionBindingAction.actionAt,
          decidedAt: rejectionBindingAction.actionAt,
          rejectionReason: retainedRejectionReason,
        },
      });
      assert.equal(evidenceBoundRejectedInvoice.rejectedByUserId, checker.id);
      assert.equal(evidenceBoundRejectedInvoice.rejectionReason, retainedRejectionReason);

      const multiDraft = await clientFinance.create(
        { auth: makerAuth },
        project.id,
        {
          customerId: customer.id,
          invoiceDate: new Date('2026-10-07T00:00:00.000Z'),
          dueDate: new Date('2026-10-31T00:00:00.000Z'),
          createKey: randomUUID(),
          lines: [{ description: 'Serialized multi-approver final action', amount: new Decimal('9.00') }],
        },
      );
      const multiSubmitted = await clientFinance.submit(
        { auth: makerAuth },
        multiDraft.id,
        multiApproverWorkflow.workflowCode,
        randomUUID(),
      );
      const multiInstance = await prisma.approvalInstance.findUniqueOrThrow({
        where: { id: multiSubmitted.approvalInstanceId! },
      });
      const multiStep = await prisma.approvalStep.findFirstOrThrow({
        where: {
          approvalWorkflowId: multiInstance.approvalWorkflowId,
          stepNo: multiInstance.currentStepNo,
        },
      });

      const earlierRetainedTimestamp = new Date('2026-10-07T09:00:00.000Z');
      const laterRetainedTimestamp = new Date('2026-10-07T10:00:00.000Z');
      let earlyTransactionStarted!: () => void;
      const earlyStarted = new Promise<void>((resolve) => {
        earlyTransactionStarted = resolve;
      });
      const earlyStartedLaterInsert = prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT now()`;
        earlyTransactionStarted();
        await tx.$queryRaw`SELECT 1::int AS "slept" FROM pg_sleep(0.25)`;
        return tx.approvalAction.create({
          data: {
            approvalInstanceId: multiInstance.id,
            approvalStepId: multiStep.id,
            action: 'APPROVE',
            actionByUserId: checker2.id,
            actionAt: earlierRetainedTimestamp,
          },
        });
      });
      await earlyStarted;
      const laterStartedEarlierInsert = prisma.$transaction(async (tx) =>
        tx.approvalAction.create({
          data: {
            approvalInstanceId: multiInstance.id,
            approvalStepId: multiStep.id,
            action: 'APPROVE',
            actionByUserId: checker.id,
            actionAt: laterRetainedTimestamp,
          },
        }),
      );
      const [serializedSecondAction, serializedFirstAction] = await Promise.all([
        earlyStartedLaterInsert,
        laterStartedEarlierInsert,
      ]);
      assert.ok(serializedFirstAction.clientInvoiceDecisionOrder);
      assert.ok(serializedSecondAction.clientInvoiceDecisionOrder);
      assert.ok(
        serializedSecondAction.clientInvoiceDecisionOrder! >
          serializedFirstAction.clientInvoiceDecisionOrder!,
        'Decision order must follow the Approval Instance lock serialization order.',
      );
      assert.ok(
        serializedSecondAction.actionAt.getTime() >=
          serializedFirstAction.actionAt.getTime(),
        'Retained action_at must follow the Approval Instance serialization order.',
      );
      assert.notEqual(
        serializedFirstAction.actionAt.getTime(),
        laterRetainedTimestamp.getTime(),
        'The database must replace caller-supplied action_at after acquiring the serialization lock.',
      );
      assert.notEqual(
        serializedSecondAction.actionAt.getTime(),
        earlierRetainedTimestamp.getTime(),
        'The final serialized action must receive its retained timestamp after lock acquisition.',
      );

      await prisma.approvalInstance.update({
        where: { id: multiInstance.id },
        data: { approvalState: 'APPROVED', completedAt: new Date() },
      });
      const multiApproved = await prisma.clientInvoice.update({
        where: { id: multiDraft.id },
        data: {
          state: 'APPROVED',
          approvedByUserId: serializedSecondAction.actionByUserId,
          approvedAt: serializedSecondAction.actionAt,
          decidedAt: serializedSecondAction.actionAt,
        },
      });
      assert.equal(multiApproved.approvedByUserId, checker2.id);
      assert.equal(
        multiApproved.approvedAt?.getTime(),
        serializedSecondAction.actionAt.getTime(),
      );
      const orderedApprovalHistory = await clientFinance.get(
        makerAuth,
        multiDraft.id,
      );
      assert.deepEqual(
        orderedApprovalHistory.approvalInstance?.actions.map((action) => action.id),
        [serializedFirstAction.id, serializedSecondAction.id],
        'Public Client Invoice approval history must follow serialized decision order even when millisecond action_at values tie.',
      );

      const supplierApprovalStep = await prisma.approvalStep.findFirstOrThrow({
        where: { approvalWorkflowId: supplierWorkflow.id, stepNo: 1 },
      });
      const unrelatedSupplier = await supplierFinance.createInvoice({ auth: makerAuth }, project.id, {
        supplierId: supplier.id, supplierReference: 'UNRELATED-' + suffix,
        invoiceDate: new Date('2026-10-02'), createKey: randomUUID(),
        lines: [{ description: 'Real unrelated approval source', amount: new Decimal('1') }],
      });
      const unrelatedSubmitted = await supplierFinance.submit({ auth: makerAuth }, unrelatedSupplier.id,
        supplierWorkflow.workflowCode, randomUUID());
      const unrelatedApprovalInstance = await prisma.approvalInstance.findUniqueOrThrow({
        where: { id: unrelatedSubmitted.approvalInstanceId! },
      });
      const unrelatedApprovalAction = await prisma.approvalAction.create({
        data: {
          approvalInstanceId: unrelatedApprovalInstance.id,
          approvalStepId: supplierApprovalStep.id,
          action: 'APPROVE',
          actionByUserId: checker.id,
        },
      });
      await assert.rejects(
        () =>
          prisma.approvalAction.update({
            where: { id: unrelatedApprovalAction.id },
            data: {
              approvalInstanceId: linkedApproval.id,
              approvalStepId: currentApprovalStep!.id,
            },
          }),
        /CLIENT_INVOICE_APPROVAL_ACTION_IMMUTABLE/,
      );

      const decisionRaceDraft = await clientFinance.create(
        { auth: makerAuth },
        project.id,
        {
          customerId: customer.id,
          invoiceDate: new Date('2026-10-06T00:00:00.000Z'),
          dueDate: new Date('2026-10-31T00:00:00.000Z'),
          createKey: randomUUID(),
          lines: [{ description: 'Approval decision serialization', amount: new Decimal('7.00') }],
        },
      );
      const decisionRaceSubmission = await clientFinance.submit(
        { auth: makerAuth },
        decisionRaceDraft.id,
        clientWorkflow.workflowCode,
        randomUUID(),
      );
      const decisionRaceInstance = await prisma.approvalInstance.findUniqueOrThrow({
        where: { id: decisionRaceSubmission.approvalInstanceId! },
      });
      const decisionRaceStep = await prisma.approvalStep.findFirstOrThrow({
        where: {
          approvalWorkflowId: decisionRaceInstance.approvalWorkflowId,
          stepNo: decisionRaceInstance.currentStepNo,
        },
      });
      const competingDecisions = await Promise.allSettled([
        prisma.approvalAction.create({
          data: {
            approvalInstanceId: decisionRaceInstance.id,
            approvalStepId: decisionRaceStep.id,
            action: 'APPROVE',
            actionByUserId: checker.id,
          },
        }),
        prisma.approvalAction.create({
          data: {
            approvalInstanceId: decisionRaceInstance.id,
            approvalStepId: decisionRaceStep.id,
            action: 'REJECT',
            actionByUserId: checker.id,
          },
        }),
      ]);
      assert.equal(
        competingDecisions.filter((result) => result.status === 'fulfilled').length,
        1,
        'Exactly one competing direct decision by the same user may commit.',
      );
      const rejectedCompetingDecision = competingDecisions.find(
        (result) => result.status === 'rejected',
      );
      assert.ok(
        rejectedCompetingDecision &&
          rejectedCompetingDecision.status === 'rejected' &&
          rejectedCompetingDecision.reason instanceof Error &&
          rejectedCompetingDecision.reason.message.includes(
            'CLIENT_INVOICE_APPROVAL_ACTION_DUPLICATE',
          ),
        'The serialized waiter must observe the committed decision and reject.',
      );

      const legitimateDecision = await clientFinance.approve(
        { auth: checkerAuth },
        lineSubmissionRaceDraft.id,
        randomUUID(),
        'Configured workflow decision',
      );
      assert.equal(legitimateDecision.state, 'APPROVED');
      assert.equal(
        legitimateDecision.approvalInstance?.approvalState,
        'APPROVED',
      );
    } finally {
      releaseSubmissionLock();
      interceptedClientFinance.lock = originalClientInvoiceLock;
    }

    const alternateCustomerDraft = await clientFinance.create(
      { auth: makerAuth },
      project.id,
      {
        customerId: otherCustomer.id,
        invoiceDate: new Date('2026-10-02T00:00:00.000Z'),
        createKey: randomUUID(),
        lines: [{ description: 'Alternate same-Company customer', amount: new Decimal('1.00') }],
      },
    );
    assert.equal(alternateCustomerDraft.customerId, otherCustomer.id);

    await assert.rejects(
      () =>
        clientFinance.create(
          { auth: makerAuth },
          project.id,
          {
            customerId: foreignCustomer.id,
            invoiceDate: new Date('2026-10-02T00:00:00.000Z'),
            createKey: randomUUID(),
            lines: [{ description: 'Cross-company customer', amount: new Decimal('1.00') }],
          },
        ),
      (error: unknown) => error instanceof UnprocessableEntityException,
    );

    const directInsertDecisionAt = new Date();
    await assert.rejects(
      () =>
        prisma.clientInvoice.create({
          data: {
            companyId: company.id,
            projectId: project.id,
            customerId: customer.id,
            clientInvoiceNumber: 'CI2610-999999',
            invoiceDate: new Date('2026-10-02T00:00:00.000Z'),
            currencyCode: company.baseCurrencyCode,
            state: 'APPROVED',
            createKey: randomUUID(),
            createPayloadHash: '1'.repeat(64),
            createdByUserId: maker.id,
            approvedByUserId: checker.id,
            approvedAt: directInsertDecisionAt,
            decidedAt: directInsertDecisionAt,
          },
        }),
      /CLIENT_INVOICE_INITIAL_STATE_INVALID/,
    );
    await assert.rejects(
      () =>
        prisma.clientInvoice.create({
          data: {
            companyId: company.id,
            projectId: project.id,
            customerId: customer.id,
            clientInvoiceNumber: 'CI2610-999998',
            invoiceDate: new Date('2026-10-02T00:00:00.000Z'),
            currencyCode: company.baseCurrencyCode,
            state: 'DRAFT',
            createKey: randomUUID(),
            createPayloadHash: '2'.repeat(64),
            createdByUserId: maker.id,
            approvedByUserId: checker.id,
          },
        }),
      /CLIENT_INVOICE_INITIAL_STATE_INVALID/,
    );

    await assert.rejects(
      () =>
        prisma.clientInvoice.create({
          data: {
            companyId: company.id,
            projectId: project.id,
            customerId: customer.id,
            clientInvoiceNumber: 'CI-BAD-' + suffix,
            invoiceDate: new Date('2026-10-02T00:00:00.000Z'),
            currencyCode: 'USD',
            createKey: randomUUID(),
            createPayloadHash: '0'.repeat(64),
            createdByUserId: maker.id,
          },
        }),
      /CLIENT_INVOICE_BASE_CURRENCY_REQUIRED/,
    );

    const createRaceKey = randomUUID();
    const createRaceInput = {
      customerId: customer.id,
      invoiceDate: new Date('2026-10-02T00:00:00.000Z'),
      createKey: createRaceKey,
      lines: [{ description: 'Idempotent create race', amount: new Decimal('2.00') }],
    };
    const [createRaceA, createRaceB] = await Promise.all([
      clientFinance.create({ auth: makerAuth }, project.id, createRaceInput),
      clientFinance.create({ auth: makerAuth }, project.id, createRaceInput),
    ]);
    assert.equal(createRaceA.id, createRaceB.id);
    const createReplay = await clientFinance.create({ auth: makerAuth }, project.id, createRaceInput);
    assert.deepEqual(
      { id: createReplay.id, key: createReplay.createKey, actor: createReplay.createdBy.id,
        companyId: createReplay.companyId, projectId: createReplay.projectId, customerId: createReplay.customerId },
      { id: createRaceA.id, key: createRaceKey, actor: maker.id,
        companyId: company.id, projectId: project.id, customerId: customer.id },
    );
    const creationReceipt = await clientFinance.creationReceipt(makerAuth, project.id, createRaceKey);
    assert.equal(creationReceipt?.id, createRaceA.id);
    assert.equal(creationReceipt?.createKey, createRaceKey);
    assert.equal(creationReceipt?.createdBy.id, maker.id);
    assert.equal(await clientFinance.creationReceipt(makerAuth, project.id, randomUUID()), null);
    assert.equal(await clientFinance.creationReceipt(checkerAuth, project.id, createRaceKey), null);
    await assert.rejects(() => clientFinance.creationReceipt(outsiderAuth, project.id, createRaceKey));
    assert.equal(await prisma.clientInvoice.count({
      where: { companyId: company.id, projectId: project.id, createKey: createRaceKey },
    }), 1);
    await assert.rejects(
      () => clientFinance.create({ auth: makerAuth }, project.id, { ...createRaceInput, customerId: otherCustomer.id }),
      ConflictException,
    );

    // Number allocation now participates in the caller's transaction. Simulate
    // a losing create transaction that has already allocated in a later month:
    // rollback must leave the Company-wide sequence period unchanged so a
    // legitimate earlier-period Client Invoice remains allocatable.
    const sequenceBeforeRollback = await prisma.numberSequence.findFirstOrThrow({
      where: { companyId: company.id, sequenceCode: 'CLIENT_INVOICE' },
      select: { nextValue: true, lastPeriodKey: true },
    });
    await assert.rejects(
      () =>
        prisma.$transaction(
          async (tx) => {
            await numbers.next(
              company.id,
              'CLIENT_INVOICE',
              new Date('2026-11-02T00:00:00.000Z'),
              tx,
            );
            throw new Error('ROLLBACK_CLIENT_INVOICE_SEQUENCE');
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
        ),
      /ROLLBACK_CLIENT_INVOICE_SEQUENCE/,
    );
    const sequenceAfterRollback = await prisma.numberSequence.findFirstOrThrow({
      where: { companyId: company.id, sequenceCode: 'CLIENT_INVOICE' },
      select: { nextValue: true, lastPeriodKey: true },
    });
    assert.deepEqual(
      sequenceAfterRollback,
      sequenceBeforeRollback,
      'A rolled-back Client Invoice create must not commit its sequence mutation.',
    );
    const postRollbackOctober = await clientFinance.create(
      { auth: makerAuth },
      project.id,
      {
        customerId: customer.id,
        invoiceDate: new Date('2026-10-25T00:00:00.000Z'),
        createKey: randomUUID(),
        lines: [{ description: 'Earlier period remains allocatable', amount: new Decimal('5.00') }],
      },
    );
    assert.match(postRollbackOctober.clientInvoiceNumber, /^CI2610-\d{3}$/);

    const edited = await clientFinance.addLine(
      { auth: makerAuth },
      draft.id,
      { description: 'Approved variation billing', amount: new Decimal('50.00') },
    );
    assert.equal(edited.totalAmount.toFixed(2), '175.50');
    const lineToEdit = edited.items[1]!;
    const editedLine = await clientFinance.updateLine(
      { auth: makerAuth },
      lineToEdit.id,
      { description: 'Variation billing' },
    );
    assert.equal(editedLine.items[1]!.description, 'Variation billing');

    const submitKey = randomUUID();
    const originalClientReview=await clientFinance.get(makerAuth,draft.id);
    const submitted = await clientFinance.submit(
      { auth: makerAuth },
      draft.id,
      clientWorkflow.workflowCode,
      submitKey,
      originalClientReview.reviewPin,
    );
    assert.equal(submitted.state, 'SUBMITTED');
    assert.notEqual(submitted.reviewPin,originalClientReview.reviewPin);
    const submittedReplay = await clientFinance.submit(
      { auth: makerAuth },
      draft.id,
      clientWorkflow.workflowCode,
      submitKey,
      originalClientReview.reviewPin,
    );
    assert.equal(submittedReplay.state, 'SUBMITTED');
    assert.equal(submittedReplay.reviewPin,submitted.reviewPin);

    await assert.rejects(
      () => clientFinance.addLine(
        { auth: makerAuth },
        draft.id,
        { description: 'Late mutation', amount: new Decimal('1.00') },
      ),
      (error: unknown) => error instanceof ConflictException,
    );
    await assert.rejects(
      () => clientFinance.approve(
        { auth: auth(company.id, maker.id, [role.roleCode]) },
        draft.id,
        randomUUID(),
      ),
      (error: unknown) => error instanceof ForbiddenException,
    );
    await assert.rejects(
      () => clientFinance.approve(
        { auth: sysAdminAuth },
        draft.id,
        randomUUID(),
      ),
      (error: unknown) => error instanceof ForbiddenException,
    );

    const approveKey = randomUUID();
    const approved = await clientFinance.approve(
      { auth: checkerAuth },
      draft.id,
      approveKey,
      'Approved client billing',
      submitted.reviewPin,
    );
    assert.equal(approved.state, 'APPROVED');
    assert.equal(approved.approvalInstance?.approvalState, 'APPROVED');
    assert.doesNotThrow(
      () => JSON.stringify(approved),
      'Client Invoice approval responses must not expose internal BigInt decision-order fields.',
    );
    const retainedApprovedAction = await prisma.approvalAction.findFirstOrThrow({
      where: {
        approvalInstanceId: approved.approvalInstanceId!,
        action: 'APPROVE',
        actionByUserId: checker.id,
      },
      orderBy: [{ actionAt: 'desc' }, { id: 'desc' }],
    });
    assert.equal(approved.approvedByUserId, retainedApprovedAction.actionByUserId);
    assert.equal(approved.approvedAt?.getTime(), retainedApprovedAction.actionAt.getTime());
    assert.equal(approved.decidedAt?.getTime(), retainedApprovedAction.actionAt.getTime());
    const approvedReplay = await clientFinance.approve(
      { auth: checkerAuth },
      draft.id,
      approveKey,
      'Approved client billing',
      submitted.reviewPin,
    );
    assert.equal(approvedReplay.state, 'APPROVED');
    const currentClientReview=await clientFinance.get(makerAuth,draft.id);
    assert.equal(approvedReplay.reviewPin,currentClientReview.reviewPin);
    assert.equal(approved.reviewPin,currentClientReview.reviewPin);
    const recoveredClientSubmit=await clientFinance.submit({auth:makerAuth},draft.id,clientWorkflow.workflowCode,submitKey,originalClientReview.reviewPin);
    assert.equal(recoveredClientSubmit.state,'APPROVED');
    assert.equal(recoveredClientSubmit.approvalInstanceId,approved.approvalInstanceId);
    assert.equal(recoveredClientSubmit.reviewPin,currentClientReview.reviewPin);
    await assert.rejects(()=>clientFinance.submit({auth:makerAuth},draft.id,clientWorkflow.workflowCode,submitKey,currentClientReview.reviewPin),e=>e instanceof ConflictException);
    await assert.rejects(()=>clientFinance.approve({auth:checkerAuth},draft.id,approveKey,'Different comment',submitted.reviewPin),e=>e instanceof ConflictException);
    await assert.rejects(()=>clientFinance.submit({auth:outsiderAuth},draft.id,clientWorkflow.workflowCode,submitKey,originalClientReview.reviewPin),e=>e instanceof ForbiddenException);
    assert.equal(await prisma.auditLog.count({where:{entityId:draft.id,action:'SUBMIT'}}),1);
    assert.equal(await prisma.auditLog.count({where:{entityId:draft.id,action:'APPROVE'}}),1);
    assert.equal(await prisma.financeActionReplay.count({where:{companyId:company.id,actionKey:{in:[submitKey,approveKey]}}}),2);

    await assert.rejects(
      () => prisma.$executeRawUnsafe(
        'UPDATE "client_invoices" SET "invoice_date" = $1::date WHERE "id" = $2::uuid',
        '2026-10-03',
        draft.id,
      ),
      /CLIENT_INVOICE_HISTORY_IMMUTABLE/,
    );
    await assert.rejects(
      () => prisma.$executeRawUnsafe(
        'UPDATE "client_invoices" SET "approval_instance_id" = NULL WHERE "id" = $1::uuid',
        draft.id,
      ),
      /CLIENT_INVOICE_HISTORY_IMMUTABLE/,
    );
    await assert.rejects(
      () => prisma.$executeRawUnsafe(
        'UPDATE "client_invoices" SET "approved_by_user_id" = $1::uuid WHERE "id" = $2::uuid',
        maker.id,
        draft.id,
      ),
      /CLIENT_INVOICE_HISTORY_IMMUTABLE/,
    );
    await assert.rejects(
      () => prisma.$executeRawUnsafe(
        'DELETE FROM "client_invoices" WHERE "id" = $1::uuid',
        draft.id,
      ),
      /CLIENT_INVOICE_HISTORY_IMMUTABLE/,
    );
    await assert.rejects(
      () => prisma.$executeRawUnsafe(
        'UPDATE "client_invoice_items" SET "client_invoice_id" = $1::uuid WHERE "id" = $2::uuid',
        alternateCustomerDraft.id,
        draft.items[0]!.id,
      ),
      /CLIENT_INVOICE_HISTORY_IMMUTABLE/,
    );
    await assert.rejects(
      () => clientFinance.get(outsiderAuth, draft.id),
      (error: unknown) => error instanceof ForbiddenException,
    );

    const ar = await clientFinance.accountsReceivable(makerAuth, project.id);
    const arRow = ar.find((row) => row.id === draft.id);
    assert.ok(arRow);
    assert.equal(arRow.allocatedAmount.toFixed(2), '0.00');
    assert.equal(arRow.outstandingAmount.toFixed(2), '175.50');
    await assert.rejects(
      () => clientFinance.accountsReceivable(outsiderAuth, project.id),
      (error: unknown) => error instanceof ForbiddenException,
    );

    const supplierDraft = await supplierFinance.createInvoice(
      { auth: makerAuth },
      project.id,
      {
        supplierId: supplier.id,
        supplierReference: 'FINB-SUP-' + suffix,
        invoiceDate: new Date('2026-10-02T00:00:00.000Z'),
        dueDate: new Date('2026-10-30T00:00:00.000Z'),
        createKey: randomUUID(),
        lines: [{ description: 'Supplier billing', amount: new Decimal('80.00') }],
      },
    );
    await supplierFinance.submit(
      { auth: makerAuth },
      supplierDraft.id,
      supplierWorkflow.workflowCode,
      randomUUID(),
    );
    await supplierFinance.approve(
      { auth: checkerAuth },
      supplierDraft.id,
      randomUUID(),
      'Approved AP source',
    );
    const ap = await supplierFinance.accountsPayable(makerAuth, project.id);
    const apRow = ap.find((row) => row.id === supplierDraft.id);
    assert.ok(apRow);
    assert.equal(apRow.allocatedAmount.toFixed(2), '0.00');
    assert.equal(apRow.outstandingAmount.toFixed(2), '80.00');
    await assert.rejects(
      () => supplierFinance.accountsPayable(outsiderAuth, project.id),
      (error: unknown) => error instanceof ForbiddenException,
    );

    const concurrentDraft = await clientFinance.create(
      { auth: makerAuth },
      project.id,
      {
        customerId: customer.id,
        invoiceDate: new Date('2026-10-02T00:00:00.000Z'),
        createKey: randomUUID(),
        lines: [{ description: 'Concurrent billing', amount: new Decimal('20.00') }],
      },
    );
    const concurrentSubmitted = await clientFinance.submit(
      { auth: makerAuth },
      concurrentDraft.id,
      clientWorkflow.workflowCode,
      randomUUID(),
    );
    const decisions = await Promise.allSettled([
      clientFinance.approve(
        { auth: checkerAuth },
        concurrentDraft.id,
        randomUUID(),
        'Concurrent A',
      ),
      clientFinance.approve(
        { auth: checkerAuth },
        concurrentDraft.id,
        randomUUID(),
        'Concurrent B',
      ),
    ]);
    assert.equal(decisions.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(decisions.filter((result) => result.status === 'rejected').length, 1);
    assert.equal(
      await prisma.approvalAction.count({
        where: { approvalInstanceId: concurrentSubmitted.approvalInstanceId! },
      }),
      1,
    );

    await prisma.project.update({
      where: { id: project.id },
      data: { isActive: false },
    });
    const activeClientProjects = await clientFinance.projects(makerAuth);
    assert.equal(
      activeClientProjects.some((item) => item.id === project.id),
      false,
      'Archived Projects must remain unavailable for new Client Invoice setup.',
    );
    const arProjectsAfterArchive = await clientFinance.balanceProjects(makerAuth);
    const archivedArProject = arProjectsAfterArchive.find(
      (item) => item.id === project.id,
    );
    assert.ok(archivedArProject);
    assert.equal(archivedArProject.isActive, false);
    const apProjectsAfterArchive = await supplierFinance.balanceProjects(makerAuth);
    const archivedApProject = apProjectsAfterArchive.find(
      (item) => item.id === project.id,
    );
    assert.ok(archivedApProject);
    assert.equal(archivedApProject.isActive, false);
    const archivedAr = await clientFinance.accountsReceivable(
      makerAuth,
      project.id,
    );
    assert.ok(
      archivedAr.some((row) => row.id === draft.id),
      'Approved receivables must remain visible after Project archival.',
    );
    const archivedAp = await supplierFinance.accountsPayable(
      makerAuth,
      project.id,
    );
    assert.ok(
      archivedAp.some((row) => row.id === supplierDraft.id),
      'Approved payables must remain visible after Project archival.',
    );

    const auditRows = await prisma.auditLog.findMany({
      where: {
        companyId: company.id,
        entityType: 'CLIENT_INVOICE',
        entityId: draft.id,
      },
    });
    assert.ok(auditRows.some((row) => row.action === 'CREATE_DRAFT'));
    assert.ok(auditRows.some((row) => row.action === 'ADD_LINE'));
    assert.ok(auditRows.some((row) => row.action === 'SUBMIT'));
    assert.ok(auditRows.some((row) => row.action === 'APPROVE'));
  } finally {
    await prisma.$disconnect();
  }
});


test('V0.6-C routes retain explicit Payment permissions', () => {
  const routes = [
    ['projects', ['finance.payment.view']],
    ['workflows', ['finance.payment.view', 'finance.payment.submit']],
    ['options', ['finance.payment.view']],
    ['list', ['finance.payment.view']],
    ['get', ['finance.payment.view']],
    ['create', ['finance.payment.view', 'finance.payment.create']],
    ['createAllocated', ['finance.payment.view', 'finance.payment.create', 'finance.payment.edit']],
    ['createAllocatedSplit', ['finance.payment.view', 'finance.payment.create', 'finance.payment.edit']],
    ['update', ['finance.payment.view', 'finance.payment.edit']],
    ['addAllocation', ['finance.payment.view', 'finance.payment.edit']],
    ['removeAllocation', ['finance.payment.view', 'finance.payment.edit']],
    ['replaceAllocation', ['finance.payment.view', 'finance.payment.edit']],
    ['submit', ['finance.payment.view', 'finance.payment.submit']],
    ['submitRun', ['finance.payment.view', 'finance.payment.submit']],
    ['recentRuns', ['finance.payment.view']],
    ['unappliedCustomerReceipts', ['finance.ar.view', 'finance.payment.view']],
    ['exportUnappliedCustomerReceipts', ['finance.ar.view', 'finance.payment.view']],
    ['supplierEvidence', ['finance.ap.view','finance.payment.view']],
    ['approve', ['finance.payment.view', 'finance.payment.approve']],
    ['reject', ['finance.payment.view', 'finance.payment.reject']],
    ['cancel', ['finance.payment.view', 'finance.payment.cancel']],
  ] as const;
  for (const [method, permissions] of routes) {
    assert.deepEqual(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        PaymentController.prototype[method],
      ),
      permissions,
    );
  }
});

test('V0.6-C Payments preserve Project scope, settlement ceilings, idempotency and cancellation history', async () => {
  const prisma = new PrismaService();
  await prisma.$connect();

  try {
    const suffix = randomUUID().slice(0, 8);
    const Decimal = Prisma.Decimal;
    const company = await prisma.company.create({
      data: {
        companyCode: 'FINC-' + suffix,
        companyName: 'Finance C Test ' + suffix,
        baseCurrencyCode: 'THB',
      },
    });
    const customer = await prisma.customer.create({
      data: {
        companyId: company.id,
        customerCode: 'FINC-C-' + suffix,
        customerName: 'Finance C Customer',
      },
    });
    const supplier = await prisma.supplier.create({
      data: {
        companyId: company.id,
        supplierCode: 'FINC-S-' + suffix,
        supplierName: 'Finance C Supplier',
      },
    });
    const makerEmployee = await prisma.employee.create({
      data: {
        companyId: company.id,
        employeeCode: 'FINC-M-' + suffix,
        employeeName: 'Finance C Maker',
      },
    });
    const checkerEmployee = await prisma.employee.create({
      data: {
        companyId: company.id,
        employeeCode: 'FINC-CHECK-' + suffix,
        employeeName: 'Finance C Checker',
      },
    });
    const outsiderEmployee = await prisma.employee.create({
      data: {
        companyId: company.id,
        employeeCode: 'FINC-OUT-' + suffix,
        employeeName: 'Finance C Outsider',
      },
    });
    const maker = await prisma.user.create({
      data: {
        companyId: company.id,
        employeeId: makerEmployee.id,
        email: 'finc-maker-' + suffix + '@example.com',
        displayName: 'Finance C Maker',
        passwordHash: 'x',
      },
    });
    const checker = await prisma.user.create({
      data: {
        companyId: company.id,
        employeeId: checkerEmployee.id,
        email: 'finc-checker-' + suffix + '@example.com',
        displayName: 'Finance C Checker',
        passwordHash: 'x',
      },
    });
    const outsider = await prisma.user.create({
      data: {
        companyId: company.id,
        employeeId: outsiderEmployee.id,
        email: 'finc-outsider-' + suffix + '@example.com',
        displayName: 'Finance C Outsider',
        passwordHash: 'x',
      },
    });
    const project = await prisma.project.create({
      data: {
        companyId: company.id,
        projectCode: 'FINC-P-' + suffix,
        projectName: 'Finance C Project',
        customerId: customer.id,
        contractValue: '1000000',
        plannedStartDate: new Date('2026-10-01T00:00:00.000Z'),
        plannedCompletionDate: new Date('2027-12-31T00:00:00.000Z'),
      },
    });
    const otherProject = await prisma.project.create({
      data: {
        companyId: company.id,
        projectCode: 'FINC-X-' + suffix,
        projectName: 'Finance C Other Project',
        customerId: customer.id,
        contractValue: '500000',
        plannedStartDate: new Date('2026-10-01T00:00:00.000Z'),
        plannedCompletionDate: new Date('2027-12-31T00:00:00.000Z'),
      },
    });
    await prisma.projectMember.createMany({
      data: [
        {
          projectId: project.id,
          employeeId: makerEmployee.id,
          projectRole: 'Finance Maker',
        },
        {
          projectId: project.id,
          employeeId: checkerEmployee.id,
          projectRole: 'Finance Checker',
        },
      ],
    });

    const role = await prisma.role.create({
      data: {
        companyId: company.id,
        roleCode: 'FINC_APPROVER_' + suffix,
        roleName: 'Finance C Approver',
      },
    });
    const permissions = await prisma.permission.findMany({
      where: {
        permissionCode: {
          in: [
            'finance.supplier_invoice.view',
            'finance.supplier_invoice.approve',
            'finance.supplier_invoice.reject',
            'finance.client_invoice.view',
            'finance.client_invoice.approve',
            'finance.client_invoice.reject',
            'finance.payment.view',
            'finance.payment.approve',
            'finance.payment.reject',
          ],
        },
      },
      select: { id: true },
    });
    assert.equal(permissions.length, 9);
    await prisma.rolePermission.createMany({
      data: permissions.map((permission) => ({
        roleId: role.id,
        permissionId: permission.id,
      })),
    });
    await prisma.userRole.create({
      data: { companyId: company.id, userId: checker.id, roleId: role.id },
    });

    const makerRole = await prisma.role.create({
      data: {
        companyId: company.id,
        roleCode: 'FINC_MAKER_' + suffix,
        roleName: 'Finance C Maker',
      },
    });
    const makerPermissions = await prisma.permission.findMany({
      where: {
        permissionCode: {
          in: [
            'finance.ap.view',
            'finance.ar.view',
            'finance.payment.view',
            'finance.payment.create',
            'finance.payment.edit',
            'finance.payment.submit',
            'finance.payment.cancel',
          ],
        },
      },
      select: { id: true },
    });
    assert.equal(makerPermissions.length, 7);
    await prisma.rolePermission.createMany({
      data: makerPermissions.map((permission) => ({
        roleId: makerRole.id,
        permissionId: permission.id,
      })),
    });
    await prisma.userRole.create({
      data: {
        companyId: company.id,
        userId: maker.id,
        roleId: makerRole.id,
      },
    });

    const supplierWorkflow = await prisma.approvalWorkflow.create({
      data: {
        companyId: company.id,
        workflowCode: 'FINC_SI_' + suffix,
        entityType: 'SUPPLIER_INVOICE',
        workflowName: 'Finance C Supplier Invoice',
        steps: {
          create: {
            stepNo: 1,
            stepName: 'Finance Checker',
            requiredApprovals: 1,
            stepRoles: { create: { roleId: role.id } },
          },
        },
      },
    });
    const clientWorkflow = await prisma.approvalWorkflow.create({
      data: {
        companyId: company.id,
        workflowCode: 'FINC_CI_' + suffix,
        entityType: 'CLIENT_INVOICE',
        workflowName: 'Finance C Client Invoice',
        steps: {
          create: {
            stepNo: 1,
            stepName: 'Finance Checker',
            requiredApprovals: 1,
            stepRoles: { create: { roleId: role.id } },
          },
        },
      },
    });
    const paymentWorkflow = await prisma.approvalWorkflow.create({
      data: {
        companyId: company.id,
        workflowCode: 'FINC_PAY_' + suffix,
        entityType: 'PAYMENT',
        workflowName: 'Finance C Payment',
        steps: {
          create: {
            stepNo: 1,
            stepName: 'Finance Checker',
            requiredApprovals: 1,
            stepRoles: { create: { roleId: role.id } },
          },
        },
      },
    });

    const access = new ProjectAccessService(
      prisma,
      new ProjectScopeService(new AuthorizationService()),
    );
    const approvals = new ApprovalService(prisma);
    const audit = new AuditService(prisma);
    const numbers = new NumberSequenceService(prisma);
    const supplierFinance = new FinanceService(
      prisma,
      access,
      approvals,
      audit,
      numbers,
    );
    const clientFinance = new ClientInvoiceService(
      prisma,
      access,
      approvals,
      audit,
      numbers,
    );
    const payments = new PaymentService(
      prisma,
      access,
      approvals,
      audit,
      numbers,
    );
    const sessions = new SessionService(prisma);
    const makerAuth: AuthenticatedUserContext = (await sessions.resolve((await sessions.create(maker)).sessionToken))!;
    assert.ok(makerAuth);
    const makerApproverAuth = auth(
      company.id,
      maker.id,
      [role.roleCode],
      [],
    );
    const checkerAuth = auth(
      company.id,
      checker.id,
      [role.roleCode],
      [],
    );
    const outsiderRole = await prisma.role.create({ data: { companyId: company.id, roleCode: 'FINC_OUTSIDER_' + suffix, roleName: 'Finance C Outsider' } });
    const outsiderPaymentRights = await prisma.permission.findMany({ where: { permissionCode: { in: ['finance.payment.view', 'finance.payment.create'] } } });
    assert.equal(outsiderPaymentRights.length, 2);
    await prisma.rolePermission.createMany({ data: outsiderPaymentRights.map(permission => ({ roleId: outsiderRole.id, permissionId: permission.id })) });
    await prisma.userRole.create({ data: { companyId: company.id, userId: outsider.id, roleId: outsiderRole.id } });
    const outsiderAuth: AuthenticatedUserContext = (await sessions.resolve((await sessions.create(outsider)).sessionToken))!;
    assert.ok(outsiderAuth);
    const sysAdminAuth = auth(company.id, outsider.id, ['SYS_ADMIN'], []);

    const supplierDraft = await supplierFinance.createInvoice(
      { auth: makerAuth },
      project.id,
      {
        supplierId: supplier.id,
        supplierReference: '=FINC-SUP-' + suffix,
        invoiceDate: new Date('2026-10-02T00:00:00.000Z'),
        createKey: randomUUID(),
        lines: [
          {
            description: 'Stage C supplier liability',
            amount: new Decimal('100.00'),
          },
        ],
      },
    );
    await supplierFinance.submit(
      { auth: makerAuth },
      supplierDraft.id,
      supplierWorkflow.workflowCode,
      randomUUID(),
    );
    const supplierApproved = await supplierFinance.approve(
      { auth: checkerAuth },
      supplierDraft.id,
      randomUUID(),
      'Approved for Payment test',
    );
    assert.equal(supplierApproved.state, 'APPROVED');
    const [legacyTarget] = await prisma.$queryRaw<Array<{allowed:boolean; foreignProject:boolean; missing:boolean}>>`
      SELECT public.xp_finance_invoice_legacy_allowed(${supplierApproved.id}::uuid,${company.id}::uuid,${project.id}::uuid,${supplier.id}::uuid) AS allowed,
        public.xp_finance_invoice_legacy_allowed(${supplierApproved.id}::uuid,${company.id}::uuid,${randomUUID()}::uuid,${supplier.id}::uuid) AS "foreignProject",
        public.xp_finance_invoice_legacy_allowed(${randomUUID()}::uuid,${company.id}::uuid,${project.id}::uuid,${supplier.id}::uuid) AS missing
    `;
    assert.deepEqual(legacyTarget,{allowed:true,foreignProject:false,missing:false});
    const paymentOptions=await payments.options(makerAuth,project.id);
    assert.ok(paymentOptions.supplierInvoices.some(i=>i.id===supplierApproved.id));
    const clientDraft = await clientFinance.create(
      { auth: makerAuth },
      project.id,
      {
        customerId: customer.id,
        invoiceDate: new Date('2026-10-02T00:00:00.000Z'),
        createKey: randomUUID(),
        lines: [
          {
            description: 'Stage C receivable',
            amount: new Decimal('150.00'),
          },
        ],
      },
    );
    await clientFinance.submit(
      { auth: makerAuth },
      clientDraft.id,
      clientWorkflow.workflowCode,
      randomUUID(),
    );
    const clientApproved = await clientFinance.approve(
      { auth: checkerAuth },
      clientDraft.id,
      randomUUID(),
      'Approved for receipt test',
    );
    assert.equal(clientApproved.state, 'APPROVED');

    const createKey = randomUUID();
    const outboundInput = {
      direction: 'OUTBOUND' as const,
      paymentDate: new Date('2026-10-03T00:00:00.000Z'),
      supplierId: supplier.id,
      amount: new Decimal('60.00'),
      reference: 'Supplier settlement',
      createKey,
    };
    const outbound = await payments.create(
      { auth: makerAuth },
      project.id,
      outboundInput,
    );
    assert.match(outbound.paymentNumber, /^PAY2610-\d{3}$/);
    const outboundReplay = await payments.create(
      { auth: makerAuth },
      project.id,
      outboundInput,
    );
    assert.equal(outboundReplay.id, outbound.id);

    await assert.rejects(
      () =>
        payments.create(
          { auth: makerAuth },
          project.id,
          { ...outboundInput, amount: new Decimal('61.00') },
        ),
      (error: unknown) => error instanceof ConflictException,
    );
    await assert.rejects(
      () =>
        payments.create(
          { auth: outsiderAuth },
          project.id,
          {
            ...outboundInput,
            createKey: randomUUID(),
          },
        ),
      (error: unknown) => error instanceof ForbiddenException,
    );
    await assert.rejects(
      () =>
        payments.create(
          { auth: makerAuth },
          otherProject.id,
          {
            ...outboundInput,
            createKey: randomUUID(),
          },
        ),
      (error: unknown) => error instanceof ForbiddenException,
    );

    await prisma.projectMember.createMany({
      data: [
        {
          projectId: otherProject.id,
          employeeId: makerEmployee.id,
          projectRole: 'Cross Project Finance Maker',
        },
        {
          projectId: otherProject.id,
          employeeId: checkerEmployee.id,
          projectRole: 'Cross Project Finance Checker',
        },
      ],
    });
    const crossProjectClientDraft = await clientFinance.create(
      { auth: makerAuth },
      otherProject.id,
      {
        customerId: customer.id,
        invoiceDate: new Date('2026-10-02T00:00:00.000Z'),
        createKey: randomUUID(),
        lines: [
          {
            description: 'Cross Project allocation target',
            amount: new Decimal('20.00'),
          },
        ],
      },
    );
    await clientFinance.submit(
      { auth: makerAuth },
      crossProjectClientDraft.id,
      clientWorkflow.workflowCode,
      randomUUID(),
    );
    const crossProjectClientApproved = await clientFinance.approve(
      { auth: checkerAuth },
      crossProjectClientDraft.id,
      randomUUID(),
      'Approve cross-Project rejection probe.',
    );
    const crossProjectProbe = await payments.create(
      { auth: makerAuth },
      project.id,
      {
        direction: 'INBOUND',
        paymentDate: new Date('2026-10-03T00:00:00.000Z'),
        customerId: customer.id,
        amount: new Decimal('5.00'),
        reference: 'Cross Project allocation probe',
        createKey: randomUUID(),
      },
    );
    await assert.rejects(
      () =>
        payments.addAllocation(
          { auth: makerAuth },
          crossProjectProbe.id,
          {
            targetType: 'CLIENT_INVOICE',
            targetId: crossProjectClientApproved.id,
            amount: new Decimal('1.00'),
            actionKey: randomUUID(),
          },
        ),
      (error: unknown) => error instanceof UnprocessableEntityException,
    );
    await assert.rejects(
      () =>
        prisma.clientReceiptAllocation.create({
          data: {
            paymentId: crossProjectProbe.id,
            clientInvoiceId: crossProjectClientApproved.id,
            allocatedAmount: new Decimal('1.00'),
          },
        }),
      /PAYMENT_CLIENT_TARGET_INVALID/,
    );

    await prisma.projectMember.create({
      data: {
        projectId: project.id,
        employeeId: outsiderEmployee.id,
        projectRole: 'Technical Administrator',
      },
    });

    const competing = await payments.create(
      { auth: makerAuth },
      project.id,
      {
        ...outboundInput,
        createKey: randomUUID(),
      },
    );
    const concurrent = await Promise.allSettled([
      payments.addAllocation(
        { auth: makerAuth },
        outbound.id,
        {
          targetType: 'SUPPLIER_INVOICE',
          targetId: supplierApproved.id,
          amount: new Decimal('60.00'),
          actionKey: randomUUID(),
        },
      ),
      payments.addAllocation(
        { auth: makerAuth },
        competing.id,
        {
          targetType: 'SUPPLIER_INVOICE',
          targetId: supplierApproved.id,
          amount: new Decimal('60.00'),
          actionKey: randomUUID(),
        },
      ),
    ]);
    assert.equal(
      concurrent.filter((result) => result.status === 'fulfilled').length,
      1,
      'Concurrent Draft allocations must serialize against target outstanding.',
    );
    assert.equal(
      concurrent.filter((result) => result.status === 'rejected').length,
      1,
    );
    const winningPayment =
      concurrent[0]!.status === 'fulfilled' ? outbound : competing;
    const losingPayment =
      concurrent[0]!.status === 'fulfilled' ? competing : outbound;

    // A fresh key for an already reserved target is a business conflict, not
    // an implicit adjustment or database constraint error. No replay or audit
    // receipt may survive the rejected transaction.
    const duplicateAllocationKey = randomUUID();
    const auditBeforeDuplicate = await prisma.auditLog.count({
      where: { companyId: company.id, entityType: 'PAYMENT', entityId: winningPayment.id, action: 'ADD_ALLOCATION' },
    });
    await assert.rejects(
      () => payments.addAllocation({ auth: makerAuth }, winningPayment.id, {
        targetType: 'SUPPLIER_INVOICE',
        targetId: supplierApproved.id,
        amount: new Decimal('1.00'),
        actionKey: duplicateAllocationKey,
      }),
      (error: unknown) => error instanceof ConflictException &&
        (error.getResponse() as {code?:string}).code === 'PAYMENT_ALLOCATION_ALREADY_EXISTS',
    );
    const retainedAllocations = await prisma.supplierPaymentAllocation.findMany({
      where: { paymentId: winningPayment.id, supplierInvoiceId: supplierApproved.id },
    });
    assert.equal(retainedAllocations.length, 1);
    assert.equal(retainedAllocations[0]!.allocatedAmount.toFixed(2), '60.00');
    assert.equal(await prisma.financeActionReplay.count({
      where: { companyId: company.id, userId: maker.id, actionKey: duplicateAllocationKey },
    }), 0);
    assert.equal(await prisma.auditLog.count({
      where: { companyId: company.id, entityType: 'PAYMENT', entityId: winningPayment.id, action: 'ADD_ALLOCATION' },
    }), auditBeforeDuplicate);

    // Supplier corrections must preserve the committed allocation when a
    // failure occurs after replacement insertion but before audit completion.
    const supplierOriginal=retainedAllocations[0]!;
    const failedAuditKey=randomUUID();
    const originalAuditRecord=audit.record.bind(audit);
    audit.record=async(...args:Parameters<typeof originalAuditRecord>)=>{
      if(args[0].entityId===winningPayment.id&&args[0].action==='REPLACE_ALLOCATION')
        throw Error('Synthetic allocation audit failure');
      return originalAuditRecord(...args);
    };
    try {
      await assert.rejects(()=>payments.replaceAllocation({auth:makerAuth},winningPayment.id,
        'SUPPLIER_INVOICE',supplierOriginal.id,new Decimal('55.00'),failedAuditKey),/Synthetic allocation audit failure/);
    } finally { audit.record=originalAuditRecord; }
    assert.deepEqual((await prisma.supplierPaymentAllocation.findMany({where:{paymentId:winningPayment.id}}))
      .map(row=>[row.id,row.allocatedAmount.toFixed(2)]),[[supplierOriginal.id,'60.00']]);
    assert.equal(await prisma.financeActionReplay.count({where:{companyId:company.id,userId:maker.id,actionKey:failedAuditKey}}),0);
    const supplierCorrection=await payments.replaceAllocation({auth:makerAuth},winningPayment.id,
      'SUPPLIER_INVOICE',supplierOriginal.id,new Decimal('55.00'),failedAuditKey);
    assert.equal(supplierCorrection.supplierAllocations.length,1);
    assert.equal(supplierCorrection.supplierAllocations[0]!.allocatedAmount.toFixed(2),'55.00');
    const supplierRestored=await payments.replaceAllocation({auth:makerAuth},winningPayment.id,
      'SUPPLIER_INVOICE',supplierCorrection.supplierAllocations[0]!.id,new Decimal('60.00'),randomUUID());
    assert.equal(supplierRestored.supplierAllocations[0]!.allocatedAmount.toFixed(2),'60.00');

    const apBeforeApproval = await supplierFinance.accountsPayable(
      makerAuth,
      project.id,
    );
    const apBeforeRow = apBeforeApproval.find(
      (row) => row.id === supplierApproved.id,
    );
    assert.ok(apBeforeRow);
    assert.equal(apBeforeRow.allocatedAmount.toFixed(2), '0.00');

    await assert.rejects(
      () =>
        prisma.payment.create({
          data: {
            companyId: company.id,
            projectId: project.id,
            paymentNumber: 'PAY2610-998',
            paymentDirection: 'INBOUND',
            paymentDate: new Date('2026-10-03T00:00:00.000Z'),
            customerId: customer.id,
            amount: new Decimal('1.00'),
            currencyCode: company.baseCurrencyCode,
            state: 'APPROVED',
            createKey: randomUUID(),
            createPayloadHash: '0'.repeat(64),
            createdByUserId: maker.id,
            approvedByUserId: checker.id,
            approvedAt: new Date(),
            decidedAt: new Date(),
          },
        }),
      /PAYMENT_INITIAL_STATE_INVALID/,
    );

    await payments.submit(
      { auth: makerAuth },
      winningPayment.id,
      paymentWorkflow.workflowCode,
      randomUUID(),
    );

    const submittedPayment = await prisma.payment.findUniqueOrThrow({
      where: { id: winningPayment.id },
      select: { approvalInstanceId: true },
    });
    assert.ok(submittedPayment.approvalInstanceId);
    await assert.rejects(
      () =>
        prisma.payment.update({
          where: { id: winningPayment.id },
          data: {
            state: 'APPROVED',
            approvedByUserId: checker.id,
            approvedAt: new Date(),
            decidedAt: new Date(),
          },
        }),
      /PAYMENT_APPROVAL_STATE_MISMATCH/,
    );
    await assert.rejects(
      () =>
        prisma.approvalInstance.update({
          where: { id: submittedPayment.approvalInstanceId! },
          data: {
            approvalState: 'APPROVED',
            completedAt: new Date(),
          },
        }),
      /PAYMENT_APPROVAL_EVIDENCE_INVALID/,
    );
    const paymentApprovalInstance =
      await prisma.approvalInstance.findUniqueOrThrow({
        where: { id: submittedPayment.approvalInstanceId! },
        select: { approvalWorkflowId: true, currentStepNo: true },
      });
    const paymentApprovalStep = await prisma.approvalStep.findFirstOrThrow({
      where: {
        approvalWorkflowId: paymentApprovalInstance.approvalWorkflowId,
        stepNo: paymentApprovalInstance.currentStepNo,
      },
      select: { id: true },
    });
    await assert.rejects(
      () =>
        prisma.approvalAction.create({
          data: {
            approvalInstanceId: submittedPayment.approvalInstanceId!,
            approvalStepId: paymentApprovalStep.id,
            action: 'APPROVE',
            actionByUserId: maker.id,
            comment: 'Direct maker bypass probe',
          },
        }),
      /PAYMENT_MAKER_CHECKER_VIOLATION/,
    );
    await assert.rejects(
      () =>
        payments.approve(
          { auth: makerApproverAuth },
          winningPayment.id,
          randomUUID(),
        ),
      (error: unknown) => error instanceof ForbiddenException,
    );
    await assert.rejects(
      () =>
        payments.approve(
          { auth: sysAdminAuth },
          winningPayment.id,
          randomUUID(),
        ),
      (error: unknown) => error instanceof ForbiddenException,
    );
    const approvedPayment = await payments.approve(
      { auth: checkerAuth },
      winningPayment.id,
      randomUUID(),
      'Approved supplier settlement',
    );
    assert.equal(approvedPayment.state, 'APPROVED');

    const apAfterApproval = await supplierFinance.accountsPayable(
      makerAuth,
      project.id,
    );
    const apAfterRow = apAfterApproval.find(
      (row) => row.id === supplierApproved.id,
    );
    assert.ok(apAfterRow);
    assert.equal(apAfterRow.allocatedAmount.toFixed(2), '60.00');
    assert.equal(apAfterRow.outstandingAmount.toFixed(2), '40.00');
    const exportPermission = await prisma.permission.findUniqueOrThrow({
      where: { permissionCode: 'finance.ap.view' },
    });
    const sessionToken = randomOpaqueToken();
    const exportSession = await prisma.userSession.create({
      data: { userId: maker.id, tokenHash: sha256Hex(sessionToken), csrfTokenHash: 'a'.repeat(64),
        expiresAt: new Date(Date.now() + 60_000) },
    });
    const exportAuth = { ...makerAuth, sessionId: exportSession.id, csrfTokenHash: exportSession.csrfTokenHash,
      permissions: ['finance.ap.view'] };
    const evidenceAuth={...exportAuth,permissions:['finance.ap.view','finance.payment.view']};
    const supplierEvidence=await payments.supplierEvidence({auth:evidenceAuth},project.id,supplierApproved.id);
    assert.equal(supplierEvidence.approvedAllocated,'60.00');
    assert.equal(supplierEvidence.outstandingAmount,'40.00');
    assert.equal(supplierEvidence.invoiceAmount,apAfterRow.totalAmount.toFixed(2));
    assert.equal(supplierEvidence.approvedAllocated,apAfterRow.allocatedAmount.toFixed(2));
    assert.equal(supplierEvidence.outstandingAmount,apAfterRow.outstandingAmount.toFixed(2));
    assert.equal(supplierEvidence.bankSettlementVerified,false);
    assert.ok(supplierEvidence.rows.some(r=>r.paymentId===winningPayment.id&&r.state==='APPROVED'));
    const settlementFixture={companyId:company.id,projectId:project.id,paymentId:winningPayment.id,mapping:{companyId:company.id,revisionId:randomUUID(),fixtureOnly:true as const,debitAccountId:randomUUID(),creditAccountId:randomUUID(),direction:'OUTBOUND' as const}};
    const readSettlement=(fixture=settlementFixture,actor=evidenceAuth)=>readSyntheticSettlementDraft(prisma,access,actor,fixture);
    const settlementEnv=process.env.NODE_ENV;
    let verifyCurrentTaxReview: (()=>Promise<unknown>) | undefined;
    let verifyCancellationEvidence: (()=>Promise<unknown>) | undefined;
    process.env.NODE_ENV='test';
    try{
      // ACC05: reuse these actual, approved disposable Finance records rather
      // than inventing a second tax ledger or granting new permissions.
      const taxMakerAuth={...evidenceAuth,roleCodes:[makerRole.roleCode],permissions:['finance.ap.view','finance.ar.view','finance.payment.view']};
      const taxCheckerSession=await prisma.userSession.create({data:{userId:checker.id,tokenHash:sha256Hex(randomOpaqueToken()),csrfTokenHash:'d'.repeat(64),expiresAt:new Date(Date.now()+60_000)}});
      const taxCheckerAuth={...checkerAuth,sessionId:taxCheckerSession.id,csrfTokenHash:taxCheckerSession.csrfTokenHash,permissions:['finance.supplier_invoice.view']};
      const supplierTax = await assertBoundTaxFixture(prisma,access,taxCheckerAuth,project.id,'SUPPLIER_INVOICE',supplierApproved.id,'INPUT_VAT','100.00','2026-10-02',null);
      const vat = await assertBoundTaxFixture(prisma,access,taxMakerAuth,project.id,'CLIENT_INVOICE',clientApproved.id,'OUTPUT_VAT','150.00','2026-10-02',null);
      const wht = await assertBoundTaxFixture(prisma,access,taxMakerAuth,project.id,'PAYMENT',winningPayment.id,'WHT_OUT','60.00','2026-10-03','OUTBOUND');
      // Independently authorized invoice observation must be part of the
      // payment pin, even if the allocation amount and invoice ID are unchanged.
      const allocation=await prisma.supplierPaymentAllocation.findFirstOrThrow({where:{paymentId:winningPayment.id,supplierInvoiceId:supplierApproved.id}});
      const allocationScope={companyId:company.id,projectId:project.id,paymentId:winningPayment.id,direction:'OUTBOUND' as const,counterpartyId:supplierApproved.supplierId,amount:'60.00'};
      const allocationFact={id:allocation.id,paymentId:winningPayment.id,kind:'SUPPLIER' as const,invoiceId:supplierApproved.id,companyId:company.id,projectId:project.id,counterpartyId:supplierApproved.supplierId,currencyCode:'THB',amount:'60.00',invoiceAmount:'100.00',invoiceState:'APPROVED',invoiceSourceRevision:supplierTax.source.sourceRevisionId};
      const exactAllocationPin=taxPaymentAllocationPin(allocationScope,[allocationFact]);
      assert.deepEqual(wht.source.paymentAllocationEvidence,exactAllocationPin);
      assert.throws(()=>wht.project(wht.scope,[wht.rule],[wht.source],[{...wht.fact,expectedPaymentAllocationPin:'0'.repeat(64)}]),/ACC05_SYNTHETIC_SOURCE_BINDING_HOLD/);
      assert.throws(()=>wht.project(wht.scope,[wht.rule],[{...wht.source,paymentAllocationEvidence:undefined}],[wht.fact]),/ACC05_SYNTHETIC_SOURCE_BINDING_HOLD/);
      assert.notEqual(taxPaymentAllocationPin(allocationScope,[{...allocationFact,invoiceSourceRevision:'0'.repeat(64)}]).pin,exactAllocationPin.pin);
      const taxSelection={fixture:'DISPOSABLE_TAX_SOURCE_ONLY' as const,companyId:company.id,projectId:project.id,sourceKind:'PAYMENT' as const,sourceId:winningPayment.id};
      verifyCancellationEvidence=async ()=>{
       const evidence=await readSyntheticCancelledPaymentEvidence(prisma,access,taxMakerAuth,taxSelection,wht.source);
       assert.equal(evidence.originalSourceRevisionId,wht.source.sourceRevisionId);
       assert.equal(evidence.allocationPin,exactAllocationPin.pin);
       assert.equal(evidence.retainedRecordedAllocatedAmount,'60.00');
       assert.equal(evidence.recordedActiveAllocationAmount,'0.00');
       const retainedCancellation=await prisma.auditLog.findFirstOrThrow({where:{companyId:company.id,entityType:'PAYMENT',entityId:winningPayment.id,action:'CANCEL'}});
       assert.deepEqual(retainedCancellation.oldValues,{state:'APPROVED',updatedAtExact:wht.source.paymentUpdatedAtExact});
       await assert.rejects(()=>readSyntheticCancelledPaymentEvidence(prisma,access,taxMakerAuth,taxSelection,{...wht.source,paymentUpdatedAtExact:'2026-10-03T00:00:00.000000Z'}),/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
       assert.equal(evidence.taxAdjustmentAuthorized,false);assert.equal(evidence.bankReversalVerified,false);
       await assert.rejects(()=>readSyntheticCancelledPaymentEvidence(prisma,access,taxMakerAuth,taxSelection,{...wht.source,sourceRevisionId:'0'.repeat(64)}),/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
       await assert.rejects(()=>readSyntheticCancelledPaymentEvidence(prisma,access,taxMakerAuth,{...taxSelection,projectId:otherProject.id},wht.source),/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
       return evidence;
      };
      await assert.rejects(verifyCancellationEvidence,/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
      const clientSelection = {...taxSelection, sourceKind:'CLIENT_INVOICE' as const, sourceId:clientApproved.id};
      const selected = [clientSelection,taxSelection];
      const observations = await readSyntheticTaxSourceSet(prisma,access,taxMakerAuth,selected);
      assert.deepEqual(observations,[vat.source,wht.source]);
      const sourceSet=await reviewSyntheticTaxSourceSet(prisma,access,taxMakerAuth,selected);
      assert.equal(sourceSet.selectedSourceCount,2);assert.equal(sourceSet.writeCount,0);
      assert.equal(sourceSet.filingAuthorized,false);assert.equal(sourceSet.taxBaseEstablished,false);
      assert.deepEqual(sourceSet.observations,observations);
      const currentSourceSet=await reviewSyntheticTaxSourceSet(prisma,access,taxMakerAuth,[...selected].reverse(),sourceSet.sourceSetPin);
      assert.equal(currentSourceSet.sourceSetPin,sourceSet.sourceSetPin);
      await assert.rejects(()=>reviewSyntheticTaxSourceSet(prisma,access,taxMakerAuth,[clientSelection],sourceSet.sourceSetPin),/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
      await assert.rejects(()=>reviewSyntheticTaxSourceSet(prisma,access,taxMakerAuth,selected,'0'.repeat(64)),/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
      await assert.rejects(()=>reviewSyntheticTaxSourceSet(prisma,access,taxMakerAuth,Array(1)),/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
      await assert.rejects(()=>reviewSyntheticTaxSourceSet(prisma,access,{...taxMakerAuth,permissions:['finance.payment.view']},selected,sourceSet.sourceSetPin),/ACC_EXPANSION_READ_DENIED/);

      const projection = vat.project(vat.scope,[vat.rule,wht.rule],observations,[vat.fact,wht.fact]);
      assert.equal(projection.selectedSourceCount,2);
      assert.equal(projection.totals.OUTPUT_VAT?.componentSatang,'123');
      assert.equal(projection.totals.WHT_OUT?.componentSatang,'123');
      assert.equal(projection.postingAuthorized,false);
      const rules = [vat.rule, wht.rule];
      const facts = [vat.fact, wht.fact];
      const {reviewPin} = vat.prepareReview(vat.scope,rules,observations,facts);
      verifyCurrentTaxReview = async () => {
        const current = await reviewSyntheticTaxSourceSet(prisma,access,taxMakerAuth,selected,sourceSet.sourceSetPin);
        return vat.verifyReview(vat.scope,rules,current.observations,facts,reviewPin);
      };
      assert.deepEqual(await verifyCurrentTaxReview(),{
        state:'SYNTHETIC_TAX_EVIDENCE_REVIEW_VERIFIED',reviewPin,selectedSourceCount:2,
        postingAuthorized:false,filingAuthorized:false,certificateIssued:false,
      });
      assert.throws(()=>vat.verifyReview(vat.scope,rules,observations,[
        {...vat.fact,documentEvidenceId:'substitute-document'},wht.fact,
      ],reviewPin),/ACC05_SYNTHETIC_SOURCE_BINDING_HOLD/);
      await assert.rejects(()=>readSyntheticTaxSourceSet(prisma,access,taxMakerAuth,[clientSelection,clientSelection]),/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
      await assert.rejects(()=>readSyntheticTaxSourceSet(prisma,access,taxMakerAuth,[clientSelection,{...taxSelection,sourceId:losingPayment.id}]),/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
      await assert.rejects(()=>readSyntheticTaxSourceSet(prisma,access,{...taxMakerAuth,permissions:['finance.ar.view','finance.payment.view']},selected),/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
      await assert.rejects(()=>readSyntheticTaxSource(prisma,access,{...taxMakerAuth,permissions:['finance.payment.view']},taxSelection),/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
      await assert.rejects(()=>readSyntheticTaxSource(prisma,access,taxMakerAuth,{...taxSelection,companyId:randomUUID()}),/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
      await assert.rejects(()=>readSyntheticTaxSource(prisma,access,taxMakerAuth,{...taxSelection,sourceId:losingPayment.id}),/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
      await assert.rejects(()=>readSyntheticTaxSource(prisma,access,taxMakerAuth,{...taxSelection,projectId:otherProject.id}));
      const draft=await readSettlement();
      assert.equal(draft.totalDebit,'60.00');
      assert.equal(draft.totalCredit,'60.00');
      assert.equal(draft.source.paymentId,winningPayment.id);
      assert.equal(draft.source.allocationPins[0]?.invoiceId,supplierApproved.id);
      assert.deepEqual(draft.invoiceBalances, [{
        invoiceId: supplierApproved.id,
        invoiceAmount: supplierEvidence.invoiceAmount,
        selectedPaymentAllocated: '60.00',
        otherApprovedAllocated: '0.00',
        approvedAllocated: supplierEvidence.approvedAllocated,
        outstandingAmount: supplierEvidence.outstandingAmount,
      }]);
      assert.equal(draft.journalPosted,false);
      assert.match(draft.source.reviewPin,/^[a-f0-9]{64}$/);
      const retainedDecision=await prisma.approvalAction.findFirstOrThrow({where:{approvalInstanceId:draft.source.approvalId,action:'APPROVE',paymentDecisionOrder:{not:null}}});
      assert.equal(draft.source.approvalActionId,retainedDecision.id);
      const verifySettlement=(fixture=settlementFixture,actor=evidenceAuth,pin=draft.source.reviewPin)=>verifyCurrentSyntheticSettlementDraft(prisma,access,actor,fixture,pin);
      const reviewed=await verifySettlement();
      assert.equal(reviewed.state,'SYNTHETIC_SETTLEMENT_REVIEW_VERIFIED');
      assert.equal(reviewed.journalPosted,false);
      await assert.rejects(()=>verifySettlement({...settlementFixture,mapping:{...settlementFixture.mapping,revisionId:randomUUID()}}),/SYNTHETIC_SETTLEMENT_DRAFT_HOLD/);
      await assert.rejects(()=>verifySettlement(settlementFixture,exportAuth),/SYNTHETIC_SETTLEMENT_DRAFT_HOLD/);
      await assert.rejects(()=>verifySettlement(settlementFixture,evidenceAuth,'0'.repeat(64)),/SYNTHETIC_SETTLEMENT_DRAFT_HOLD/);
      await assert.rejects(()=>readSettlement(settlementFixture,exportAuth),/SYNTHETIC_SETTLEMENT_DRAFT_HOLD/);
      // Existing Finance permissions do not grant synthetic ledger visibility.
      const ledgerSelection={periodId:randomUUID(),fixturePostingDate:'2026-12-09'};
      await assert.rejects(()=>readSyntheticSettlementLedgerBoundary(prisma,access,evidenceAuth,settlementFixture,ledgerSelection),/SYNTHETIC_SETTLEMENT_DRAFT_HOLD/);
      await assert.rejects(()=>verifyCurrentSyntheticSettlementLedgerBoundary(prisma,access,evidenceAuth,settlementFixture,ledgerSelection,draft.source.reviewPin),/SYNTHETIC_SETTLEMENT_DRAFT_HOLD/);
      // Only the isolated test Company receives the temporary synthetic view
      // assignment. No operational permission seed or role mapping changes.
      const ledgerPermission=await prisma.permission.upsert({where:{permissionCode:'accounting.synthetic.view'},create:{permissionCode:'accounting.synthetic.view',moduleCode:'accounting'},update:{}});
      await prisma.rolePermission.create({data:{roleId:makerRole.id,permissionId:ledgerPermission.id}});
      try{
        const ledgerAuth={...evidenceAuth,permissions:[...evidenceAuth.permissions,'accounting.synthetic.view']};
        const debit=await prisma.glAccount.create({data:{companyId:company.id,code:'SYN-AP',name:'Synthetic payable',accountType:'LIABILITY'}});
        const credit=await prisma.glAccount.create({data:{companyId:company.id,code:'SYN-CASH',name:'Synthetic cash',accountType:'ASSET'}});
        const rule=await prisma.glRuleRevision.create({data:{companyId:company.id,ruleCode:'SYNTHETIC-SETTLEMENT',version:1,sourceType:'SYNTHETIC_GENERAL',evidenceReference:'DISPOSABLE_NATIVE_TEST_ONLY',syntheticMapping:{debitAccountIds:[debit.id],creditAccountIds:[credit.id]}}});
        const period=await prisma.glPeriod.create({data:{companyId:company.id,startDate:new Date('2026-12-01'),endDate:new Date('2026-12-31')}});
        const ledgerFixture={...settlementFixture,mapping:{...settlementFixture.mapping,revisionId:rule.id,debitAccountId:debit.id,creditAccountId:credit.id}};
        const selection={periodId:period.id,fixturePostingDate:'2026-12-09'};
        const count=()=>Promise.all([prisma.glJournal.count({where:{companyId:company.id}}),prisma.glJournalDraft.count({where:{companyId:company.id}})]);
        const beforeLedger=await count();
        const boundary=await readSyntheticSettlementLedgerBoundary(prisma,access,ledgerAuth,ledgerFixture,selection);
        assert.equal(boundary.state,'SYNTHETIC_SETTLEMENT_LEDGER_BOUNDARY_ONLY');
        assert.equal(boundary.totalDebit,'60.00');assert.equal(boundary.totalCredit,'60.00');
        assert.equal(boundary.sourcePaymentId,winningPayment.id);assert.equal(boundary.postingAuthorized,false);
        const replay=await verifyCurrentSyntheticSettlementLedgerBoundary(prisma,access,ledgerAuth,ledgerFixture,selection,boundary.reviewPin);
        assert.equal(replay.state,'SYNTHETIC_SETTLEMENT_LEDGER_BOUNDARY_VERIFIED');
        await assert.rejects(()=>verifyCurrentSyntheticSettlementLedgerBoundary(prisma,access,ledgerAuth,ledgerFixture,{...selection,fixturePostingDate:'2026-12-10'},boundary.reviewPin),/SYNTHETIC_SETTLEMENT_DRAFT_HOLD/);
        await assert.rejects(()=>readSyntheticSettlementLedgerBoundary(prisma,access,ledgerAuth,{...ledgerFixture,mapping:{...ledgerFixture.mapping,debitAccountId:credit.id,creditAccountId:debit.id}},selection),/BOUNDARY_HOLD/);
        await assert.rejects(()=>readSyntheticSettlementLedgerBoundary(prisma,access,evidenceAuth,ledgerFixture,selection),/SYNTHETIC_SETTLEMENT_DRAFT_HOLD/);
        await prisma.rolePermission.deleteMany({where:{roleId:makerRole.id,permissionId:ledgerPermission.id}});
        await assert.rejects(()=>verifyCurrentSyntheticSettlementLedgerBoundary(prisma,access,ledgerAuth,ledgerFixture,selection,boundary.reviewPin),/SYNTHETIC_SETTLEMENT_DRAFT_HOLD/);
        await prisma.rolePermission.create({data:{roleId:makerRole.id,permissionId:ledgerPermission.id}});
        assert.deepEqual(await verifyCurrentSyntheticSettlementLedgerBoundary(prisma,access,ledgerAuth,ledgerFixture,selection,boundary.reviewPin),replay);
        await prisma.glPeriod.update({where:{id:period.id},data:{closedAt:new Date()}});
        await assert.rejects(()=>verifyCurrentSyntheticSettlementLedgerBoundary(prisma,access,ledgerAuth,ledgerFixture,selection,boundary.reviewPin),/BOUNDARY_HOLD/);
        assert.deepEqual(await count(),beforeLedger);
      }finally{
        await prisma.rolePermission.deleteMany({where:{roleId:makerRole.id,permissionId:ledgerPermission.id}});
      }
      await assert.rejects(()=>readSettlement({...settlementFixture,paymentId:losingPayment.id}),/SYNTHETIC_SETTLEMENT_DRAFT_HOLD/);
      await assert.rejects(()=>readSettlement({...settlementFixture,projectId:otherProject.id}));
    }finally{if(settlementEnv===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=settlementEnv;}
    await assert.rejects(()=>payments.supplierEvidence({auth:exportAuth},project.id,supplierApproved.id),ForbiddenException);
    const app = await NestFactory.create(AppModule, { logger: false });
    try {
      await app.listen(0, '127.0.0.1');
      const evidenceUrl=(await app.getUrl())+'/finance/projects/'+project.id+'/supplier-invoices/'+supplierApproved.id+'/payment-evidence';
      const noEvidenceSession=await fetch(evidenceUrl);
      assert.equal(noEvidenceSession.status,401);await noEvidenceSession.body?.cancel();
      const evidenceResponse=await fetch(evidenceUrl,{headers:{cookie:'erp_session='+sessionToken}});
      assert.equal(evidenceResponse.status,200);assert.equal(evidenceResponse.headers.get('cache-control'),'private, no-store');
      const evidenceBody: unknown = await evidenceResponse.json();
      assert.ok(evidenceBody !== null && typeof evidenceBody === 'object' && 'data' in evidenceBody);
      assert.deepEqual(evidenceBody.data,supplierEvidence);
      const url = (await app.getUrl()) + '/finance/projects/' + project.id + '/accounts-payable/export';
      const anonymous = await fetch(url);
      assert.equal(anonymous.status, 401);
      await anonymous.body?.cancel();
      const authorized = await fetch(url, { headers: { cookie: 'erp_session=' + sessionToken } });
      assert.equal(authorized.status, 200);
      assert.equal(authorized.headers.get('cache-control'), 'private, no-store');
      assert.match(authorized.headers.get('content-disposition') ?? '', /attachment; filename="accounts-payable\.csv"/);
      const csv = await authorized.text();
      assert.ok(csv.includes(`"'=FINC-SUP-${suffix}"`));
      assert.match(csv, /,"THB",100\.00,60\.00,40\.00\r\n/);
    } finally {
      await app.close();
    }
    const otherMembership = { projectId: otherProject.id, employeeId: makerEmployee.id };
    await prisma.projectMember.updateMany({ where: otherMembership, data: { isActive: false } });
    try {
      await assert.rejects(() => supplierFinance.exportAccountsPayable({ auth: exportAuth }, otherProject.id), ForbiddenException);
    } finally {
      await prisma.projectMember.updateMany({ where: otherMembership, data: { isActive: true } });
    }
    const exports = await prisma.auditLog.findMany({
      where: { companyId: company.id, action: 'EXPORT_ACCOUNTS_PAYABLE' },
    });
    assert.equal(exports.length, 1);
    assert.equal(exports[0]?.actorUserId, maker.id);
    assert.equal(exports[0]?.entityId, project.id);
    assert.deepEqual(exports[0]?.newValues, { rowCount: 1, currencies: ['THB'] });

    await assert.rejects(
      () =>
        prisma.payment.update({
          where: { id: approvedPayment.id },
          data: {
            state: 'CANCELLED',
            cancelledByUserId: outsider.id,
            cancelledAt: new Date(),
            cancellationReason: 'Direct unauthorized cancellation probe',
          },
        }),
      /PAYMENT_CANCEL_PERMISSION_DENIED/,
    );

    await assert.rejects(
      () =>
        payments.addAllocation(
          { auth: makerAuth },
          winningPayment.id,
          {
            targetType: 'SUPPLIER_INVOICE',
            targetId: supplierApproved.id,
            amount: new Decimal('1.00'),
            actionKey: randomUUID(),
          },
        ),
      (error: unknown) => error instanceof ConflictException,
    );

    const cancellationReview = await payments.get(makerAuth, winningPayment.id);
    const cancellationKey = randomUUID();
    const cancellationReason = 'Payment voided and will be re-issued.';
    await assert.rejects(() => payments.cancel(
      {auth: makerAuth}, winningPayment.id, cancellationKey, cancellationReason, '0'.repeat(64),
    ), error => error instanceof ConflictException &&
      (error.getResponse() as {code?: string}).code === 'PAYMENT_REVIEW_STALE');
    const cancelled = await payments.cancel(
      { auth: makerAuth },
      winningPayment.id,
      cancellationKey,
      cancellationReason,
      cancellationReview.reviewPin,
    );
    assert.equal(cancelled.state, 'CANCELLED');
    assert.equal(cancelled.cancellationReason, cancellationReason);
    assert.notEqual((await payments.get(makerAuth, cancelled.id)).reviewPin, cancellationReview.reviewPin);
    assert.equal(cancelled.supplierAllocations.length, 1);
    const replayedCancellation = await payments.cancel(
      {auth: makerAuth}, winningPayment.id, cancellationKey, cancellationReason, cancellationReview.reviewPin,
    );
    assert.equal(replayedCancellation.id, cancelled.id);
    assert.equal(replayedCancellation.cancellationReason, cancelled.cancellationReason);
    assert.deepEqual(replayedCancellation.cancelledAt, cancelled.cancelledAt);
    await assert.rejects(() => payments.cancel(
      {auth: makerAuth}, winningPayment.id, cancellationKey, 'Different reason', cancellationReview.reviewPin,
    ), error => error instanceof ConflictException &&
      (error.getResponse() as {code?: string}).code === 'IDEMPOTENCY_KEY_REUSED');
    const cancellationActions = await prisma.auditLog.findMany({
      where: {companyId: company.id, entityId: cancelled.id, entityType: 'PAYMENT', action: 'CANCEL'},
      select: {actorUserId: true, newValues: true},
    });
    assert.deepEqual(cancellationActions, [{actorUserId: maker.id, newValues: {reason: cancellationReason}}]);
    await assert.rejects(
      () =>
        prisma.$executeRawUnsafe(
          'UPDATE "payments" SET "cancellation_reason" = "cancellation_reason" || \' tampered\' WHERE "id" = $1::uuid',
          cancelled.id,
        ),
      /PAYMENT_CANCELLATION_HISTORY_IMMUTABLE/,
    );
    await assert.rejects(
      () =>
        prisma.$executeRawUnsafe(
          'UPDATE "payments" SET "approved_at" = "approved_at" + interval \'1 second\', "approved_by_user_id" = $2::uuid WHERE "id" = $1::uuid',
          cancelled.id,
          outsider.id,
        ),
      /PAYMENT_APPROVAL_HISTORY_IMMUTABLE/,
    );
    const apAfterCancellation = await supplierFinance.accountsPayable(
      makerAuth,
      project.id,
    );
    const apCancelledRow = apAfterCancellation.find(
      (row) => row.id === supplierApproved.id,
    );
    assert.ok(apCancelledRow);
    assert.equal(apCancelledRow.allocatedAmount.toFixed(2), '0.00');
    assert.equal(apCancelledRow.outstandingAmount.toFixed(2), '100.00');
    const afterCancelEvidence=await payments.supplierEvidence({auth:evidenceAuth},project.id,supplierApproved.id);
    assert.equal(afterCancelEvidence.approvedAllocated,'0.00');assert.equal(afterCancelEvidence.outstandingAmount,'100.00');
    assert.equal(afterCancelEvidence.approvedAllocated,apCancelledRow.allocatedAmount.toFixed(2));
    assert.equal(afterCancelEvidence.outstandingAmount,apCancelledRow.outstandingAmount.toFixed(2));
    assert.ok(afterCancelEvidence.rows.some(r=>r.paymentId===winningPayment.id&&r.state==='CANCELLED'));
    assert.equal(afterCancelEvidence.bankSettlementVerified,false);
    const cancelledSettlementEnv=process.env.NODE_ENV;
    process.env.NODE_ENV='test';
    try{
      await assert.rejects(()=>readSettlement(),/SYNTHETIC_SETTLEMENT_DRAFT_HOLD/);
      await assert.rejects(()=>readSyntheticTaxSource(prisma,access,{...evidenceAuth,roleCodes:[makerRole.roleCode]},{fixture:'DISPOSABLE_TAX_SOURCE_ONLY',companyId:company.id,projectId:project.id,sourceKind:'PAYMENT',sourceId:winningPayment.id}),/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
      assert.ok(verifyCurrentTaxReview);
      await assert.rejects(verifyCurrentTaxReview,/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
      assert.ok(verifyCancellationEvidence);
      const cancellation=await verifyCancellationEvidence();
      assert.deepEqual(await verifyCancellationEvidence(),cancellation);
    }
    finally{if(cancelledSettlementEnv===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=cancelledSettlementEnv;}
    const cancelledCsv = String(await supplierFinance.exportAccountsPayable({ auth: exportAuth }, project.id));
    assert.match(cancelledCsv, /,"THB",100\.00,0\.00,100\.00\r\n/);
    await prisma.rolePermission.delete({
      where: { roleId_permissionId: { roleId: makerRole.id, permissionId: exportPermission.id } },
    });
    await assert.rejects(() => supplierFinance.exportAccountsPayable({ auth: exportAuth }, project.id), ForbiddenException);
    await assert.rejects(()=>payments.supplierEvidence({auth:evidenceAuth},project.id,supplierApproved.id),ForbiddenException);

    const inbound = await payments.create(
      { auth: makerAuth },
      project.id,
      {
        direction: 'INBOUND',
        paymentDate: new Date('2026-10-04T00:00:00.000Z'),
        customerId: customer.id,
        amount: new Decimal('50.00'),
        reference: 'Client receipt',
        createKey: randomUUID(),
      },
    );
    const inboundAllocationKey = randomUUID();
    await payments.addAllocation(
      { auth: makerAuth },
      inbound.id,
      {
        targetType: 'CLIENT_INVOICE',
        targetId: clientApproved.id,
        amount: new Decimal('50.00'),
        actionKey: inboundAllocationKey,
      },
    );
    const inboundReplay = await payments.addAllocation(
      { auth: makerAuth },
      inbound.id,
      {
        targetType: 'CLIENT_INVOICE',
        targetId: clientApproved.id,
        amount: new Decimal('50.00'),
        actionKey: inboundAllocationKey,
      },
    );
    assert.equal(inboundReplay.clientAllocations.length, 1);
    await assert.rejects(
      () =>
        payments.addAllocation(
          { auth: makerAuth },
          inbound.id,
          {
            targetType: 'CLIENT_INVOICE',
            targetId: clientApproved.id,
            amount: new Decimal('49.00'),
            actionKey: inboundAllocationKey,
          },
        ),
      (error: unknown) => error instanceof ConflictException,
    );
    const removedClientAllocation = inboundReplay.clientAllocations[0]!;
    const removalKey = randomUUID();
    const removeClientAllocation = () => payments.removeAllocation(
      { auth: makerAuth }, inbound.id, 'CLIENT_INVOICE', removedClientAllocation.id, removalKey,
    );
    assert.equal((await removeClientAllocation()).clientAllocations.length, 0);
    assert.equal((await removeClientAllocation()).clientAllocations.length, 0);
    const removalAudits = await prisma.auditLog.findMany({
      where: { companyId: company.id, entityType: 'PAYMENT', entityId: inbound.id, action: 'REMOVE_ALLOCATION' },
    });
    assert.equal(removalAudits.length, 1);
    assert.deepEqual(removalAudits[0]!.oldValues, {
      targetType: 'CLIENT_INVOICE', allocationId: removedClientAllocation.id,
      targetId: clientApproved.id, amount: '50.00',
    });
    // Released Draft capacity can be reserved again under a new action key.
    const restoredAllocation = await payments.addAllocation({ auth: makerAuth }, inbound.id, {
      targetType: 'CLIENT_INVOICE', targetId: clientApproved.id,
      amount: new Decimal('50.00'), actionKey: randomUUID(),
    });
    assert.equal(restoredAllocation.clientAllocations.length, 1);
    assert.notEqual(restoredAllocation.clientAllocations[0]!.id, removedClientAllocation.id);
    assert.equal((await removeClientAllocation()).clientAllocations[0]!.id, restoredAllocation.clientAllocations[0]!.id);

    const originalAllocation = restoredAllocation.clientAllocations[0]!;
    const failedCorrectionKey = randomUUID();
    await assert.rejects(() => payments.replaceAllocation(
      {auth:makerAuth},inbound.id,'CLIENT_INVOICE',originalAllocation.id,new Decimal('50.01'),failedCorrectionKey,
    ), (error:unknown)=>error instanceof ConflictException &&
      (error.getResponse() as {code?:string}).code==='PAYMENT_ALLOCATION_EXCEEDS_PAYMENT');
    const afterFailedCorrection = await prisma.clientReceiptAllocation.findMany({where:{paymentId:inbound.id}});
    assert.deepEqual(afterFailedCorrection.map(row=>[row.id,row.allocatedAmount.toFixed(2)]),[[originalAllocation.id,'50.00']]);
    assert.equal(await prisma.financeActionReplay.count({where:{companyId:company.id,userId:maker.id,actionKey:failedCorrectionKey}}),0);
    const correctionKey=randomUUID();
    const correct = () => payments.replaceAllocation(
      {auth:makerAuth},inbound.id,'CLIENT_INVOICE',originalAllocation.id,new Decimal('45.00'),correctionKey,
    );
    const corrected=await correct();
    assert.equal(corrected.clientAllocations.length,1);
    const replacement=corrected.clientAllocations[0]!;
    assert.notEqual(replacement.id,originalAllocation.id);
    assert.equal(replacement.clientInvoiceId,clientApproved.id);
    assert.equal(replacement.allocatedAmount.toFixed(2),'45.00');
    assert.equal((await correct()).clientAllocations[0]!.id,replacement.id);
    await assert.rejects(()=>payments.replaceAllocation(
      {auth:makerAuth},inbound.id,'CLIENT_INVOICE',originalAllocation.id,new Decimal('44.00'),correctionKey,
    ),ConflictException);
    await assert.rejects(()=>payments.replaceAllocation(
      {auth:makerAuth},inbound.id,'CLIENT_INVOICE',originalAllocation.id,new Decimal('44.00'),randomUUID(),
    ),NotFoundException);
    const corrections=await prisma.auditLog.findMany({where:{companyId:company.id,entityType:'PAYMENT',entityId:inbound.id,action:'REPLACE_ALLOCATION'}});
    assert.equal(corrections.length,1);
    assert.deepEqual(corrections[0]!.oldValues,{targetType:'CLIENT_INVOICE',targetId:clientApproved.id,allocationId:originalAllocation.id,amount:'50.00'});
    assert.deepEqual(corrections[0]!.newValues,{targetType:'CLIENT_INVOICE',targetId:clientApproved.id,allocationId:replacement.id,amount:'45.00'});
    // Restore the original fixture settlement amount through the same atomic operation.
    const correctedBack=await payments.replaceAllocation(
      {auth:makerAuth},inbound.id,'CLIENT_INVOICE',replacement.id,new Decimal('50.00'),randomUUID(),
    );
    assert.equal(correctedBack.clientAllocations[0]!.allocatedAmount.toFixed(2),'50.00');

    // Concurrent corrections of the same immutable allocation: only one
    // transaction may consume the original row; the loser must not delete
    // the winner's replacement or leave a replay receipt.
    const contestedId=correctedBack.clientAllocations[0]!.id;
    const competingKeys=[randomUUID(),randomUUID()];
    const competingCorrections=await Promise.allSettled(competingKeys.map((actionKey,i)=>
      payments.replaceAllocation({auth:makerAuth},inbound.id,'CLIENT_INVOICE',contestedId,
        new Decimal(i===0?'46.00':'47.00'),actionKey),
    ));
    assert.equal(competingCorrections.filter(result=>result.status==='fulfilled').length,1);
    const loserIndex=competingCorrections.findIndex(result=>result.status==='rejected');
    const loser=competingCorrections[loserIndex];
    assert.ok(loser?.status==='rejected'&&loser.reason instanceof NotFoundException);
    assert.equal(await prisma.financeActionReplay.count({where:{companyId:company.id,userId:maker.id,actionKey:competingKeys[loserIndex]!}}),0);
    const afterRace=await prisma.clientReceiptAllocation.findMany({where:{paymentId:inbound.id}});
    assert.equal(afterRace.length,1);
    assert.notEqual(afterRace[0]!.id,contestedId);
    assert.equal(afterRace[0]!.allocatedAmount.toFixed(2),loserIndex===0?'47.00':'46.00');
    const finalCorrection=await payments.replaceAllocation({auth:makerAuth},inbound.id,
      'CLIENT_INVOICE',afterRace[0]!.id,new Decimal('50.00'),randomUUID());
    assert.equal(finalCorrection.clientAllocations[0]!.allocatedAmount.toFixed(2),'50.00');

    await payments.submit(
      { auth: makerAuth },
      inbound.id,
      paymentWorkflow.workflowCode,
      randomUUID(),
    );
    const approvedReceipt = await payments.approve(
      { auth: checkerAuth },
      inbound.id,
      randomUUID(),
      'Approved client receipt',
    );
    assert.equal(approvedReceipt.state, 'APPROVED');
    const receiptSettlementEnv=process.env.NODE_ENV;
    process.env.NODE_ENV='test';
    try{
      // Existing live maker permission is independently intersected in the fence.
      const receiptSession=await prisma.userSession.create({data:{userId:maker.id,tokenHash:sha256Hex(randomOpaqueToken()),csrfTokenHash:'b'.repeat(64),expiresAt:new Date(Date.now()+60_000)}});
      const receiptAuth={...evidenceAuth,sessionId:receiptSession.id,csrfTokenHash:receiptSession.csrfTokenHash,permissions:['finance.ar.view','finance.payment.view']};
      const inboundActor={...receiptAuth,roleCodes:[makerRole.roleCode]};
      const inboundWht=await assertBoundTaxFixture(prisma,access,inboundActor,project.id,'PAYMENT',approvedReceipt.id,'WHT_IN','50.00','2026-10-04','INBOUND');
      // Independent selected CLIENT invoice revision and actual retained allocation
      // identity: same amount alone cannot authorize the inbound WHT fixture.
      const clientSource=await readSyntheticTaxSource(prisma,access,inboundActor,{fixture:'DISPOSABLE_TAX_SOURCE_ONLY',companyId:company.id,projectId:project.id,sourceKind:'CLIENT_INVOICE',sourceId:clientApproved.id});
      const inboundAllocation=await prisma.clientReceiptAllocation.findFirstOrThrow({where:{paymentId:approvedReceipt.id,clientInvoiceId:clientApproved.id}});
      assert.equal(inboundAllocation.id,finalCorrection.clientAllocations[0]!.id);
      assert.equal(inboundAllocation.allocatedAmount.toFixed(2),'50.00');
      const inboundScope={companyId:company.id,projectId:project.id,paymentId:approvedReceipt.id,direction:'INBOUND' as const,counterpartyId:customer.id,amount:'50.00'};
      const inboundAllocationFact={id:inboundAllocation.id,paymentId:approvedReceipt.id,kind:'CLIENT' as const,invoiceId:clientApproved.id,companyId:company.id,projectId:project.id,counterpartyId:customer.id,currencyCode:'THB',amount:'50.00',invoiceAmount:'150.00',invoiceState:'APPROVED',invoiceSourceRevision:clientSource.sourceRevisionId};
      const inboundPin=taxPaymentAllocationPin(inboundScope,[inboundAllocationFact]);
      assert.deepEqual(inboundWht.source.paymentAllocationEvidence,inboundPin);
      for(const wrongPin of [taxPaymentAllocationPin(inboundScope,[{...inboundAllocationFact,id:originalAllocation.id}]).pin,
        taxPaymentAllocationPin(inboundScope,[{...inboundAllocationFact,invoiceSourceRevision:'0'.repeat(64)}]).pin,
        taxPaymentAllocationPin(inboundScope,[{...inboundAllocationFact,amount:'49.99'}]).pin]){
       assert.notEqual(wrongPin,inboundPin.pin);
       assert.throws(()=>inboundWht.project(inboundWht.scope,[inboundWht.rule],[inboundWht.source],[{...inboundWht.fact,expectedPaymentAllocationPin:wrongPin}]),/ACC05_SYNTHETIC_SOURCE_BINDING_HOLD/);
      }
      const inboundSelection={fixture:'DISPOSABLE_TAX_SOURCE_ONLY' as const,companyId:company.id,projectId:project.id,sourceKind:'PAYMENT' as const,sourceId:approvedReceipt.id};
      await assert.rejects(readSyntheticTaxSource(prisma,access,{...inboundActor,permissions:['finance.payment.view']},inboundSelection),/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
      await assert.rejects(readSyntheticTaxSource(prisma,access,inboundActor,{...inboundSelection,projectId:otherProject.id}));
      const {reconcileSyntheticTaxPeriodControls}=require('../../../../deploy/uat/tax-source-binding.mjs') as {
       reconcileSyntheticTaxPeriodControls:(scope:unknown,rules:unknown,observations:unknown,facts:unknown,ledger:unknown,controls:unknown,expectedPin?:string)=>{state:string;reviewPin:string;controlCount:number;matchedLineCount:number;postingAuthorized:boolean;filingAuthorized:boolean;settlementVerified:boolean};
      };
      const inboundLedger={fixture:'DISPOSABLE_TAX_LEDGER_ONLY',companyId:company.id,lines:[{companyId:company.id,projectId:project.id,sourceKind:'PAYMENT',sourceId:approvedReceipt.id,sourceRevisionId:inboundWht.source.sourceRevisionId,component:'WHT_IN',ruleId:inboundWht.rule.id,documentEvidenceId:'synthetic-document-only',currencyCode:'THB',componentAmount:'1.23',entryId:randomUUID()}]};
      const inboundControls={fixture:'DISPOSABLE_TAX_PERIOD_CONTROL_ONLY',companyId:company.id,rows:[{fixtureMonth:'2026-06',projectId:project.id,component:'WHT_IN',count:1,baseSatang:'1000',componentSatang:'123',grossSatang:'1000'}]};
      const reconcileInbound=(ledger=inboundLedger,controls=inboundControls,pin?:string)=>reconcileSyntheticTaxPeriodControls(inboundWht.scope,[inboundWht.rule],[inboundWht.source],[inboundWht.fact],ledger,controls,pin);
      const comparison=reconcileInbound();assert.equal(comparison.state,'SYNTHETIC_TAX_PERIOD_CONTROLS_MATCHED');
      assert.equal(comparison.controlCount,1);assert.equal(comparison.postingAuthorized,false);assert.equal(comparison.filingAuthorized,false);
      assert.deepEqual(reconcileInbound(inboundLedger,inboundControls,comparison.reviewPin),comparison);
      assert.throws(()=>reconcileInbound({...inboundLedger,lines:[{...inboundLedger.lines[0]!,componentAmount:'1.24'}]}),/ACC05_SYNTHETIC_SOURCE_BINDING_HOLD/);
      assert.throws(()=>reconcileInbound(inboundLedger,{...inboundControls,rows:[{...inboundControls.rows[0]!,componentSatang:'124'}]}),/ACC05_SYNTHETIC_SOURCE_BINDING_HOLD/);
      console.log('ACC05_INBOUND_WHT_ALLOCATION_CONTROL_NATIVE_PASS');
      console.log('ACC05_SYNTHETIC_CANONICAL_TAX_SOURCE_BINDING_PASS');
      const receiptDraft=await readSyntheticSettlementDraft(prisma,access,receiptAuth,{...settlementFixture,paymentId:approvedReceipt.id,mapping:{...settlementFixture.mapping,direction:'INBOUND'}});
      assert.equal(receiptDraft.totalDebit,'50.00');
      assert.equal(receiptDraft.source.allocationPins[0]?.invoiceId,clientApproved.id);
      assert.deepEqual(receiptDraft.invoiceBalances, [{
        invoiceId: clientApproved.id,
        invoiceAmount: '150.00',
        selectedPaymentAllocated: '50.00',
        otherApprovedAllocated: '0.00',
        approvedAllocated: '50.00',
        outstandingAmount: '100.00',
      }]);
      assert.equal(receiptDraft.postingAuthorized,false);
      // Independently exercise inbound ledger mapping, not the outbound rule.
      // All assignments and GL records belong to this disposable test Company.
      const permission=await prisma.permission.findUniqueOrThrow({where:{permissionCode:'accounting.synthetic.view'}});
      await prisma.rolePermission.create({data:{roleId:makerRole.id,permissionId:permission.id}});
      try{
        const ledgerAuth={...receiptAuth,permissions:[...receiptAuth.permissions,'accounting.synthetic.view']};
        const cash=await prisma.glAccount.findUniqueOrThrow({where:{companyId_code:{companyId:company.id,code:'SYN-CASH'}}});
        const receivable=await prisma.glAccount.create({data:{companyId:company.id,code:'SYN-AR',name:'Synthetic receivable',accountType:'ASSET'}});
        const inboundRule=await prisma.glRuleRevision.create({data:{companyId:company.id,ruleCode:'SYNTHETIC-RECEIPT',version:1,sourceType:'SYNTHETIC_GENERAL',evidenceReference:'DISPOSABLE_NATIVE_TEST_ONLY',syntheticMapping:{debitAccountIds:[cash.id],creditAccountIds:[receivable.id]}}});
        const period=await prisma.glPeriod.create({data:{companyId:company.id,startDate:new Date('2027-01-01'),endDate:new Date('2027-01-31')}});
        const selection={periodId:period.id,fixturePostingDate:'2027-01-05'};
        const fixture={...settlementFixture,paymentId:approvedReceipt.id,mapping:{...settlementFixture.mapping,direction:'INBOUND' as const,revisionId:inboundRule.id,debitAccountId:cash.id,creditAccountId:receivable.id}};
        const count=()=>Promise.all([prisma.glJournal.count({where:{companyId:company.id}}),prisma.glJournalDraft.count({where:{companyId:company.id}})]);
        const before=await count();
        const observed=await readSyntheticSettlementLedgerBoundary(prisma,access,ledgerAuth,fixture,selection);
        assert.equal(observed.totalDebit,'50.00');assert.equal(observed.totalCredit,'50.00');
        assert.equal(observed.sourcePaymentId,approvedReceipt.id);assert.equal(observed.ruleRevisionId,inboundRule.id);
        assert.equal(observed.postingAuthorized,false);assert.equal(observed.bankSettlementVerified,false);
        const verify=(f=fixture,actor=ledgerAuth)=>verifyCurrentSyntheticSettlementLedgerBoundary(prisma,access,actor,f,selection,observed.reviewPin);
        assert.equal((await verify()).state,'SYNTHETIC_SETTLEMENT_LEDGER_BOUNDARY_VERIFIED');
        await assert.rejects(()=>verify({...fixture,projectId:otherProject.id}));
        await assert.rejects(()=>verify(fixture,{...ledgerAuth,permissions:['finance.ap.view','finance.payment.view','accounting.synthetic.view']}),/SYNTHETIC_SETTLEMENT_DRAFT_HOLD/);
        await assert.rejects(()=>verify({...fixture,mapping:{...fixture.mapping,debitAccountId:receivable.id,creditAccountId:cash.id}}),/BOUNDARY_HOLD/);
        const proposed: SyntheticSettlementJournalDraft = {
          fixture: 'DISPOSABLE_SETTLEMENT_JOURNAL_DRAFT_ONLY',
          draftId: randomUUID(),
          paymentId: approvedReceipt.id,
          periodId: period.id,
          fixturePostingDate: selection.fixturePostingDate,
          ruleRevisionId: inboundRule.id,
          boundaryReviewPin: observed.reviewPin,
          currencyCode: 'THB',
          lines: [
            {lineId: randomUUID(), companyId: company.id, projectId: project.id, accountId: cash.id, side: 'DEBIT', amount: '50.00'},
            {lineId: randomUUID(), companyId: company.id, projectId: project.id, accountId: receivable.id, side: 'CREDIT', amount: '50.00'},
          ],
        };
        const reviewJournal = (candidate = proposed, expectedPin?: string, actor = ledgerAuth) =>
          reviewCurrentSyntheticSettlementJournalDraft(prisma, access, actor, fixture, selection, candidate, expectedPin);
        const review = await reviewJournal();
        assert.equal(review.state, 'SYNTHETIC_SETTLEMENT_JOURNAL_DRAFT_RECONCILED');
        assert.equal(review.lineCount, 2);
        assert.equal(review.postingAuthorized, false);
        assert.equal(review.bankSettlementVerified, false);
        assert.deepEqual(await reviewJournal({...proposed, lines: [...proposed.lines].reverse()}, review.reviewPin), review);
        await assert.rejects(() => reviewJournal({
          ...proposed, lines: proposed.lines.map(line => ({...line, accountId: line.side === 'DEBIT' ? receivable.id : cash.id})),
        }, review.reviewPin), /JOURNAL_DRAFT_HOLD/);
        await assert.rejects(() => reviewJournal(proposed, review.reviewPin, receiptAuth), /SYNTHETIC_SETTLEMENT_DRAFT_HOLD/);
        assert.deepEqual(await count(),before);
      }finally{
        await prisma.rolePermission.deleteMany({where:{roleId:makerRole.id,permissionId:permission.id}});
      }
    }finally{if(receiptSettlementEnv===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=receiptSettlementEnv;}
    await assert.rejects(()=>payments.replaceAllocation(
      {auth:makerAuth},inbound.id,'CLIENT_INVOICE',finalCorrection.clientAllocations[0]!.id,new Decimal('49.00'),randomUUID(),
    ),ConflictException);

    await assert.rejects(
      () =>
        prisma.$executeRawUnsafe(
          'UPDATE "payments" SET "approved_at" = "approved_at" + interval \'1 second\' WHERE "id" = $1::uuid',
          approvedReceipt.id,
        ),
      /PAYMENT_APPROVAL_HISTORY_IMMUTABLE/,
    );

    const rejectedDraft = await payments.create(
      { auth: makerAuth },
      project.id,
      {
        direction: 'INBOUND',
        paymentDate: new Date('2026-10-05T00:00:00.000Z'),
        customerId: customer.id,
        amount: new Decimal('10.00'),
        reference: 'Rejected receipt',
        createKey: randomUUID(),
      },
    );
    await payments.submit(
      { auth: makerAuth },
      rejectedDraft.id,
      paymentWorkflow.workflowCode,
      randomUUID(),
    );
    const rejectedPayment = await payments.reject(
      { auth: checkerAuth },
      rejectedDraft.id,
      randomUUID(),
      'Rejected for Stage C history proof',
    );
    assert.equal(rejectedPayment.state, 'REJECTED');
    await assert.rejects(
      () =>
        prisma.$executeRawUnsafe(
          'UPDATE "payments" SET "rejection_reason" = \'tampered\' WHERE "id" = $1::uuid',
          rejectedPayment.id,
        ),
      /PAYMENT_REJECTION_HISTORY_IMMUTABLE/,
    );

    const concurrentCreateKey = randomUUID();
    const concurrentInput = {
      direction: 'INBOUND' as const,
      paymentDate: new Date('2026-10-06T00:00:00.000Z'),
      customerId: customer.id,
      amount: new Decimal('5.00'),
      reference: 'Concurrent Payment lifecycle proof',
      createKey: concurrentCreateKey,
    };
    const concurrentCreate = await Promise.all([
      payments.create({ auth: makerAuth }, project.id, concurrentInput),
      payments.create({ auth: makerAuth }, project.id, concurrentInput),
    ]);
    assert.equal(
      concurrentCreate[0]!.id,
      concurrentCreate[1]!.id,
      'Concurrent stable Payment create retries must converge on one record.',
    );
    const concurrentPaymentId = concurrentCreate[0]!.id;
    await payments.addAllocation(
      { auth: makerAuth },
      concurrentPaymentId,
      {
        targetType: 'CLIENT_INVOICE',
        targetId: clientApproved.id,
        amount: new Decimal('5.00'),
        actionKey: randomUUID(),
      },
    );
    await payments.submit(
      { auth: makerAuth },
      concurrentPaymentId,
      paymentWorkflow.workflowCode,
      randomUUID(),
    );

    const approvalRace = await Promise.allSettled([
      payments.approve(
        { auth: checkerAuth },
        concurrentPaymentId,
        randomUUID(),
        'Concurrent approval A',
      ),
      payments.approve(
        { auth: checkerAuth },
        concurrentPaymentId,
        randomUUID(),
        'Concurrent approval B',
      ),
    ]);
    assert.equal(
      approvalRace.filter((result) => result.status === 'fulfilled').length,
      1,
      'Concurrent approval must produce exactly one final Payment decision.',
    );
    assert.equal(
      approvalRace.filter((result) => result.status === 'rejected').length,
      1,
    );
    const afterApprovalRace = await payments.get(
      makerAuth,
      concurrentPaymentId,
    );
    assert.equal(afterApprovalRace.state, 'APPROVED');

    const cancellationRace = await Promise.allSettled([
      payments.cancel(
        { auth: makerAuth },
        concurrentPaymentId,
        randomUUID(),
        'Concurrent cancellation A',
      ),
      payments.cancel(
        { auth: makerAuth },
        concurrentPaymentId,
        randomUUID(),
        'Concurrent cancellation B',
      ),
    ]);
    assert.equal(
      cancellationRace.filter((result) => result.status === 'fulfilled').length,
      1,
      'Concurrent cancellation must produce exactly one terminal transition.',
    );
    assert.equal(
      cancellationRace.filter((result) => result.status === 'rejected').length,
      1,
    );
    const afterCancellationRace = await payments.get(
      makerAuth,
      concurrentPaymentId,
    );
    assert.equal(afterCancellationRace.state, 'CANCELLED');
    assert.equal(afterCancellationRace.clientAllocations.length, 1);

    const ar = await clientFinance.accountsReceivable(makerAuth, project.id);
    const arRow = ar.find((row) => row.id === clientApproved.id);
    assert.ok(arRow);
    assert.equal(arRow.allocatedAmount.toFixed(2), '50.00');
    assert.equal(arRow.outstandingAmount.toFixed(2), '100.00');

    const arPermission = await prisma.permission.findUniqueOrThrow({ where: { permissionCode: 'finance.ar.view' } });
    const arToken = randomOpaqueToken();
    const arSession = await prisma.userSession.create({
      data: { userId: maker.id, tokenHash: sha256Hex(arToken), csrfTokenHash: 'b'.repeat(64),
        expiresAt: new Date(Date.now() + 60_000) },
    });
    const arAuth = { ...makerAuth, sessionId: arSession.id, csrfTokenHash: arSession.csrfTokenHash,
      permissions: ['finance.ar.view'] };
    const arApp = await NestFactory.create(AppModule, { logger: false });
    try {
      await arApp.listen(0, '127.0.0.1');
      const arUrl = (await arApp.getUrl()) + '/finance/projects/' + project.id + '/accounts-receivable/export';
      const anonymous = await fetch(arUrl);
      assert.equal(anonymous.status, 401);
      await anonymous.body?.cancel();
      const authorized = await fetch(arUrl, { headers: { cookie: 'erp_session=' + arToken } });
      assert.equal(authorized.status, 200);
      assert.equal(authorized.headers.get('cache-control'), 'private, no-store');
      assert.match(authorized.headers.get('content-disposition') ?? '', /attachment; filename="accounts-receivable\.csv"/);
      assert.match(await authorized.text(), /,"THB",150\.00,50\.00,100\.00\r\n/);

      const cashUrl = (await arApp.getUrl()) + '/finance/projects/' + project.id + '/cash-flow/export';
      const dateQuery = '?fromDate=2026-10-04&toDate=2026-10-04';
      const cashAnonymous = await fetch(cashUrl + dateQuery);
      assert.equal(cashAnonymous.status, 401);
      await cashAnonymous.body?.cancel();
      const cashAuthorized = await fetch(cashUrl + dateQuery, { headers: { cookie: 'erp_session=' + arToken } });
      assert.equal(cashAuthorized.status, 200);
      assert.equal(cashAuthorized.headers.get('cache-control'), 'private, no-store');
      assert.match(cashAuthorized.headers.get('content-disposition') ?? '', /attachment; filename="project-cash-flow\.csv"/);
      const cashCsv = await cashAuthorized.text();
      assert.equal(cashCsv.split('\r\n').length, 3);
      assert.ok(cashCsv.includes(approvedReceipt.paymentNumber));
      assert.match(cashCsv, /,50\.00,50\.00,0\.00,50\.00,50\.00,0\.00\r\n/);
      const invalidPeriod = await fetch(cashUrl + '?fromDate=2026-10-05&toDate=2026-10-04',
        { headers: { cookie: 'erp_session=' + arToken } });
      assert.equal(invalidPeriod.status, 422);
      await invalidPeriod.body?.cancel();

      const receiptUrl = (await arApp.getUrl()) + '/finance/projects/' + project.id + '/unapplied-customer-receipts' + dateQuery;
      const headers = { cookie: 'erp_session=' + arToken };
      const readReceipts = async () => {
        const response = await fetch(receiptUrl, { headers });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'private, no-store');
        const result = await response.json() as { data: Awaited<ReturnType<PaymentService['unappliedCustomerReceipts']>> };
        return result.data;
      };
      assert.equal((await fetch(receiptUrl)).status, 401);
      assert.deepEqual((await readReceipts()).items, [], 'Fully applied receipts do not enter the worklist');

      const partial = await payments.create({ auth: makerAuth }, project.id, {
        direction: 'INBOUND', customerId: customer.id, paymentDate: new Date('2026-10-04'),
        amount: new Decimal('20.05'), createKey: randomUUID(),
      });
      const unapplied = await payments.create({ auth: makerAuth }, project.id, {
        direction: 'INBOUND', customerId: customer.id, paymentDate: new Date('2026-10-04'),
        amount: new Decimal('3.07'), createKey: randomUUID(),
      });
      await payments.addAllocation({ auth: makerAuth }, partial.id, {
        targetType: 'CLIENT_INVOICE', targetId: clientApproved.id, amount: new Decimal('8.06'), actionKey: randomUUID(),
      });
      for (const receipt of [partial, unapplied]) {
        await payments.submit({ auth: makerAuth }, receipt.id, paymentWorkflow.workflowCode, randomUUID());
      }
      assert.deepEqual((await readReceipts()).items, [], 'Submitted receipts do not enter the worklist');
      for (const receipt of [partial, unapplied]) {
        await payments.approve({ auth: checkerAuth }, receipt.id, randomUUID(), 'Synthetic receipt worklist');
      }
      const { items, ...scope } = await readReceipts();
      assert.deepEqual(scope, {
        projectId: project.id, currencyCode: 'THB', fromDate: '2026-10-04', toDate: '2026-10-04',
      });
      assert.deepEqual(items.map(item =>
        [item.id, item.receiptAmount, item.allocatedAmount, item.unappliedAmount]), [
        [unapplied.id, '3.07', '0.00', '3.07'], [partial.id, '20.05', '8.06', '11.99'],
      ]);
      const exportUrl = receiptUrl.replace('?', '/export?');
      assert.equal((await fetch(exportUrl)).status, 401);
      const exported = await fetch(exportUrl, { headers });
      assert.equal(exported.status, 200);
      assert.equal(exported.headers.get('cache-control'), 'private, no-store');
      assert.equal(exported.headers.get('content-disposition'), 'attachment; filename="unapplied-customer-receipts.csv"');
      const receiptsCsv = await exported.text();
      assert.match(receiptsCsv, /,"THB",3\.07,0\.00,3\.07\r\n/);
      assert.match(receiptsCsv, /,"THB",20\.05,8\.06,11\.99\r\n/);
      const exportAudits = await prisma.auditLog.findMany({
        where: { companyId: company.id, entityId: project.id, action: 'EXPORT_UNAPPLIED_CUSTOMER_RECEIPTS' },
      });
      assert.equal(exportAudits.length, 1);
      assert.equal(exportAudits[0]?.actorUserId, maker.id);
      assert.deepEqual(exportAudits[0]?.newValues, {
        rowCount: 2, currencyCode: 'THB', fromDate: '2026-10-04', toDate: '2026-10-04',
      });
      for (const receipt of [partial, unapplied]) {
        await payments.cancel({ auth: makerAuth }, receipt.id, randomUUID(), 'Synthetic receipt worklist cancellation');
      }
      assert.deepEqual((await readReceipts()).items, [], 'Cancelled receipts leave the worklist');
    } finally {
      await arApp.close();
    }
    const cashService = new CashFlowService(prisma, access, audit);
    const cashAuth = { ...arAuth, permissions: ['finance.payment.view'] };
    const receiptAuth = { ...arAuth, roleCodes: [makerRole.roleCode], permissions: ['finance.ar.view', 'finance.payment.view'] };
    const receiptDate = new Date('2026-10-04');
    await assert.rejects(() => payments.unappliedCustomerReceipts(cashAuth, project.id, receiptDate, receiptDate), ForbiddenException);
    const arMembership = { projectId: project.id, employeeId: makerEmployee.id };
    await prisma.projectMember.updateMany({ where: arMembership, data: { isActive: false } });
    try {
      await assert.rejects(() => clientFinance.exportAccountsReceivable({ auth: arAuth }, project.id), ForbiddenException);
      await assert.rejects(() => cashService.exportProjectCashFlow({ auth: cashAuth }, project.id), ForbiddenException);
      await assert.rejects(() => payments.unappliedCustomerReceipts(receiptAuth, project.id, receiptDate, receiptDate), ForbiddenException);
    } finally {
      await prisma.projectMember.updateMany({ where: arMembership, data: { isActive: true } });
    }
    await prisma.rolePermission.delete({
      where: { roleId_permissionId: { roleId: makerRole.id, permissionId: arPermission.id } },
    });
    await assert.rejects(() => clientFinance.exportAccountsReceivable({ auth: arAuth }, project.id), ForbiddenException);
    await assert.rejects(() => payments.unappliedCustomerReceipts(receiptAuth, project.id, receiptDate, receiptDate), ForbiddenException);
    await assert.rejects(() => payments.exportUnappliedCustomerReceipts({ auth: receiptAuth }, project.id, receiptDate, receiptDate), ForbiddenException);
    const arExports = await prisma.auditLog.findMany({
      where: { companyId: company.id, action: 'EXPORT_ACCOUNTS_RECEIVABLE' },
    });
    assert.equal(arExports.length, 1);
    assert.equal(arExports[0]?.actorUserId, maker.id);
    assert.equal(arExports[0]?.entityId, project.id);
    assert.deepEqual(arExports[0]?.newValues, { rowCount: 1, currencies: ['THB'] });
    const cashPermission = await prisma.permission.findUniqueOrThrow({ where: { permissionCode: 'finance.payment.view' } });
    await prisma.rolePermission.delete({
      where: { roleId_permissionId: { roleId: makerRole.id, permissionId: cashPermission.id } },
    });
    try {
      await assert.rejects(() => cashService.exportProjectCashFlow({ auth: cashAuth }, project.id), ForbiddenException);
    } finally {
      await prisma.rolePermission.create({ data: { roleId: makerRole.id, permissionId: cashPermission.id } });
    }
    const cashExports = await prisma.auditLog.findMany({
      where: { companyId: company.id, action: 'EXPORT_PROJECT_CASH_FLOW' },
    });
    assert.equal(cashExports.length, 1);
    assert.equal(cashExports[0]?.actorUserId, maker.id);
    assert.equal(cashExports[0]?.entityId, project.id);
    assert.deepEqual(cashExports[0]?.newValues, {
      rowCount: 1, currencyCode: 'THB',
      fromDate: '2026-10-04T00:00:00.000Z', toDateExclusive: '2026-10-05T00:00:00.000Z',
    });

    await assert.rejects(
      () =>
        payments.addAllocation(
          { auth: makerAuth },
          losingPayment.id,
          {
            targetType: 'CLIENT_INVOICE',
            targetId: clientApproved.id,
            amount: new Decimal('1.00'),
            actionKey: randomUUID(),
          },
        ),
      (error: unknown) => error instanceof UnprocessableEntityException,
    );

    await assert.rejects(
      () =>
        prisma.$executeRawUnsafe(
          'DELETE FROM "payments" WHERE "id" = $1::uuid',
          approvedReceipt.id,
        ),
      /PAYMENT_HISTORY_DELETE_FORBIDDEN/,
    );

    // ACC03/04 atomic receipt draft from a newly approved customer invoice.
    const receiptSource = await clientFinance.create({ auth: makerAuth }, project.id, {
      customerId: customer.id, invoiceDate: new Date('2026-10-06T00:00:00.000Z'),
      createKey: randomUUID(), lines: [{ description: 'Atomic receipt fixture', amount: new Decimal('20.00') }],
    });
    await clientFinance.submit({ auth: makerAuth }, receiptSource.id, clientWorkflow.workflowCode, randomUUID());
    await clientFinance.approve({ auth: checkerAuth }, receiptSource.id, randomUUID(), 'Approve atomic receipt source');
    const allocatedAuth = { ...arAuth, permissions: ['finance.payment.view', 'finance.payment.create', 'finance.payment.edit'] };
    const allocatedInput = {
      direction: 'INBOUND' as const, paymentDate: new Date('2026-10-06T00:00:00.000Z'),
      customerId: customer.id, amount: new Decimal('15.00'), createKey: randomUUID(),
    };
    const allocatedTarget = { targetType: 'CLIENT_INVOICE' as const, targetId: receiptSource.id };
    const initialCount = await prisma.payment.count({ where: { companyId: company.id } });
    await assert.rejects(() => payments.createAllocated({ auth: allocatedAuth }, project.id,
      { ...allocatedInput, amount: new Decimal('21.00'), createKey: randomUUID() }, allocatedTarget), ConflictException);
    assert.equal(await prisma.payment.count({ where: { companyId: company.id } }), initialCount);
    const allocated = await payments.createAllocated({ auth: allocatedAuth }, project.id, allocatedInput, allocatedTarget);
    assert.equal(allocated.state, 'DRAFT');
    assert.equal(allocated.clientAllocations.length, 1);
    assert.equal(allocated.clientAllocations[0]?.allocatedAmount.toFixed(2), '15.00');
    assert.equal((await payments.createAllocated({ auth: allocatedAuth }, project.id, allocatedInput, allocatedTarget)).id, allocated.id);
    await assert.rejects(() => payments.createAllocated({ auth: allocatedAuth }, project.id,
      { ...allocatedInput, amount: new Decimal('14.00') }, allocatedTarget), ConflictException);
    // Existing Draft reservations are part of the capacity ceiling, not only approved receipts.
    await assert.rejects(() => payments.createAllocated({ auth: allocatedAuth }, project.id,
      { ...allocatedInput, amount: new Decimal('6.00'), createKey: randomUUID() }, allocatedTarget), ConflictException);
    await assert.rejects(() => payments.createAllocated({ auth: allocatedAuth }, project.id,
      allocatedInput, { ...allocatedTarget, targetId: crossProjectClientApproved.id }), ConflictException);
    await assert.rejects(() => payments.createAllocated({ auth: allocatedAuth }, project.id,
      { ...allocatedInput, createKey: randomUUID() }, { ...allocatedTarget, targetId: crossProjectClientApproved.id }), UnprocessableEntityException);
    const paymentEdit = await prisma.permission.findUniqueOrThrow({ where: { permissionCode: 'finance.payment.edit' } });
    await prisma.rolePermission.delete({ where: { roleId_permissionId: { roleId: makerRole.id, permissionId: paymentEdit.id } } });
    try {
      // Even an exact retry must recheck live permissions.
      await assert.rejects(() => payments.createAllocated({ auth: allocatedAuth }, project.id, allocatedInput, allocatedTarget), ForbiddenException);
    } finally {
      await prisma.rolePermission.create({ data: { roleId: makerRole.id, permissionId: paymentEdit.id } });
    }
    assert.equal(await prisma.payment.count({ where: { companyId: company.id } }), initialCount + 1);
    assert.equal(await prisma.auditLog.count({ where: { companyId: company.id, entityId: allocated.id,
      action: { in: ['CREATE_DRAFT', 'ADD_ALLOCATION'] } } }), 2);

    // Round 3 delta: same canonical transaction, no new accounting or approval state.
    const runSession = await prisma.userSession.create({
      data: {userId:maker.id,tokenHash:sha256Hex(randomOpaqueToken()),csrfTokenHash:'c'.repeat(64),
        expiresAt:new Date(Date.now()+60_000)},
    });
    const runAuth = {...makerAuth,sessionId:runSession.id,csrfTokenHash:runSession.csrfTokenHash,
      permissions:['finance.payment.view','finance.payment.submit']};
    const runDrafts = await Promise.all([1,2].map(() => payments.create({auth:makerAuth},project.id,{
      ...outboundInput,amount:new Decimal('1.00'),createKey:randomUUID(),
    })));
    const runDetails = await Promise.all(runDrafts.map(row=>payments.get(runAuth,row.id)));
    const runMembers = runDetails.map(row=>({paymentId:row.id,expectedReviewPin:row.reviewPin})).sort((a,b)=>a.paymentId.localeCompare(b.paymentId));
    const runKey = randomUUID();
    const runInput = {workflowCode:paymentWorkflow.workflowCode,actionKey:runKey,members:runMembers};
    // Change the second member after review: the first member and all replay/audit writes must roll back.
    const reviewedHeader=runMembers[1]!;
    await payments.update({auth:makerAuth},reviewedHeader.paymentId,{reference:'Changed after run review'},reviewedHeader.expectedReviewPin);
    const headerAuditBefore=await prisma.auditLog.count({where:{companyId:company.id,entityType:'PAYMENT',entityId:reviewedHeader.paymentId,action:'UPDATE_DRAFT'}});
    await assert.rejects(()=>payments.update({auth:makerAuth},reviewedHeader.paymentId,{reference:'Stale overwrite'},reviewedHeader.expectedReviewPin),ConflictException);
    assert.equal((await payments.get(runAuth,reviewedHeader.paymentId)).reference,'Changed after run review');
    assert.equal(await prisma.auditLog.count({where:{companyId:company.id,entityType:'PAYMENT',entityId:reviewedHeader.paymentId,action:'UPDATE_DRAFT'}}),headerAuditBefore);
    await assert.rejects(()=>payments.submitRun({auth:runAuth},project.id,runInput),ConflictException);
    assert.equal(await prisma.payment.count({where:{id:{in:runMembers.map(m=>m.paymentId)},state:'DRAFT',approvalInstanceId:null}}),2);
    assert.equal(await prisma.financeActionReplay.count({where:{companyId:company.id,userId:maker.id,actionKey:runKey}}),0);
    assert.equal(await prisma.auditLog.count({where:{companyId:company.id,entityId:project.id,action:'PAYMENT_RUN_SUBMIT'}}),0);
    const reviewed = await Promise.all(runMembers.map(async m=>({paymentId:m.paymentId,expectedReviewPin:(await payments.get(runAuth,m.paymentId)).reviewPin})));
    const exactRun = {...runInput,members:reviewed};
    const submittedRun = await payments.submitRun({auth:runAuth},project.id,exactRun);
    assert.equal(submittedRun.replayed,false);
    assert.equal(submittedRun.rows.length,2);
    assert.ok(submittedRun.rows.every(row=>row.state==='SUBMITTED'&&row.approvalInstanceId));
    assert.equal(new Set(submittedRun.rows.map(row=>row.approvalInstanceId)).size,2);
    assert.equal((await payments.submitRun({auth:runAuth},project.id,{...exactRun,members:[...reviewed].reverse()})).replayed,true);
    await assert.rejects(()=>payments.submitRun({auth:runAuth},project.id,{...exactRun,members:[reviewed[0]]}),ConflictException);
    assert.equal(await prisma.auditLog.count({where:{companyId:company.id,entityId:project.id,action:'PAYMENT_RUN_SUBMIT'}}),1);
    const firstRunId = reviewed[0]!.paymentId;
    const submittedReview = await payments.get(checkerAuth,firstRunId);
    const decideKey = randomUUID();
    await assert.rejects(()=>payments.approve({auth:checkerAuth},firstRunId,decideKey,'Reviewed run payment','0'.repeat(64)),ConflictException);
    assert.equal((await payments.get(checkerAuth,firstRunId)).state,'SUBMITTED');
    const decided = await payments.approve({auth:checkerAuth},firstRunId,decideKey,'Reviewed run payment',submittedReview.reviewPin);
    assert.equal(decided.state,'APPROVED');
    assert.equal((await payments.approve({auth:checkerAuth},firstRunId,decideKey,'Reviewed run payment',submittedReview.reviewPin)).state,'APPROVED');
    assert.equal((await payments.get(checkerAuth,reviewed[1]!.paymentId)).state,'SUBMITTED');
    // Round 4: new durable group retrieval and live permission checks.
    const history=await payments.recentRuns({auth:runAuth},project.id);
    assert.equal(history.projectId,project.id);
    assert.equal(history.hasMore,false);
    assert.equal(history.runs.length,1);
    assert.equal(history.runs[0]?.workflowCode,paymentWorkflow.workflowCode);
    assert.deepEqual(history.runs[0]?.members.map(m=>[m.paymentId,m.state]),[[firstRunId,'APPROVED'],[reviewed[1]!.paymentId,'SUBMITTED']]);
    assert.ok(!JSON.stringify(history).includes(runKey));
    assert.ok(!JSON.stringify(history).includes(submittedRun.rows[0]!.approvalInstanceId!));
    await assert.rejects(()=>payments.recentRuns({auth:{...runAuth,permissions:[]}},project.id),ForbiddenException);
    assert.equal((await payments.recentRuns({auth:runAuth},otherProject.id)).runs.length,0);
    // Round 6: exercise actual committed groups beyond the first page, using
    // the same canonical submission service and disposable authorized fixture.
    const initialGroupId=history.runs[0]!.id;
    assert.equal((await payments.recentRuns({auth:runAuth},project.id,initialGroupId)).runs.length,0);
    await assert.rejects(()=>payments.recentRuns({auth:runAuth},otherProject.id,initialGroupId));
    await assert.rejects(()=>payments.recentRuns({auth:runAuth},project.id,'malformed'),UnprocessableEntityException);
    await prisma.userSession.update({where:{id:runSession.id},data:{expiresAt:new Date(Date.now()+300_000)}});
    const expectedPaymentIds=new Set(reviewed.map(m=>m.paymentId));
    for(let i=0;i<20;i++){
      const draft=await payments.create({auth:makerAuth},project.id,{...outboundInput,amount:new Decimal('1.00'),createKey:randomUUID()});
      const detail=await payments.get(runAuth,draft.id);
      await payments.submitRun({auth:runAuth},project.id,{workflowCode:paymentWorkflow.workflowCode,actionKey:randomUUID(),members:[{paymentId:detail.id,expectedReviewPin:detail.reviewPin}]});
      expectedPaymentIds.add(detail.id);
    }
    const latest=await payments.recentRuns({auth:runAuth},project.id);
    assert.equal(latest.runs.length,20);assert.equal(latest.hasMore,true);
    const anchor=latest.runs.at(-1)!.id;
    const older=await payments.recentRuns({auth:runAuth},project.id,anchor);
    assert.equal(older.runs.length,1);assert.equal(older.hasMore,false);
    const all=[...latest.runs,...older.runs];
    assert.equal(new Set(all.map(r=>r.id)).size,21);
    assert.deepEqual(new Set(all.flatMap(r=>r.members.map(m=>m.paymentId))),expectedPaymentIds);
    assert.equal((await payments.recentRuns({auth:runAuth},project.id,older.runs[0]!.id)).runs.length,0);
    await prisma.userSession.update({where:{id:runSession.id},data:{revokedAt:new Date()}});
    await assert.rejects(()=>payments.recentRuns({auth:runAuth},project.id),ForbiddenException);
    await assert.rejects(()=>payments.submitRun({auth:runAuth},project.id,exactRun),ForbiddenException);

    const auditRows = await prisma.auditLog.findMany({
      where: { companyId: company.id, entityType: 'PAYMENT' },
    });
    assert.ok(auditRows.some((row) => row.action === 'CREATE_DRAFT'));
    assert.ok(auditRows.some((row) => row.action === 'ADD_ALLOCATION'));
    assert.ok(auditRows.some((row) => row.action === 'SUBMIT'));
    assert.ok(auditRows.some((row) => row.action === 'APPROVE'));
    assert.ok(auditRows.some((row) => row.action === 'CANCEL'));

    // Use the already fully allocated draft and the previously approved receipt.
    // Each proposed journal is supplied independently of the reviewed line amounts.
    await payments.submit({auth: makerAuth}, allocated.id, paymentWorkflow.workflowCode, randomUUID());
    const secondReceipt = await payments.approve({auth: checkerAuth}, allocated.id, randomUUID(), 'Disposable journal batch receipt');
    assert.equal(secondReceipt.state, 'APPROVED');
    const syntheticLedgerPermission = await prisma.permission.findUniqueOrThrow({where: {permissionCode: 'accounting.synthetic.view'}});
    const syntheticDraftPermission = await prisma.permission.upsert({
      where: {permissionCode: 'accounting.synthetic.draft'},
      create: {permissionCode: 'accounting.synthetic.draft', moduleCode: 'accounting'}, update: {},
    });
    const batchPermissions = [arPermission.id, exportPermission.id, syntheticLedgerPermission.id, syntheticDraftPermission.id];
    await prisma.rolePermission.createMany({data: batchPermissions.map(permissionId => ({roleId: makerRole.id, permissionId}))});
    const batchEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'test';
    try {
      const scope = {companyId: company.id, projectId: project.id};
      const batchAuth = {...receiptAuth, permissions: [...receiptAuth.permissions, 'finance.ap.view', 'accounting.synthetic.view', 'accounting.synthetic.draft']};
      const rule = await prisma.glRuleRevision.findFirstOrThrow({where: {companyId: company.id, ruleCode: 'SYNTHETIC-RECEIPT'}});
      const period = await prisma.glPeriod.findFirstOrThrow({where: {companyId: company.id, startDate: new Date('2027-01-01')}});
      const accounts = await prisma.glAccount.findMany({where: {companyId: company.id, code: {in: ['SYN-CASH', 'SYN-AR']}}});
      const debitAccountId = accounts.find(account => account.code === 'SYN-CASH')!.id;
      const creditAccountId = accounts.find(account => account.code === 'SYN-AR')!.id;
      const selection = {periodId: period.id, fixturePostingDate: '2027-01-05'};
      const entries: Array<Parameters<typeof reviewCurrentSyntheticSettlementJournalBatch>[5][number]> = [];
      for (const {paymentId, amount} of [
        {paymentId: approvedReceipt.id, amount: '50.00'}, {paymentId: secondReceipt.id, amount: '15.00'},
      ]) {
        const fixture = {
          ...scope, paymentId,
          mapping: {companyId: company.id, revisionId: rule.id, debitAccountId, creditAccountId,
            direction: 'INBOUND' as const, fixtureOnly: true as const},
        };
        const boundary = await readSyntheticSettlementLedgerBoundary(prisma, access, batchAuth, fixture, selection);
        const proposed: SyntheticSettlementJournalDraft = {
          ...selection, paymentId, draftId: randomUUID(), ruleRevisionId: rule.id, currencyCode: 'THB',
          fixture: 'DISPOSABLE_SETTLEMENT_JOURNAL_DRAFT_ONLY', boundaryReviewPin: boundary.reviewPin,
          lines: [
            {...scope, lineId: randomUUID(), accountId: debitAccountId, side: 'DEBIT', amount},
            {...scope, lineId: randomUUID(), accountId: creditAccountId, side: 'CREDIT', amount},
          ],
        };
        entries.push({fixture, proposed});
      }
      const journalCount = () => Promise.all([
        prisma.glJournal.count({where: {companyId: company.id}}),
        prisma.glJournalDraft.count({where: {companyId: company.id}}),
      ]);
      const before = await journalCount();
      const batch = (input = entries, pin?: string) =>
        reviewCurrentSyntheticSettlementJournalBatch(prisma, access, batchAuth, project.id, selection, input, pin);
      const reviewedBatch = await batch();
      assert.equal(reviewedBatch.draftCount, 2);
      assert.equal(reviewedBatch.totalDebit, '65.00');
      assert.equal(reviewedBatch.totalCredit, '65.00');
      assert.equal(reviewedBatch.inboundTotal, '65.00');
      assert.equal(reviewedBatch.outboundTotal, '0.00');
      assert.deepEqual(reviewedBatch.accountMovements.find(row => row.accountId === debitAccountId), {accountId: debitAccountId, debit: '65.00', credit: '0.00'});
      assert.deepEqual(reviewedBatch.accountMovements.find(row => row.accountId === creditAccountId), {accountId: creditAccountId, debit: '0.00', credit: '65.00'});
      assert.deepEqual(reviewedBatch.invoiceBalances.find(row => row.invoiceId === receiptSource.id), {
        kind: 'AR', invoiceId: receiptSource.id, invoiceAmount: '20.00', selectedBatchAllocated: '15.00',
        otherApprovedAllocated: '0.00', approvedAllocated: '15.00', outstandingAmount: '5.00',
      });
      assert.equal(reviewedBatch.invoiceBalances.find(row => row.invoiceId === clientApproved.id)?.selectedBatchAllocated, '50.00');
      assert.equal(reviewedBatch.postingAuthorized, false);
      assert.deepEqual(await batch([...entries].reverse(), reviewedBatch.reviewPin), reviewedBatch);
      await assert.rejects(() => batch([entries[0]!, entries[0]!]), /JOURNAL_BATCH_HOLD/);
      await assert.rejects(() => batch([entries[0]!], reviewedBatch.reviewPin), /JOURNAL_BATCH_HOLD/);
      assert.deepEqual(await journalCount(), before);

      const ledger = new SyntheticLedgerService(prisma, new AuditService(prisma), {
        companyId: company.id, ruleRevisionId: rule.id, projectIds: [project.id],
      });
      const save = (expectedVersion: number, amount: string) => ledger.saveDraft(batchAuth, {
        draftId: randomUUID(), expectedVersion,
        command: {sourceEventKey: `SYNTHETIC:${secondReceipt.id}`, periodId: period.id,
          ruleRevisionId: rule.id, postingDate: selection.fixturePostingDate, lines: [
            {projectId: project.id, accountId: debitAccountId, side: 'DEBIT', amount},
            {projectId: project.id, accountId: creditAccountId, side: 'CREDIT', amount},
          ]},
      });
      const persisted = (id: string, pin?: string, fixture = entries[1]!.fixture) =>
        reviewPersistedSyntheticSettlementJournalDraft(prisma, access, batchAuth, fixture, selection, id, pin);
      const first = await save(0, '15.00');
      const firstReview = await persisted(first.id);
      assert.equal(firstReview.draftVersion, 1);
      assert.equal(firstReview.totalDebit, '15.00');
      assert.equal(firstReview.journalPosted, false);
      assert.deepEqual(await persisted(first.id, firstReview.reviewPin), firstReview);
      await assert.rejects(() => persisted(first.id, undefined, entries[0]!.fixture), /PERSISTED_SETTLEMENT_JOURNAL_HOLD/);

      const payableDraft = await payments.createAllocated({auth: allocatedAuth}, project.id, {
        ...outboundInput, amount: new Decimal('10.00'), createKey: randomUUID(),
      }, {targetType: 'SUPPLIER_INVOICE', targetId: supplierApproved.id});
      await payments.submit({auth: makerAuth}, payableDraft.id, paymentWorkflow.workflowCode, randomUUID());
      const payable = await payments.approve({auth: checkerAuth}, payableDraft.id, randomUUID(), 'Disposable supplier settlement');
      const payableRule = await prisma.glRuleRevision.findFirstOrThrow({where: {companyId: company.id, ruleCode: 'SYNTHETIC-SETTLEMENT'}});
      const payableAccount = await prisma.glAccount.findUniqueOrThrow({where: {companyId_code: {companyId: company.id, code: 'SYN-AP'}}});
      const payableFixture = {...scope, paymentId: payable.id, mapping: {companyId: company.id,
        revisionId: payableRule.id, direction: 'OUTBOUND' as const, fixtureOnly: true as const,
        debitAccountId: payableAccount.id, creditAccountId: debitAccountId}};
      const savedPayable = await new SyntheticLedgerService(prisma, new AuditService(prisma), {
        companyId: company.id, ruleRevisionId: payableRule.id, projectIds: [project.id],
      }).saveDraft(batchAuth, {draftId: randomUUID(), expectedVersion: 0, command: {
        sourceEventKey: `SYNTHETIC:${payable.id}`, periodId: period.id, ruleRevisionId: payableRule.id,
        postingDate: selection.fixturePostingDate, lines: [
          {projectId: project.id, accountId: payableAccount.id, side: 'DEBIT', amount: '10.00'},
          {projectId: project.id, accountId: debitAccountId, side: 'CREDIT', amount: '10.00'},
        ],
      }});
      const savedEntries = [{fixture: payableFixture, draftId: savedPayable.id}, {fixture: entries[1]!.fixture, draftId: first.id}];
      const savedBatch = (input = savedEntries, pin?: string, actor = batchAuth) =>
        reviewPersistedSyntheticSettlementJournalBatch(prisma, access, actor, project.id, selection, input, pin);
      const mixed = await savedBatch();
      assert.equal(mixed.draftCount, 2);
      assert.equal(mixed.totalDebit, '25.00');
      assert.equal(mixed.totalCredit, '25.00');
      assert.equal(mixed.outboundTotal, '10.00');
      assert.equal(mixed.inboundTotal, '15.00');
      assert.equal(mixed.accountMovements.length, 3);
      assert.deepEqual(mixed.accountMovements.find(row => row.accountId === debitAccountId), {accountId: debitAccountId, debit: '15.00', credit: '10.00'});
      assert.deepEqual(mixed.accountMovements.find(row => row.accountId === payableAccount.id), {accountId: payableAccount.id, debit: '10.00', credit: '0.00'});
      assert.deepEqual(mixed.accountMovements.find(row => row.accountId === creditAccountId), {accountId: creditAccountId, debit: '0.00', credit: '15.00'});
      assert.equal(mixed.invoiceBalances.length, 2);
      assert.equal(mixed.invoiceBalances.find(row => row.kind === 'AP')?.invoiceId, supplierApproved.id);
      assert.equal(mixed.invoiceBalances.find(row => row.kind === 'AP')?.selectedBatchAllocated, '10.00');
      assert.equal(mixed.invoiceBalances.find(row => row.kind === 'AR')?.selectedBatchAllocated, '15.00');
      assert.equal(mixed.journalPosted, false);
      assert.deepEqual(await savedBatch([...savedEntries].reverse(), mixed.reviewPin), mixed);
      await assert.rejects(() => savedBatch([savedEntries[0]!, savedEntries[0]!]), /PERSISTED_SETTLEMENT_JOURNAL_BATCH_HOLD/);
      await assert.rejects(() => savedBatch([savedEntries[1]!], mixed.reviewPin), /PERSISTED_SETTLEMENT_JOURNAL_BATCH_HOLD/);
      await assert.rejects(() => savedBatch(savedEntries, mixed.reviewPin, {
        ...batchAuth, permissions: batchAuth.permissions.filter(code => code !== 'finance.ap.view'),
      }), /SYNTHETIC_SETTLEMENT_DRAFT_HOLD/);

      const mismatched = await save(1, '14.99');
      await assert.rejects(() => persisted(first.id, firstReview.reviewPin), /PERSISTED_SETTLEMENT_JOURNAL_HOLD/);
      await assert.rejects(() => savedBatch(savedEntries, mixed.reviewPin), /PERSISTED_SETTLEMENT_JOURNAL_HOLD/);
      await assert.rejects(() => persisted(mismatched.id), /SETTLEMENT_JOURNAL_DRAFT_HOLD/);
      const corrected = await save(2, '15.00');
      await assert.rejects(() => persisted(corrected.id, firstReview.reviewPin), /PERSISTED_SETTLEMENT_JOURNAL_HOLD/);
      const correctedReview = await persisted(corrected.id);
      assert.equal(correctedReview.draftVersion, 3);
      assert.equal(correctedReview.totalCredit, '15.00');
      assert.equal(correctedReview.postingAuthorized, false);
      const revisedEntries = [savedEntries[0]!, {...savedEntries[1]!, draftId: corrected.id}];
      await assert.rejects(() => savedBatch(revisedEntries, mixed.reviewPin), /PERSISTED_SETTLEMENT_JOURNAL_BATCH_HOLD/);
      const revisedBatch = await savedBatch(revisedEntries);
      assert.equal(revisedBatch.totalDebit, mixed.totalDebit);
      const afterSaves = [before[0], before[1] + 4];
      assert.deepEqual(await journalCount(), afterSaves);
      // The next coherent batch now persists its own draft lines directly
      // from the current approved AP/AR sources, in one transaction.
      const commands = await Promise.all([
        {fixture: payableFixture, expectedVersion: 1},
        {fixture: entries[1]!.fixture, expectedVersion: 3},
      ].map(async entry => ({...entry, draftId: randomUUID(),
        expectedBoundaryReviewPin: (await readSyntheticSettlementLedgerBoundary(prisma, access, batchAuth, entry.fixture, selection)).reviewPin
      })));
      commands.sort((a,b)=>a.fixture.paymentId.localeCompare(b.fixture.paymentId));
      const batchSave = (input=commands, actor=batchAuth) =>
        saveCurrentSyntheticSettlementJournalBatch(prisma,access,actor,project.id,selection,input);
      const draftSaveAuditCount=()=>prisma.auditLog.count({where:{companyId:company.id,entityType:'GL_SYNTHETIC_DRAFT',action:'SAVE'}});
      const saveAuditBefore=await draftSaveAuditCount();
      await assert.rejects(()=>batchSave([commands[0]!,{...commands[1]!,expectedVersion:commands[1]!.expectedVersion+1}]));
      assert.deepEqual(await journalCount(),afterSaves);
      assert.equal(await draftSaveAuditCount(),saveAuditBefore);
      await assert.rejects(()=>batchSave([commands[0]!,{...commands[1]!,expectedBoundaryReviewPin:'0'.repeat(64)}]),/BATCH_SAVE_HOLD/);
      await assert.rejects(()=>batchSave([commands[0]!,commands[0]!]),/BATCH_SAVE_HOLD/);
      await assert.rejects(()=>batchSave(commands,{...batchAuth,permissions:batchAuth.permissions.filter(code=>code!=='accounting.synthetic.draft')}),/BATCH_SAVE_HOLD/);
      const committedBatch=await batchSave();
      assert.equal(committedBatch.state,'SYNTHETIC_SETTLEMENT_DRAFT_BATCH_SAVED');
      assert.equal(committedBatch.totalDebit,'25.00');assert.equal(committedBatch.totalCredit,'25.00');
      assert.equal(committedBatch.postingAuthorized,false);assert.equal(committedBatch.bankSettlementVerified,false);
      assert.equal(committedBatch.receipts.length,2);
      const recoverBatch=(input=commands,pin=committedBatch.reviewPin,actor=batchAuth)=>
        recoverCurrentSyntheticSettlementJournalBatch(prisma,access,actor,project.id,selection,input,pin);
      const recovery=await recoverBatch([...commands].reverse());
      assert.deepEqual(recovery,{...committedBatch,state:'SYNTHETIC_SETTLEMENT_DRAFT_BATCH_RECOVERED',writeCount:0});
      await assert.rejects(()=>recoverBatch(commands,'0'.repeat(64)));
      await assert.rejects(()=>recoverBatch([commands[0]!]));
      await assert.rejects(()=>recoverBatch([commands[0]!,{...commands[1]!,expectedVersion:commands[1]!.expectedVersion+1}]));
      await assert.rejects(()=>recoverBatch(commands,committedBatch.reviewPin,{...batchAuth,permissions:batchAuth.permissions.filter(code=>code!=='accounting.synthetic.draft')}));
      await assert.rejects(()=>recoverBatch(commands,committedBatch.reviewPin,{...batchAuth,companyId:randomUUID()}));
      assert.deepEqual(await journalCount(),[afterSaves[0],afterSaves[1]!+2]);
      assert.equal(await draftSaveAuditCount(),saveAuditBefore+2);
      assert.deepEqual(await batchSave([...commands].reverse()),committedBatch);
      assert.deepEqual(await journalCount(),[afterSaves[0],afterSaves[1]!+2]);
      assert.equal(await draftSaveAuditCount(),saveAuditBefore+2);
      await assert.rejects(()=>savedBatch(revisedEntries,revisedBatch.reviewPin),/PERSISTED_SETTLEMENT_JOURNAL_HOLD/);
      // A batch member cannot be replayed alone or joined to a different batch.
      await assert.rejects(()=>batchSave([commands[0]!]));
      await assert.rejects(()=>batchSave([commands[0]!,{...commands[1]!,draftId:randomUUID(),expectedVersion:commands[1]!.expectedVersion+1}]));
      assert.deepEqual(await journalCount(),[afterSaves[0],afterSaves[1]!+2]);
      assert.equal(await draftSaveAuditCount(),saveAuditBefore+2);

      // Two competing batches use the SAME expected latest versions but
      // distinct new draft IDs. At most one complete transaction can win.
      const contenders=[0,1].map(()=>commands.map(c=>({...c,draftId:randomUUID(),expectedVersion:c.expectedVersion+1})));
      const competing=await Promise.allSettled(contenders.map(c=>batchSave(c)));
      const winnerIndex=competing.findIndex(r=>r.status==='fulfilled');
      assert.equal(competing.filter(r=>r.status==='fulfilled').length,1);
      assert.equal(competing.filter(r=>r.status==='rejected').length,1);
      const winner=competing[winnerIndex]!;
      assert.equal(winner.status,'fulfilled');
      if(winner.status!=='fulfilled')throw Error('SETTLEMENT_BATCH_RACE_HOLD');
      const losingIds=contenders[1-winnerIndex]!.map(c=>c.draftId);
      assert.equal(await prisma.glJournalDraft.count({where:{companyId:company.id,id:{in:losingIds}}}),0);
      assert.equal(await prisma.auditLog.count({where:{companyId:company.id,entityType:'GL_SYNTHETIC_DRAFT',action:'SAVE',entityId:{in:losingIds}}}),0);
      assert.deepEqual(await batchSave([...contenders[winnerIndex]!].reverse()),winner.value);
      await assert.rejects(()=>batchSave(contenders[1-winnerIndex]!));
      assert.deepEqual(await journalCount(),[afterSaves[0],afterSaves[1]!+4]);
      assert.equal(await draftSaveAuditCount(),saveAuditBefore+4);
      const latestSaved=contenders[winnerIndex]!.map(c=>({fixture:c.fixture,draftId:c.draftId}));
      const latestReview=await savedBatch(latestSaved);
      await assert.rejects(()=>recoverBatch()); // original batch is superseded
      assert.deepEqual(await recoverBatch(contenders[winnerIndex]!,winner.value.reviewPin),
        {...winner.value,state:'SYNTHETIC_SETTLEMENT_DRAFT_BATCH_RECOVERED',writeCount:0});
      assert.equal(latestReview.totalDebit,'25.00');
      await payments.cancel({auth: makerAuth}, secondReceipt.id, randomUUID(), 'Disposable journal batch stale source');
      await assert.rejects(() => batch(entries, reviewedBatch.reviewPin), /SYNTHETIC_SETTLEMENT_DRAFT_HOLD/);
      await assert.rejects(() => persisted(corrected.id, correctedReview.reviewPin), /SYNTHETIC_SETTLEMENT_DRAFT_HOLD/);
      // Use latest immutable batch members: superseded draft IDs can fail before
      // the cancelled payment is inspected, depending on random payment ID order.
      await assert.rejects(() => savedBatch(latestSaved, latestReview.reviewPin), /SYNTHETIC_SETTLEMENT_DRAFT_HOLD/);
      await assert.rejects(()=>batchSave(),/SYNTHETIC_SETTLEMENT_DRAFT_HOLD/);
      await assert.rejects(()=>recoverBatch(contenders[winnerIndex]!,winner.value.reviewPin),/SYNTHETIC_SETTLEMENT_DRAFT_HOLD/);
      assert.equal(await draftSaveAuditCount(),saveAuditBefore+4);
      console.log('ACC05_EXACT_SETTLEMENT_BATCH_READBACK_NATIVE_PASS');
      assert.deepEqual(await journalCount(), [afterSaves[0],afterSaves[1]!+4]);
    } finally {
      if (batchEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = batchEnv;
      await prisma.rolePermission.deleteMany({where: {roleId: makerRole.id, permissionId: {in: batchPermissions}}});
    }

    // Real canonical AP/AR Finance writer: fresh source invoices, no synthetic
    // journal posting, no altered existing fixture balances.
    const splitSourceIds: {ap:string[];ar:string[]}={ap:[],ar:[]};
    for(let index=0;index<2;index++){
      const ap=await supplierFinance.createInvoice({auth:makerAuth},project.id,{
        supplierId:supplier.id,supplierReference:'SPLIT-'+suffix+'-'+index,
        invoiceDate:new Date('2026-10-07T00:00:00.000Z'),createKey:randomUUID(),
        lines:[{description:'Split payable',amount:new Decimal('20.00')}],
      });
      await supplierFinance.submit({auth:makerAuth},ap.id,supplierWorkflow.workflowCode,randomUUID());
      await supplierFinance.approve({auth:checkerAuth},ap.id,randomUUID(),'Split payable source');
      splitSourceIds.ap.push(ap.id);
      const ar=await clientFinance.create({auth:makerAuth},project.id,{
        customerId:customer.id,invoiceDate:new Date('2026-10-07T00:00:00.000Z'),createKey:randomUUID(),
        lines:[{description:'Split receivable',amount:new Decimal('20.00')}],
      });
      await clientFinance.submit({auth:makerAuth},ar.id,clientWorkflow.workflowCode,randomUUID());
      await clientFinance.approve({auth:checkerAuth},ar.id,randomUUID(),'Split receivable source');
      splitSourceIds.ar.push(ar.id);
    }
    const splitSession=await prisma.userSession.create({data:{userId:maker.id,
      tokenHash:sha256Hex(randomOpaqueToken()),csrfTokenHash:'f'.repeat(64),expiresAt:new Date(Date.now()+300_000)}});
    const splitAuth={...allocatedAuth,sessionId:splitSession.id,csrfTokenHash:splitSession.csrfTokenHash};
    for(const kind of ['ap','ar'] as const){
      const ids=splitSourceIds[kind].sort();
      const targetType=kind==='ap'?'SUPPLIER_INVOICE':'CLIENT_INVOICE';
      const draftInput={...(kind==='ap'?outboundInput:allocatedInput),amount:new Decimal('10.00'),createKey:randomUUID()};
      const targets=ids.map((targetId,i)=>({targetType,targetId,amount:i===0?'4.11':'5.89'}));
      const count=async()=>[
        await prisma.payment.count({where:{companyId:company.id}}),
        await prisma.auditLog.count({where:{companyId:company.id,entityType:'PAYMENT',action:{in:['CREATE_DRAFT','ADD_ALLOCATION']}}}),
        await prisma.supplierPaymentAllocation.count({where:{supplierInvoiceId:{in:ids}}}),
        await prisma.clientReceiptAllocation.count({where:{clientInvoiceId:{in:ids}}}),
        (await prisma.numberSequence.findFirstOrThrow({where:{companyId:company.id,sequenceCode:'PAYMENT'}})).nextValue,
      ];
      const before=await count();
      const badTargets=ids.map((targetId,i)=>({targetType,targetId,amount:i===0?'1.00':'21.00'}));
      // The first allocation succeeds before the sorted second source exceeds
      // its ceiling; all changes, including the draft and audit, must roll back.
      await assert.rejects(()=>payments.createAllocatedSplit({auth:splitAuth},project.id,
        {...draftInput,amount:new Decimal('22.00')},badTargets),ConflictException);
      assert.deepEqual(await count(),before);
      if(kind==='ar'){
        await assert.rejects(()=>payments.createAllocatedSplit({auth:splitAuth},project.id,draftInput,
          [targets[0]!,{...targets[1]!,targetId:crossProjectClientApproved.id}]),UnprocessableEntityException);
        assert.deepEqual(await count(),before);
      }
      const row=await payments.createAllocatedSplit({auth:splitAuth},project.id,draftInput,[...targets].reverse());
      assert.equal(row.state,'DRAFT');
      const allocations=kind==='ap'?row.supplierAllocations.map(x=>[x.supplierInvoiceId,x.allocatedAmount.toFixed(2)]):
        row.clientAllocations.map(x=>[x.clientInvoiceId,x.allocatedAmount.toFixed(2)]);
      assert.deepEqual(allocations.sort((a,b)=>a[0]!.localeCompare(b[0]!)),targets.map(t=>[t.targetId,t.amount]));
      const committed=await count();
      assert.equal(committed[0],before[0]!+1);
      assert.equal(committed[1],before[1]!+3);
      assert.equal(committed[4],before[4]!+1);
      assert.equal((await payments.createAllocatedSplit({auth:splitAuth},project.id,draftInput,targets)).id,row.id);
      await assert.rejects(()=>payments.createAllocatedSplit({auth:splitAuth},project.id,draftInput,
          targets.map((t,i)=>({...t,amount:i===0?'4.12':'5.88'}))),ConflictException);
      await assert.rejects(()=>payments.createAllocatedSplit({auth:{...splitAuth,permissions:splitAuth.permissions.filter(p=>p!=='finance.payment.edit')}},project.id,draftInput,targets),ForbiddenException);
      assert.deepEqual(await count(),committed);
      // No paid/received balance until the existing approval workflow commits.
      const balances=()=>kind==='ap'?supplierFinance.accountsPayable(makerAuth,project.id):clientFinance.accountsReceivable(makerAuth,project.id);
      const draftBalances=(await balances()).filter(x=>ids.includes(x.id));
      assert.equal(draftBalances.length,2);
      for(const invoice of draftBalances)assert.equal(invoice.allocatedAmount.toFixed(2),'0.00');
      await payments.submit({auth:makerAuth},row.id,paymentWorkflow.workflowCode,randomUUID());
      await assert.rejects(()=>payments.approve({auth:makerApproverAuth},row.id,randomUUID()),ForbiddenException);
      await payments.approve({auth:checkerAuth},row.id,randomUUID(),'Reviewed split payment');
      const approvedRows=(await balances()).filter(x=>ids.includes(x.id));
      assert.equal(approvedRows.length,2);
      for(const target of targets){
        const invoice=approvedRows.find(x=>x.id===target.targetId)!;
        assert.equal(invoice.allocatedAmount.toFixed(2),target.amount);
        assert.equal(invoice.outstandingAmount.toFixed(2),new Decimal('20.00').minus(target.amount).toFixed(2));
      }
    }
    console.log('ACC02_ACC03_ACC04_ATOMIC_SPLIT_PAYMENT_NATIVE_PASS');
  } finally {
    await prisma.$disconnect();
  }
});

test('V1.1-E2 Supplier Invoice PO and GR-only sources must match retained invoice currency', async () => {
  // Isolated Finance source-check regression: no database mutation, migration,
  // Company default change, or historical PO currency update.
  const finance = new FinanceService(
    {} as PrismaService,
    {} as ProjectAccessService,
    {} as ApprovalService,
    {} as AuditService,
    {} as NumberSequenceService,
  ) as unknown as {
    assertLineReferences: (
      db: PrismaService,
      companyId: string,
      projectId: string,
      supplierId: string,
      invoiceCurrencyCode: string,
      line: {
        description: string;
        amount: Prisma.Decimal;
        purchaseOrderLineId?: string;
        goodsReceiptItemId?: string;
      },
    ) => Promise<void>;
  };

  async function checkSource(
    sourceCurrency: string | null,
    lineage: 'po' | 'gr' | 'both',
    invoiceCurrency = 'THB',
    scopeKind: string | null = 'SINGLE_PROJECT',
    sourceProject: string | null = 'project',
    receiptPurchaseOrderId = 'source-order',
  ) {
    const sourceOrder = {
      id: 'source-order',
      scopeKind,
      companyId: 'company',
      projectId: sourceProject,
      supplierId: 'supplier',
      cancelledAt: null,
      nextRevision: null,
      approvalInstance: { approvalState: 'APPROVED' },
      currencyCode: sourceCurrency,
    };
    const db = {
      purchaseOrderLine: {
        findFirst: async () => ({ id: 'po-line', purchaseOrder: sourceOrder }),
      },
      goodsReceiptItem: {
        findFirst: async () => ({
          purchaseOrderLineId: 'po-line',
          purchaseOrderLine: { purchaseOrder: sourceOrder },
          goodsReceipt: {
            companyId: 'company',
            projectId: 'project',
            purchaseOrderId: receiptPurchaseOrderId,
            supplierId: 'supplier',
            postedAt: new Date('2026-10-21T00:00:00Z'),
            reversedAt: null,
          },
        }),
      },
    } as unknown as PrismaService;
    await finance.assertLineReferences(
      db,
      'company',
      'project',
      'supplier',
      invoiceCurrency,
      {
        description: 'Source-linked material',
        amount: new Prisma.Decimal('100.00'),
        ...(lineage !== 'gr' ? { purchaseOrderLineId: 'po-line' } : {}),
        ...(lineage !== 'po' ? { goodsReceiptItemId: 'gr-item' } : {}),
      },
    );
  }

  for (const currency of ['SGD', null]) {
    for (const lineage of ['po', 'gr', 'both'] as const) {
      await assert.rejects(
        () => checkSource(currency, lineage),
        (error: unknown) =>
          error instanceof UnprocessableEntityException &&
          (error.getResponse() as { code?: string }).code ===
            'SUPPLIER_INVOICE_SOURCE_CURRENCY_MISMATCH',
        `Fail closed for ${String(currency)} ${lineage} source on THB invoice`,
      );
    }
  }
  for (const lineage of ['po', 'gr', 'both'] as const) {
    await checkSource('THB', lineage);
  }
  // Explicit positive scope classification; GR-only cannot bypass parent PO.
  for (const lineage of ['po', 'gr', 'both'] as const) {
    for (const kind of ['CONSOLIDATED', 'UNKNOWN', null]) {
      await assert.rejects(() => checkSource('THB', lineage, 'THB', kind), UnprocessableEntityException);
    }
    await assert.rejects(() => checkSource('THB', lineage, 'THB', 'SINGLE_PROJECT', null), UnprocessableEntityException);
    await assert.rejects(() => checkSource('THB', lineage, 'THB', 'SINGLE_PROJECT', 'foreign'), UnprocessableEntityException);
  }
  for (const lineage of ['gr','both'] as const) {
    await assert.rejects(() => checkSource('THB',lineage,'THB','SINGLE_PROJECT','project','foreign-order'), UnprocessableEntityException);
  }
  // The guard compares the *retained invoice* currency rather than imposing
  // an unapproved permanent THB-only policy.
  await checkSource('SGD', 'po', 'SGD');
  await finance.assertLineReferences(
    {} as PrismaService,
    'company',
    'project',
    'supplier',
    'THB',
    { description: 'Unlinked allowed line', amount: new Prisma.Decimal('1.00') },
  );
});

test('V1.1-E2 Finance source options use Company currency for create and retained currency for edit', async () => {
  const poWheres: unknown[] = [];
  const grWheres: unknown[] = [];
  const empty = { findMany: async () => [] };
  const db = {
    company: { findUniqueOrThrow: async () => ({ baseCurrencyCode: 'THB' }) },
    supplierInvoice: {
      findFirst: async () => ({ projectId: 'project', currencyCode: 'SGD' }),
    },
    supplier: empty,
    wbsElement: empty,
    costCode: empty,
    purchaseOrderLine: {
      findMany: async (args: { where: unknown }) => {
        poWheres.push(args.where);
        return [];
      },
    },
    goodsReceiptItem: {
      findMany: async (args: { where: unknown }) => {
        grWheres.push(args.where);
        return [];
      },
    },
  } as unknown as PrismaService;
  const access = {
    assertAccess: async () => undefined,
  } as unknown as ProjectAccessService;
  const finance = new FinanceService(
    db,
    access,
    {} as ApprovalService,
    {} as AuditService,
    {} as NumberSequenceService,
  );
  const actor = auth('company', 'maker');
  const createResponse = await finance.options(actor, 'project');
  assert.equal(createResponse.baseCurrencyCode, 'THB');
  assert.equal(
    (poWheres[0] as { purchaseOrder: { currencyCode: string } })
      .purchaseOrder.currencyCode,
    'THB',
    'Create PO options must use the current Company currency.',
  );
  assert.equal(
    (grWheres[0] as {
      purchaseOrderLine: { purchaseOrder: { currencyCode: string } };
    }).purchaseOrderLine.purchaseOrder.currencyCode,
    'THB',
    'Create GR options must use the current Company currency.',
  );

  assert.equal((poWheres[0] as {purchaseOrder:{scopeKind:string}}).purchaseOrder.scopeKind,'SINGLE_PROJECT');
  assert.deepEqual((grWheres[0] as {purchaseOrderLine:{purchaseOrder:unknown}}).purchaseOrderLine.purchaseOrder,
    {companyId:'company',projectId:'project',scopeKind:'SINGLE_PROJECT',currencyCode:'THB'});

  const editResponse = await finance.invoiceOptions(actor, 'invoice');
  assert.equal(
    editResponse.baseCurrencyCode,
    'THB',
    'Response still reports the authoritative current Company base currency.',
  );
  assert.equal(
    (poWheres[1] as { purchaseOrder: { currencyCode: string } })
      .purchaseOrder.currencyCode,
    'SGD',
    'Draft edit PO options must follow the retained invoice currency.',
  );
  assert.equal(
    (grWheres[1] as {
      purchaseOrderLine: { purchaseOrder: { currencyCode: string } };
    }).purchaseOrderLine.purchaseOrder.currencyCode,
    'SGD',
    'Draft edit GR options must follow the retained invoice currency.',
  );
});
