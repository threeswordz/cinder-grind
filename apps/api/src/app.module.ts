import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';

import { ApAccountingReadService } from './accounting/ap-accounting-read.service';
import { AssetAccountingReadService } from './accounting/asset-accounting-read.service';
import { AdministrationModule } from './administration/administration.module';
import { ApprovalModule } from './approval/approval.module';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { requestContext } from './auth/request-actor';
import { AuthorizationModule } from './authorization/authorization.module';
import { BudgetModule } from './budget/budget.module';
import { CostControlModule } from './cost-control/cost-control.module';
import { HrModule } from './hr/hr.module';
import { HealthModule } from './health/health.module';
import { InventoryModule } from './inventory/inventory.module';
import { DocumentsModule } from './documents/documents.module';
import { EquipmentModule } from './equipment/equipment.module';
import { FinanceModule } from './finance/finance.module';
import { ManagementModule } from './management/management.module';
import { MasterDataModule } from './master-data/master-data.module';
import { HrRequestModule } from './hr-requests/hr-request.module';
import { PayrollModule } from './payroll/payroll.module';
import { PrismaModule } from './prisma/prisma.module';
import { ProjectsModule } from './projects/projects.module';
import { ProcurementModule } from './procurement/procurement.module';
import { ReportingModule } from './reporting/reporting.module';
import { SchedulingModule } from './scheduling/scheduling.module';
import { SiteChangesModule } from './site-changes/site-changes.module';
import { SiteExecutionModule } from './site-execution/site-execution.module';
import { SubcontractsModule } from './subcontracts/subcontracts.module';
import { WbsModule } from './wbs/wbs.module';

@Module({
  providers: [ApAccountingReadService, AssetAccountingReadService],
  imports: [
    PrismaModule,
    ProjectsModule,
    BudgetModule,
    ProcurementModule,
    WbsModule,
    SchedulingModule,
    SiteChangesModule,
    SiteExecutionModule,
    EquipmentModule,
    FinanceModule,
    HrRequestModule,
    PayrollModule,
    CostControlModule,
    InventoryModule,
    ManagementModule,
    SubcontractsModule,
    ReportingModule,
    DocumentsModule,
    AdministrationModule,
    AuthModule,
    AuthorizationModule,
    ApprovalModule,
    AuditModule,
    HealthModule,
    HrModule,
    MasterDataModule,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(requestContext).forRoutes('{*path}');
  }
}
