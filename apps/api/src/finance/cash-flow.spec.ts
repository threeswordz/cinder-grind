import assert from 'node:assert/strict';
import test from 'node:test';

import { UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { REQUIRED_PERMISSIONS_KEY } from '../authorization/permissions.decorator';
import { CashFlowController } from './cash-flow.controller';
import { cashFlowExportReconciled } from './cash-flow-export-integrity';
import {
  CashFlowSourceRow,
  deriveProjectCashFlow,
  CashFlowService,
} from './cash-flow.service';
import type {PrismaService} from '../prisma/prisma.service';
import type {ProjectAccessService} from '../projects/project-access.service';
import type {AuthenticatedUserContext} from '../auth/auth.types';

function source(
  overrides: Partial<CashFlowSourceRow> & Pick<CashFlowSourceRow, 'id'>,
): CashFlowSourceRow {
  const { id, ...rest } = overrides;
  return {
    id,
    paymentNumber: 'PAY-' + id,
    paymentDirection: 'OUTBOUND',
    paymentDate: new Date('2026-10-03T00:00:00.000Z'),
    amount: new Prisma.Decimal('100.00'),
    currencyCode: 'SGD',
    paymentMethod: null,
    reference: null,
    state: 'APPROVED',
    cancelledAt: null,
    supplier: null,
    customer: null,
    subcontractor: null,
    supplierAllocations: [],
    clientAllocations: [],
    subcontractAllocations: [],
    ...rest,
  };
}

test('V0.6-E cash-flow routes retain Payment view permission', () => {
  assert.deepEqual(
    Reflect.getMetadata(
      REQUIRED_PERMISSIONS_KEY,
      CashFlowController.prototype.projects,
    ),
    ['finance.payment.view'],
  );
  assert.deepEqual(
    Reflect.getMetadata(
      REQUIRED_PERMISSIONS_KEY,
      CashFlowController.prototype.projectCashFlow,
    ),
    ['finance.payment.view'],
  );
  assert.deepEqual(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, CashFlowController.prototype.exportProjectCashFlow), ['finance.payment.view']);
});

test('V0.6-E cash flow counts each approved Payment once independent of allocation completeness', () => {
  const result = deriveProjectCashFlow(
    [
      source({
        id: 'unallocated-outbound',
        amount: new Prisma.Decimal('100.00'),
      }),
      source({
        id: 'partial-outbound',
        amount: new Prisma.Decimal('200.00'),
        supplierAllocations: [
          {
            allocatedAmount: new Prisma.Decimal('80.00'),
            supplierInvoice: {
              id: 'si-1',
              supplierInvoiceNumber: 'SI-001',
              supplierReference: 'SUP-REF-1',
            },
          },
        ],
      }),
      source({
        id: 'full-inbound',
        paymentDirection: 'INBOUND',
        amount: new Prisma.Decimal('300.00'),
        clientAllocations: [
          {
            allocatedAmount: new Prisma.Decimal('300.00'),
            clientInvoice: {
              id: 'ci-1',
              clientInvoiceNumber: 'CI-001',
            },
          },
        ],
      }),
      source({
        id: 'cancelled',
        amount: new Prisma.Decimal('999.00'),
        state: 'CANCELLED',
        cancelledAt: new Date('2026-10-03T01:00:00.000Z'),
      }),
      source({
        id: 'not-approved',
        amount: new Prisma.Decimal('999.00'),
        state: 'SUBMITTED',
      }),
    ],
    'SGD',
  );

  assert.equal(cashFlowExportReconciled(result), true);
  assert.equal(result.rows.length, 3);
  assert.equal(result.baseCurrencyCode, 'SGD');
  assert.equal(result.rows[0]?.settlementStatus, 'UNALLOCATED');
  assert.equal(result.rows[0]?.unallocatedAmount.toFixed(2), '100.00');
  assert.equal(result.rows[1]?.settlementStatus, 'PARTIALLY_ALLOCATED');
  assert.equal(result.rows[1]?.allocatedAmount.toFixed(2), '80.00');
  assert.equal(result.rows[1]?.unallocatedAmount.toFixed(2), '120.00');
  assert.equal(result.rows[2]?.settlementStatus, 'FULLY_ALLOCATED');
  assert.equal(result.totals.inflowAmount.toFixed(2), '300.00');
  assert.equal(result.totals.outflowAmount.toFixed(2), '300.00');
  assert.equal(result.totals.netCashFlow.toFixed(2), '0.00');
});

