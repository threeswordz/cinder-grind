import { ReactNode, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { CurrentUser, logout } from './api/auth';
import { RoleWorkspaceShell } from './role-ui/RoleWorkspaceShell';
import type { SourceLinkTarget } from './role-ui/source-link-policy';
import { CostControlWorkspace } from './cost-control/CostControlWorkspace';
import { ApprovalPanel } from './admin/ApprovalPanel';
import { BudgetWorkspace } from './budget/BudgetWorkspace';
import { CompanyPanel } from './admin/CompanyPanel';
import { NumberingPanel } from './admin/NumberingPanel';
import { RolesPanel } from './admin/RolesPanel';
import { StatusesPanel } from './admin/StatusesPanel';
import { SystemSettingsPanel } from './admin/SystemSettingsPanel';
import { UsersPanel } from './admin/UsersPanel';
import { MasterDataPanel } from './master-data/MasterDataPanel';
import { ManagementWorkspace } from './management/ManagementWorkspace';
import { ProjectsPanel } from './projects/ProjectsPanel';
import { PurchaseRequestsPanel } from './procurement/PurchaseRequestsPanel';
import { PurchaseOrdersPanel } from './procurement/PurchaseOrdersPanel';
import { SourcingPanel } from './procurement/SourcingPanel';
import { ProjectEngineerDashboard } from './reporting/ProjectEngineerDashboard';
import { ProcurementReport } from './reporting/ProcurementReport';
import { SchedulingPanel } from './scheduling/SchedulingPanel';
import { SiteExecutionPanel } from './site-execution/SiteExecutionPanel';
import { SiteIssueAlerts, SiteIssuesPanel, type SiteIssueLink } from './site-execution/SiteIssuesPanel';
import { DocumentsPanel } from './documents/DocumentsPanel';
import { EquipmentPanel } from './equipment/EquipmentPanel';
import { ClientFinanceWorkspace } from './finance/ClientFinanceWorkspace';
import { FinanceWorkspace } from './finance/FinanceWorkspace';
import { FinanceReportingWorkspace } from './finance/FinanceReportingWorkspace';
import { PaymentFinanceWorkspace } from './finance/PaymentFinanceWorkspace';
import { PettyCashWorkspace } from './finance/PettyCashWorkspace';
import { LeaveRequestWorkspace } from './hr/LeaveRequestWorkspace';
import { PayrollWorkspace } from './payroll/PayrollWorkspace';
import { BankReconciliationWorkspace } from './finance/BankReconciliationWorkspace';
import { PaymentCalendarWorkspace } from './finance/PaymentCalendarWorkspace';
import { canSeeCalendar } from './finance/payment-calendar-policy';
import { InvoiceHoldWorkspace } from './finance/InvoiceHoldWorkspace';
import { mayMakeAccountantFile } from './finance/accountant-file-policy';
import { AccountantFileWorkspace } from './finance/AccountantFileWorkspace';
import { taxReportParts } from './finance/tax-record-policy';
import { ReceiptEvidenceWorkspace } from './finance/ReceiptEvidenceWorkspace';
import { TaxReportWorkspace } from './finance/TaxReportWorkspace';
import { PaymentPlanWorkspace } from './finance/PaymentPlanWorkspace';
import { EmergencySpendingWorkspace } from './finance/EmergencySpendingWorkspace';
import { CompanyBorrowingWorkspace } from './finance/CompanyBorrowingWorkspace';
import { OtherIncomeWorkspace } from './finance/OtherIncomeWorkspace';
import { ReimbursementWorkspace } from './finance/ReimbursementWorkspace';
import { SupplierAdvanceWorkspace } from './finance/SupplierAdvanceWorkspace';
import { RetentionFinanceWorkspace } from './finance/RetentionFinanceWorkspace';
import { InventoryWorkspace } from './inventory/InventoryWorkspace';
import { SubcontractsWorkspace } from './subcontracts/SubcontractsWorkspace';
import { WbsPanel } from './wbs/WbsPanel';
import { HrWorkspace } from './hr/HrWorkspace';
import { HrSiteAttendancePanel } from './hr/HrSiteAttendancePanel';

type Section = {
  key: string;
  label: string;
  permission: string;
  content: ReactNode;
};

export function AdminConsole({ user, onLogoutSuccess }: { user: CurrentUser; onLogoutSuccess: () => Promise<unknown> }) {
  const queryClient = useQueryClient();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [linkedSource, setLinkedSource] = useState<SourceLinkTarget | null>(null);
  const [siteIssueLink, setSiteIssueLink] = useState<SiteIssueLink | null>(null);
  const openSource = (target: SourceLinkTarget) => {
    setLinkedSource(target);
    setSelectedKey(target.sectionKey);
  };

  const sections = useMemo<Section[]>(
    () =>
      [
        {
          key: 'hr',
          label: 'HR / Employees',
          permission: 'hr.employment.view',
          content: <HrWorkspace user={user} />,
        },
        {
          key: 'leave-requests',
          label: 'Leave and Overtime',
          permission: 'hr.request.view',
          content: <LeaveRequestWorkspace user={user} />,
        },
        {
          key: 'payroll',
          label: 'Payroll',
          permission: 'hr.payroll.view',
          content: <PayrollWorkspace user={user} />,
        },
        {
          key: 'management',
          label: 'Management',
          permission: '__management__',
          content: <ManagementWorkspace
            permissions={user.permissions}
            initialProjectId={linkedSource?.sectionKey === 'management' ? linkedSource.projectId : undefined}
            onOpenSource={openSource}
          />,
        },
        {
          key: 'cost-control',
          label: 'Cost Control',
          permission: '__cost_control__',
          content: <CostControlWorkspace
            permissions={user.permissions}
            initialProjectId={linkedSource?.sectionKey === 'cost-control' ? linkedSource.projectId : undefined}
            initialWbsId={
              linkedSource?.sectionKey === 'cost-control' &&
              linkedSource.recordKind === 'wbs'
                ? linkedSource.childRecordId
                : undefined
            }
            onOpenSource={openSource}
          />,
        },
        {
          key: 'finance',
          label: 'Finance',
          permission: '__finance__',
          content: <FinanceWorkspace
            permissions={user.permissions}
            initialProjectId={linkedSource?.sectionKey === 'finance' ? linkedSource.projectId : undefined}
            initialInvoiceId={linkedSource?.sectionKey === 'finance' ? linkedSource.recordId : undefined}
            onOpenSource={openSource}
          />,
        },
        {
          key: 'client-finance',
          label: 'Client Finance',
          permission: '__client_finance__',
          content: <ClientFinanceWorkspace companyId={user.companyId} userId={user.id} permissions={user.permissions} />,
        },
        {
          key: 'payments',
          label: 'Payments',
          permission: '__payments__',
          content: <PaymentFinanceWorkspace
            permissions={user.permissions}
            initialProjectId={linkedSource?.sectionKey === 'payments' ? linkedSource.projectId : undefined}
            initialPaymentId={linkedSource?.sectionKey === 'payments' ? linkedSource.recordId : undefined}
            onOpenSource={openSource}
          />,
        },
        {
          key: 'petty-cash',
          label: 'Petty Cash',
          permission: 'finance.petty_cash.view',
          content: <PettyCashWorkspace user={user} />,
        },
        {
          key: 'bank-reconciliation',
          label: 'Bank Reconciliation',
          permission: 'finance.bank_reconciliation.view',
          content: <BankReconciliationWorkspace user={user} />,
        },
        {
          key: 'payment-calendar',
          label: 'Payment Calendar',
          permission: '__payment_calendar__',
          content: <PaymentCalendarWorkspace user={user} />,
        },
        {
          key: 'invoice-holds',
          label: 'Invoice Holds',
          permission: 'finance.supplier_invoice.view',
          content: <InvoiceHoldWorkspace user={user} />,
        },
        {
          key: 'tax-reports',
          label: 'Tax Reports',
          permission: '__tax_reports__',
          content: <TaxReportWorkspace user={user} />,
        },
        {
          key: 'customer-receipts',
          label: 'Customer Receipts',
          permission: 'finance.payment.view',
          content: <ReceiptEvidenceWorkspace user={user} />,
        },
        {
          key: 'accountant-file',
          label: 'Accountant File',
          permission: '__accountant_file__',
          content: <AccountantFileWorkspace user={user} />,
        },
        {
          key: 'instalment-plans',
          label: 'Instalment Plans',
          permission: 'finance.payment_plan.view',
          content: <PaymentPlanWorkspace user={user} />,
        },
        {
          key: 'other-income',
          label: 'Other Income',
          permission: 'finance.other_income.view',
          content: <OtherIncomeWorkspace user={user} />,
        },
        {
          key: 'borrowing',
          label: 'Company Borrowing',
          permission: 'finance.borrowing.view',
          content: <CompanyBorrowingWorkspace user={user} />,
        },
        {
          key: 'emergency-spending',
          label: 'Emergency Spending',
          permission: 'finance.emergency.view',
          content: <EmergencySpendingWorkspace user={user} />,
        },
        {
          key: 'reimbursements',
          label: 'Reimbursements',
          permission: 'finance.reimbursement.view',
          content: <ReimbursementWorkspace user={user} />,
        },
        {
          key: 'supplier-deposits',
          label: 'Supplier Deposits',
          permission: 'finance.advance.view',
          content: <SupplierAdvanceWorkspace user={user} />,
        },
        {
          key: 'retention',
          label: 'Retention',
          permission: 'finance.retention.view',
          content: <RetentionFinanceWorkspace
            permissions={user.permissions}
            onOpenSource={openSource}
          />,
        },
        {
          key: 'finance-reports',
          label: 'Finance Reports',
          permission: '__finance_reports__',
          content: <FinanceReportingWorkspace permissions={user.permissions} onOpenSource={openSource} />,
        },
        {
          key: 'purchase-orders',
          label: 'Purchase Orders',
          permission: '__purchase_orders__',
          content: <PurchaseOrdersPanel
            permissions={user.permissions}
            roleCodes={user.roleCodes}
            initialProjectId={linkedSource?.sectionKey === 'purchase-orders' ? linkedSource.projectId : undefined}
            initialOrderId={linkedSource?.sectionKey === 'purchase-orders' ? linkedSource.recordId : undefined}
            onOpenSource={openSource}
          />,
        },
        {
          key: 'sourcing',
          label: 'RFQ & Quotations',
          permission: '__sourcing__',
          content: <SourcingPanel
            permissions={user.permissions}
            initialProjectId={linkedSource?.sectionKey === 'sourcing' ? linkedSource.projectId : undefined}
            initialRfqId={linkedSource?.sectionKey === 'sourcing' ? linkedSource.recordId : undefined}
            initialQuotationId={linkedSource?.sectionKey === 'sourcing' ? linkedSource.childRecordId : undefined}
            onOpenSource={openSource}
          />,
        },
        {
          key: 'purchase-requests',
          label: 'Purchase Requests',
          permission: '__procurement__',
          content: <PurchaseRequestsPanel
            permissions={user.permissions}
            initialProjectId={linkedSource?.sectionKey === 'purchase-requests' ? linkedSource.projectId : undefined}
            initialRequestId={linkedSource?.sectionKey === 'purchase-requests' ? linkedSource.recordId : undefined}
          />,
        },
        {
          key: 'budget',
          label: 'BOQ & Budget',
          permission: '__budget__',
          content: <BudgetWorkspace
            permissions={user.permissions}
            initialProjectId={linkedSource?.sectionKey === 'budget' ? linkedSource.projectId : undefined}
            initialRevisionId={
              linkedSource?.sectionKey === 'budget' &&
              linkedSource.recordKind === 'budget-revision'
                ? linkedSource.childRecordId
                : undefined
            }
            initialWbsId={
              linkedSource?.sectionKey === 'budget' &&
              linkedSource.recordKind === 'wbs'
                ? linkedSource.childRecordId
                : undefined
            }
            onOpenSource={openSource}
          />,
        },
        {
          key: 'procurement-report',
          label: 'Procurement Risk',
          permission: 'reporting.operational.view',
          content: <ProcurementReport />,
        },
        {
          key: 'project-engineer',
          label: 'Project Engineer',
          permission: 'reporting.operational.view',
          content: <ProjectEngineerDashboard />,
        },
        {
          key: 'subcontracts',
          label: 'Subcontracts',
          permission: '__subcontracts__',
          content: <SubcontractsWorkspace
            permissions={user.permissions}
            initialSource={linkedSource?.sectionKey === 'subcontracts' ? linkedSource : undefined}
            onOpenSource={openSource}
          />,
        },
        {
          key: 'inventory',
          label: 'Inventory',
          permission: '__inventory__',
          content: <InventoryWorkspace
            permissions={user.permissions}
            roleCodes={user.roleCodes}
            userId={user.id}
            companyId={user.companyId}
            initialProjectId={linkedSource?.sectionKey === 'inventory' ? linkedSource.projectId : undefined}
            initialReceiptId={linkedSource?.sectionKey === 'inventory' ? linkedSource.recordId : undefined}
            onOpenSource={openSource}
          />,
        },
        {
          key: 'equipment',
          label: 'Equipment',
          permission: '__equipment__',
          content: <EquipmentPanel permissions={user.permissions} roleCodes={user.roleCodes} />,
        },
        {
          key: 'site-execution',
          label: 'Site Execution',
          permission: '__site_execution__',
          content: <>{user.permissions.some(permission=>permission.startsWith('site.'))&&<SiteIssuesPanel user={user} initialLink={siteIssueLink}/>}
          {user.permissions.includes('hr.attendance.site.view')&&<HrSiteAttendancePanel user={user}/>}
          {user.permissions.includes('site.daily_report.view') ? <SiteExecutionPanel
            permissions={user.permissions}
            roleCodes={user.roleCodes}
            initialProjectId={linkedSource?.sectionKey === 'site-execution' ? linkedSource.projectId : undefined}
            initialReportId={
              linkedSource?.sectionKey === 'site-execution' &&
              linkedSource.recordKind === 'site-report'
                ? linkedSource.childRecordId
                : undefined
            }
            onOpenSource={openSource}
          /> : null}</>,
        },
        {
          key: 'scheduling',
          label: 'Scheduling',
          permission: '__scheduling__',
          content: <SchedulingPanel
            permissions={user.permissions}
            initialProjectId={linkedSource?.sectionKey === 'scheduling' ? linkedSource.projectId : undefined}
            initialActivityId={
              linkedSource?.sectionKey === 'scheduling' &&
              linkedSource.recordKind === 'activity'
                ? linkedSource.childRecordId
                : undefined
            }
            initialWbsId={
              linkedSource?.sectionKey === 'scheduling' &&
              linkedSource.recordKind === 'wbs'
                ? linkedSource.childRecordId
                : undefined
            }
            onOpenSource={openSource}
          />,
        },
        {
          key: 'documents',
          label: 'Documents',
          permission: '__documents__',
          content: <DocumentsPanel permissions={user.permissions} />,
        },
        {
          key: 'wbs',
          label: 'WBS & Cost Codes',
          permission: '__wbs__',
          content: <WbsPanel
            permissions={user.permissions}
            initialProjectId={linkedSource?.sectionKey === 'wbs' ? linkedSource.projectId : undefined}
            initialWbsId={
              linkedSource?.sectionKey === 'wbs' &&
              linkedSource.recordKind === 'wbs'
                ? linkedSource.childRecordId
                : undefined
            }
            onOpenSource={openSource}
          />,
        },
        {
          key: 'projects',
          label: 'Projects',
          permission: 'projects.project.view',
          content: <ProjectsPanel
            permissions={user.permissions}
            roleCodes={user.roleCodes}
            initialProjectId={linkedSource?.sectionKey === 'projects' ? linkedSource.projectId : undefined}
            onOpenSource={openSource}
          />,
        },
        {
          key: 'master-data',
          label: 'Master Data',
          permission: '__master_data__',
          content: <MasterDataPanel permissions={user.permissions} roleCodes={user.roleCodes} />,
        },
        {
          key: 'company',
          label: 'Company',
          permission: 'admin.company.manage',
          content: <CompanyPanel />,
        },
        {
          key: 'users',
          label: 'Users',
          permission: 'admin.users.manage',
          content: <UsersPanel />,
        },
        {
          key: 'roles',
          label: 'Roles & Permissions',
          permission: 'admin.roles.manage',
          content: (
            <RolesPanel
              canAssignPermissions={user.permissions.includes(
                'admin.permissions.assign',
              )}
            />
          ),
        },
        {
          key: 'approvals',
          label: 'Approval Matrix',
          permission: 'admin.approval_matrix.manage',
          content: <ApprovalPanel />,
        },
        {
          key: 'statuses',
          label: 'Statuses',
          permission: 'admin.status.manage',
          content: <StatusesPanel />,
        },
        {
          key: 'numbering',
          label: 'Numbering',
          permission: 'admin.number_sequences.manage',
          content: <NumberingPanel />,
        },
        {
          key: 'system',
          label: 'System Settings',
          permission: 'admin.system_settings.manage',
          content: <SystemSettingsPanel />,
        },
      ].filter((section) =>
        section.permission === '__management__'
          ? user.permissions.some((permission) =>
              [
                'management.dashboard.view',
                'management.portfolio.view',
              ].includes(permission),
            )
          : section.permission === '__cost_control__'
          ? user.permissions.some(
              (permission) =>
                permission === 'cost.control.view' ||
                permission.startsWith('cost.direct_posting.'),
            )
          : section.permission === '__finance__'
          ? user.permissions.some((permission) =>
              permission.startsWith('finance.supplier_invoice.'),
            )
          : section.permission === '__client_finance__'
          ? user.permissions.some(
              (permission) =>
                permission.startsWith('finance.client_invoice.') ||
                permission === 'finance.ap.view' ||
                permission === 'finance.ar.view',
            )
          : section.permission === '__payments__'
          ? user.permissions.some((permission) =>
              permission.startsWith('finance.payment.'),
            )
          : section.permission === '__tax_reports__'
          ? taxReportParts(user.permissions).length > 0
          : section.permission === '__accountant_file__'
          ? mayMakeAccountantFile(user.permissions)
          : section.permission === '__payment_calendar__'
          ? canSeeCalendar(user.permissions)
          : section.permission === '__finance_reports__'
          ? user.permissions.some((permission) =>
              [
                'finance.ap.view',
                'finance.ar.view',
                'finance.payment.view',
                'finance.retention.view',
              ].includes(permission),
            )
          : section.permission === '__purchase_orders__'
          ? user.permissions.includes('procurement.po.view')
          : section.permission === '__sourcing__'
          ? user.permissions.some(
              (permission) =>
                permission.startsWith('procurement.rfq.') ||
                permission.startsWith('procurement.quotation.') ||
                permission.startsWith('procurement.award.'),
            )
          : section.permission === '__procurement__'
          ? user.permissions.some((permission) =>
              permission.startsWith('procurement.pr.'),
            )
          : section.permission === '__budget__'
          ? user.permissions.some((permission) =>
              permission.startsWith('budget.'),
            )
          : section.permission === '__subcontracts__'
          ? user.permissions.some((permission) =>
              permission.startsWith('subcontracts.'),
            )
          : section.permission === '__inventory__'
          ? user.permissions.some((permission) =>
              permission.startsWith('inventory.'),
            )
          : section.permission === '__equipment__'
          ? user.permissions.some((permission) =>
              permission.startsWith('equipment.'),
            )
          : section.permission === '__site_execution__'
          ? user.permissions.some((permission) =>
              permission.startsWith('site.') || permission === 'hr.attendance.site.view',
            )
          : section.permission === '__scheduling__'
          ? user.permissions.some(
              (permission) =>
                permission.startsWith('schedule.') ||
                permission === 'admin.activity_types.manage',
            )
          : section.permission === '__master_data__'
          ? user.permissions.some((permission) => permission.startsWith('master.') && permission.endsWith('.view'))
          : section.permission === '__wbs__'
            ? user.permissions.some((permission) => permission === 'wbs.wbs.view' || permission === 'wbs.cost_code.view')
            : section.permission === '__documents__'
              ? user.permissions.some((permission) => permission.startsWith('documents.'))
              : user.permissions.includes(section.permission),
      ),
    [user, linkedSource, siteIssueLink],
  );

  const activeKey =
    selectedKey && sections.some((section) => section.key === selectedKey)
      ? selectedKey
      : (sections[0]?.key ?? null);

  const logoutMutation = useMutation({
    mutationFn: logout,
    onSuccess: async () => {
      await queryClient.cancelQueries();
      queryClient.clear();
      await onLogoutSuccess();
    },
  });

  return (
    <RoleWorkspaceShell
      user={user}
      alerts={openModule => <SiteIssueAlerts user={user} onOpen={link => {
        openModule('site-execution'); setSiteIssueLink(link);
      }}/>}
      sections={sections}
      activeKey={activeKey}
      onSelect={(key) => {
        setLinkedSource(null);
        setSiteIssueLink(null);
        setSelectedKey(key);
      }}
      onOpenPr={(projectId, requestId) =>
        openSource({
          sectionKey: 'purchase-requests',
          projectId,
          recordId: requestId,
        })
      }
      onLogout={() => logoutMutation.mutate()}
      logoutPending={logoutMutation.isPending}
    />
  );
}
