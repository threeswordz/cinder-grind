import { Module } from '@nestjs/common';

import { AdministrationModule } from '../administration/administration.module';
import { ApprovalModule } from '../approval/approval.module';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { PayrollModule } from '../payroll/payroll.module';
import { PrismaModule } from '../prisma/prisma.module';
import { DocumentsModule } from '../documents/documents.module';
import { ProjectsModule } from '../projects/projects.module';
import { AccountantFileController } from './accountant-file.controller';
import { CompanyIdentityController } from './company-identity.controller';
import { AccountantFileService } from './accountant-file.service';
import { BankReconciliationController } from './bank-reconciliation.controller';
import { BankReconciliationService } from './bank-reconciliation.service';
import { CashFlowController } from './cash-flow.controller';
import { CashFlowService } from './cash-flow.service';
import { ClientInvoiceController } from './client-invoice.controller';
import { ClientInvoiceService } from './client-invoice.service';
import { FinanceController } from './finance.controller';
import { FinanceService } from './finance.service';
import { PaymentChequeController } from './payment-cheque.controller';
import { PaymentChequeService } from './payment-cheque.service';
import { PaymentController } from './payment.controller';
import { PaymentService } from './payment.service';
import { PaymentCalendarController } from './payment-calendar.controller';
import { PaymentCalendarService } from './payment-calendar.service';
import { PaymentPlanController } from './payment-plan.controller';
import { PaymentPlanService } from './payment-plan.service';
import { PaymentProofController } from './payment-proof.controller';
import { PaymentProofService } from './payment-proof.service';
import { ReceiptEvidenceController } from './receipt-evidence.controller';
import { ReceiptEvidenceService } from './receipt-evidence.service';
import { TaxRecordController } from './tax-record.controller';
import { TaxRecordService } from './tax-record.service';
import { CompanyBorrowingController } from './company-borrowing.controller';
import { CompanyBorrowingService } from './company-borrowing.service';
import { OtherIncomeController } from './other-income.controller';
import { OtherIncomeService } from './other-income.service';
import { EmergencyController } from './emergency.controller';
import { EmergencyService } from './emergency.service';
import { PettyCashController } from './petty-cash.controller';
import { PettyCashService } from './petty-cash.service';
import { ReimbursementController } from './reimbursement.controller';
import { ReimbursementService } from './reimbursement.service';
import { SupplierAdvanceController } from './supplier-advance.controller';
import { SupplierAdvanceService } from './supplier-advance.service';
import { SupplierInvoiceHoldController } from './supplier-invoice-hold.controller';
import { SupplierInvoiceHoldService } from './supplier-invoice-hold.service';
import { RetentionController } from './retention.controller';
import { RetentionService } from './retention.service';

@Module({
  imports: [
    PrismaModule,
    AuthModule,
    AuthorizationModule,
    ProjectsModule,
    DocumentsModule,
    AuditModule,
    PayrollModule,
    ApprovalModule,
    AdministrationModule,
  ],
  controllers: [
    FinanceController,
    CashFlowController,
    ClientInvoiceController,
    PaymentController,
    PaymentChequeController,
    PettyCashController,
    SupplierAdvanceController,
    BankReconciliationController,
    ReimbursementController,
    CompanyBorrowingController,
    OtherIncomeController,
    EmergencyController,
    PaymentPlanController,
    PaymentCalendarController,
    SupplierInvoiceHoldController,
    PaymentProofController,
    TaxRecordController,
    ReceiptEvidenceController,
    AccountantFileController,
    CompanyIdentityController,
    RetentionController,
  ],
  providers: [
    FinanceService,
    CashFlowService,
    ClientInvoiceService,
    PaymentService,
    PaymentChequeService,
    PettyCashService,
    SupplierAdvanceService,
    BankReconciliationService,
    ReimbursementService,
    CompanyBorrowingService,
    OtherIncomeService,
    EmergencyService,
    PaymentPlanService,
    PaymentCalendarService,
    SupplierInvoiceHoldService,
    PaymentProofService,
    TaxRecordService,
    ReceiptEvidenceService,
    AccountantFileService,
    RetentionService,
  ],
  exports: [
    FinanceService,
    CashFlowService,
    ClientInvoiceService,
    RetentionService,
  ],
})
export class FinanceModule {}