test('V0.6-E allocation trace never changes Payment-level cash-flow amount', () => {
  const result = deriveProjectCashFlow(
    [
      source({
        id: 'trace',
        paymentDirection: 'INBOUND',
        amount: new Prisma.Decimal('500.00'),
        clientAllocations: [
          {
            allocatedAmount: new Prisma.Decimal('150.00'),
            clientInvoice: {
              id: 'ci-2',
              clientInvoiceNumber: 'CI-002',
            },
          },
          {
            allocatedAmount: new Prisma.Decimal('100.00'),
            clientInvoice: {
              id: 'ci-3',
              clientInvoiceNumber: 'CI-003',
            },
          },
        ],
      }),
    ],
    'SGD',
  );

  assert.equal(result.rows[0]?.amount.toFixed(2), '500.00');
  assert.equal(result.rows[0]?.inflowAmount.toFixed(2), '500.00');
  assert.equal(result.rows[0]?.allocatedAmount.toFixed(2), '250.00');
  assert.equal(result.rows[0]?.unallocatedAmount.toFixed(2), '250.00');
  assert.equal(result.rows[0]?.allocations.length, 2);
  assert.equal(result.totals.netCashFlow.toFixed(2), '500.00');
});


test('V0.6-E rejects included Payment currency that differs from current Company base currency', () => {
  assert.throws(
    () =>
      deriveProjectCashFlow(
        [
          source({
            id: 'historical-currency',
            currencyCode: 'SGD',
            amount: new Prisma.Decimal('125.00'),
          }),
        ],
        'USD',
      ),
    (error: unknown) => {
      if (!(error instanceof UnprocessableEntityException)) return false;
      const response = error.getResponse();
      return (
        typeof response === 'object' &&
        response !== null &&
        'code' in response &&
        response.code === 'CASH_FLOW_CURRENCY_UNSUPPORTED'
      );
    },
  );
});

test('V0.6-E ignores cancelled historical-currency Payment for cash-flow aggregation', () => {
  const result = deriveProjectCashFlow(
    [
      source({
        id: 'cancelled-historical-currency',
        currencyCode: 'SGD',
        amount: new Prisma.Decimal('125.00'),
        state: 'CANCELLED',
        cancelledAt: new Date('2026-10-03T01:00:00.000Z'),
      }),
      source({
        id: 'current-currency',
        currencyCode: 'USD',
        amount: new Prisma.Decimal('25.00'),
      }),
    ],
    'USD',
  );

  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0]?.id, 'current-currency');
  assert.equal(result.totals.outflowAmount.toFixed(2), '25.00');
});

test('ACC08 export guard rejects overallocated and unknown-direction derived reports', () => {
  const report = deriveProjectCashFlow([source({
    id: 'overallocated',
    supplierAllocations: [{
      allocatedAmount: new Prisma.Decimal('100.01'),
      supplierInvoice: { id: 'si', supplierInvoiceNumber: 'SI-1', supplierReference: 'SUP-1' },
    }],
  })], 'SGD');
  assert.equal(cashFlowExportReconciled(report), false);
  assert.equal(cashFlowExportReconciled(deriveProjectCashFlow([
    source({ id: 'unknown-direction', paymentDirection: 'UNKNOWN' }),
  ], 'SGD')), false);
});

test('ACC04 Round6 inconsistent canonical cash-flow is withheld from JSON and portfolio consumers',async()=>{
 const row={...source({id:'bad',amount:new Prisma.Decimal('10'),supplier:{id:'s',supplierCode:'S',supplierName:'Supplier'}}),companyId:'c',projectId:'p',supplierId:'s',customerId:null,subcontractorId:null,
 supplierAllocations:[{paymentId:'bad',supplierInvoiceId:'si',allocatedAmount:new Prisma.Decimal('10.01'),supplierInvoice:{id:'si',companyId:'c',projectId:'p',currencyCode:'SGD',supplierId:'s',supplierInvoiceNumber:'SI-1',supplierReference:'R'}}]};
 const db={company:{findUniqueOrThrow:async()=>({baseCurrencyCode:'SGD'})},payment:{findMany:async()=>[row]},project:{findMany:async()=>[{id:'p'}]}} as unknown as PrismaService;
 const access={assertAccess:async()=>undefined,scopeWhere:async()=>({})} as unknown as ProjectAccessService;
 const auth={companyId:'c'} as AuthenticatedUserContext;
 const service=new CashFlowService(db,access);
 const held=(e:unknown)=>e instanceof UnprocessableEntityException&&(e.getResponse() as {code?:string}).code==='CASH_FLOW_REPORT_INCONSISTENT';
 await assert.rejects(()=>service.projectCashFlow(auth,'p'),held);
 await assert.rejects(()=>service.portfolioProjectCashFlows(auth,['p']),held);
 row.supplierAllocations[0]!.allocatedAmount=new Prisma.Decimal('10');
 assert.equal((await service.projectCashFlow(auth,'p')).totals.outflowAmount.toFixed(2),'10.00');
 assert.equal((await service.portfolioProjectCashFlows(auth,['p']))[0]?.totals.outflowAmount.toFixed(2),'10.00');
});

