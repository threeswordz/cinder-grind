import {Module} from '@nestjs/common';
import {PrismaModule} from '../prisma/prisma.module';
import {AuthModule} from '../auth/auth.module';
import {AuthorizationModule} from '../authorization/authorization.module';
import {ProjectsModule} from '../projects/projects.module';
import {PrismaService} from '../prisma/prisma.service';
import {ProjectAccessService} from '../projects/project-access.service';
import {OperationalAccountingController} from './operational-accounting.controller';
import {OperationalGlRuleService} from './operational-gl-persistence';
import {OperationalGlPostingService} from './operational-gl-posting.service';
import {OperationalPaymentHandoffService} from './operational-payment-handoff.service';
import {OperationalInvoiceRuleService} from './operational-invoice-rule.service';
import {OperationalInvoiceAccrualService} from './operational-invoice-accrual.service';

import {OperationalFinancialReviewService} from './operational-financial-review.service';
import {OperationalFinancialReviewController} from './operational-financial-review.controller';

import {OperationalSettlementReviewService} from './operational-settlement-review.service';
import {OperationalBankReviewService} from './operational-bank-review.service';
import {OperationalCloseReviewService} from './operational-close-review.service';
import {OperationalCloseReviewController} from './operational-close-review.controller';
import {AuditModule} from '../audit/audit.module';
import {HrPrivateCrypto} from '../hr/hr-private-crypto';
import {PayrollBankTransfers} from '../payroll/payroll-bank-transfers';
import {LedgerBookController} from './ledger-book.controller';
import {LedgerBookService} from './ledger-book.service';
import {LedgerEntryController} from './ledger-entry.controller';
import {LedgerEntryService} from './ledger-entry.service';
import {TaxRecordService} from '../finance/tax-record.service';
import {DocumentsService} from '../documents/documents.service';
import {DocumentStorage} from '../documents/document-storage';
import {DocumentPolicyService} from '../documents/document-policy.service';
import {LocalDocumentStorage} from '../documents/local-document-storage.service';
import {TaxLedgerReconciliationController} from './tax-ledger-reconciliation.controller';
import {TaxLedgerReconciliationService} from './tax-ledger-reconciliation.service';

// Explicit disposable composition. Do not import into AppModule before
// independent runtime admission and real policy/permission authorization.
@Module({
 imports:[PrismaModule,AuthModule,AuthorizationModule,ProjectsModule,AuditModule],
 controllers:[OperationalAccountingController,OperationalFinancialReviewController,OperationalCloseReviewController,LedgerEntryController,LedgerBookController,TaxLedgerReconciliationController],
 providers:[
  LedgerEntryService,
  LedgerBookService,
  // Compares the Finance tax records with the ledger; reads only.
  // Canonical evidence authorization, without mounting Documents controllers
  // or importing the regular active Finance module into the held composition.
  DocumentsService,
  DocumentPolicyService,
  {provide:DocumentStorage,useClass:LocalDocumentStorage},
  TaxRecordService,
  TaxLedgerReconciliationService,
  // Bank totals only; no Payroll route is part of this composition.
  {provide:PayrollBankTransfers,useFactory:()=>new PayrollBankTransfers(new HrPrivateCrypto())},
  {provide:OperationalSettlementReviewService,useFactory:(p:PrismaService,a:ProjectAccessService)=>new OperationalSettlementReviewService(p,a),inject:[PrismaService,ProjectAccessService]},
  {provide:OperationalBankReviewService,useFactory:(p:PrismaService,a:ProjectAccessService)=>new OperationalBankReviewService(p,a),inject:[PrismaService,ProjectAccessService]},
  {provide:OperationalInvoiceRuleService,useFactory:(p:PrismaService,a:ProjectAccessService)=>new OperationalInvoiceRuleService(p,a),inject:[PrismaService,ProjectAccessService]},
  {provide:OperationalCloseReviewService,useFactory:(p:PrismaService,a:ProjectAccessService)=>new OperationalCloseReviewService(p,a),inject:[PrismaService,ProjectAccessService]},
  {provide:OperationalFinancialReviewService,useFactory:(p:PrismaService,a:ProjectAccessService)=>new OperationalFinancialReviewService(p,a),inject:[PrismaService,ProjectAccessService]},
  {provide:OperationalGlRuleService,useFactory:(p:PrismaService,a:ProjectAccessService)=>new OperationalGlRuleService(p,a),inject:[PrismaService,ProjectAccessService]},
  {provide:OperationalGlPostingService,useFactory:(p:PrismaService,a:ProjectAccessService)=>new OperationalGlPostingService(p,a),inject:[PrismaService,ProjectAccessService]},
  {provide:OperationalPaymentHandoffService,useFactory:(p:PrismaService,a:ProjectAccessService)=>new OperationalPaymentHandoffService(p,a),inject:[PrismaService,ProjectAccessService]},
  {provide:OperationalInvoiceAccrualService,useFactory:(p:PrismaService,a:ProjectAccessService)=>new OperationalInvoiceAccrualService(p,a),inject:[PrismaService,ProjectAccessService]},
 ],
})
export class OperationalAccountingHeldModule{}