test('ACC04 cash flow withholds cross-scope persisted allocation evidence from single Project and portfolio reads',async()=>{
 const supplier={id:'s',supplierCode:'S',supplierName:'Supplier'};
 const customer={id:'cu',customerCode:'CU',customerName:'Customer'};
 const subcontractor={id:'sc',subcontractorCode:'SC',subcontractorName:'Subcontractor'};
 const anchor={companyId:'c',projectId:'p',currencyCode:'SGD'};
 const make=()=>({
  ...source({id:'pay',supplier}),
  companyId:'c',projectId:'p',supplierId:'s' as string|null,customerId:null as string|null,subcontractorId:null as string|null,
  supplierAllocations:[{paymentId:'pay',supplierInvoiceId:'si',allocatedAmount:new Prisma.Decimal('10'),supplierInvoice:{...anchor,id:'si',supplierId:'s',supplierInvoiceNumber:'SI-1',supplierReference:'R'}}],
  clientAllocations:[] as {paymentId:string;clientInvoiceId:string;allocatedAmount:Prisma.Decimal;clientInvoice:typeof anchor&{id:string;customerId:string;clientInvoiceNumber:string}}[],
  subcontractAllocations:[] as {paymentId:string;subcontractCertificationId:string;allocatedAmount:Prisma.Decimal;subcontractCertification:typeof anchor&{id:string;certificationNumber:string;agreement:{subcontractorId:string}}}[],
 });
 let row=make();
 const db={company:{findUniqueOrThrow:async()=>({baseCurrencyCode:'SGD'})},payment:{findMany:async()=>[row]},project:{findMany:async()=>[{id:'p'}]}} as unknown as PrismaService;
 const access={assertAccess:async()=>undefined,scopeWhere:async()=>({})} as unknown as ProjectAccessService;
 const auth={companyId:'c'} as AuthenticatedUserContext;
 const service=new CashFlowService(db,access);
 const held=(e:unknown)=>e instanceof UnprocessableEntityException&&(e.getResponse() as {code?:string}).code==='CASH_FLOW_REPORT_INCONSISTENT';
 const verifyHeld=async()=>{await assert.rejects(()=>service.projectCashFlow(auth,'p'),held);await assert.rejects(()=>service.portfolioProjectCashFlows(auth,['p']),held);};
 const verifyValid=async()=>{const report=await service.projectCashFlow(auth,'p');assert.equal(report.rows[0]?.allocatedAmount.toFixed(2),'10.00');assert.equal((await service.portfolioProjectCashFlows(auth,['p'])).length,1);assert.equal(Object.hasOwn(report.rows[0]!,'companyId'),false);assert.equal(Object.hasOwn(report.rows[0]!.allocations[0]!,'paymentId'),false);};
 await verifyValid();
 for(const alter of [(r:ReturnType<typeof make>)=>r.supplierAllocations[0]!.paymentId='other',
  (r:ReturnType<typeof make>)=>r.supplierAllocations[0]!.supplierInvoiceId='other',
  (r:ReturnType<typeof make>)=>r.supplierAllocations[0]!.supplierInvoice.companyId='other',
  (r:ReturnType<typeof make>)=>r.supplierAllocations[0]!.supplierInvoice.projectId='other',
  (r:ReturnType<typeof make>)=>r.supplierAllocations[0]!.supplierInvoice.currencyCode='THB',
  (r:ReturnType<typeof make>)=>r.supplierAllocations[0]!.supplierInvoice.supplierId='other']){
  row=make();alter(row);await verifyHeld();
 }
 row=make();row.supplier=null;row.supplierId=null;row.customer=customer;row.customerId='cu';row.paymentDirection='INBOUND';row.supplierAllocations=[];
 row.clientAllocations=[{paymentId:'pay',clientInvoiceId:'ci',allocatedAmount:new Prisma.Decimal('10'),clientInvoice:{...anchor,id:'ci',customerId:'cu',clientInvoiceNumber:'CI-1'}}];
 await verifyValid();row.clientAllocations[0]!.clientInvoice.customerId='other';await verifyHeld();
 row=make();row.supplier=null;row.supplierId=null;row.subcontractor=subcontractor;row.subcontractorId='sc';row.supplierAllocations=[];
 row.subcontractAllocations=[{paymentId:'pay',subcontractCertificationId:'cert',allocatedAmount:new Prisma.Decimal('10'),subcontractCertification:{...anchor,id:'cert',certificationNumber:'CERT-1',agreement:{subcontractorId:'sc'}}}];
 await verifyValid();row.subcontractAllocations[0]!.subcontractCertification.agreement.subcontractorId='other';await verifyHeld();
});
