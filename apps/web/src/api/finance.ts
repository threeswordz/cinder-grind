import { apiRequest, apiUrl } from './client';
import {parsePaymentRunHistory} from '../finance/payment-run-history-response';
import { parseCustomerReceiptRegister } from '../finance/customer-receipt-register';
import {parseReceiptEvidence,parseSupplierEvidence} from '../finance/supplier-evidence-response';

type Data<T> = { data: T };

export type FinanceProject = {
  id: string;
  projectCode: string;
  projectName: string;
  isActive: boolean;
};

export type FinanceWorkflow = {
  id: string;
  workflowCode: string;
  workflowName: string;
};

export type SupplierInvoiceOptions = {
  baseCurrencyCode: string;
  suppliers: Array<{
    id: string;
    supplierCode: string;
    supplierName: string;
  }>;
  wbs: Array<{ id: string; wbsCode: string; wbsName: string }>;
  costCodes: Array<{ id: string; costCode: string; costName: string }>;
  purchaseOrderLines: Array<{
    id: string;
    lineNo: number;
    description: string;
    amount: string;
    purchaseOrder: {
      id: string;
      supplierId: string;
      poNumber: string;
      revisionNo: number;
    };
  }>;
  goodsReceiptItems: Array<{
    id: string;
    lineNo: number;
    description: string;
    purchaseOrderLineId: string | null;
    goodsReceipt: {
      id: string;
      supplierId: string;
      receiptNumber: string;
    };
  }>;
};

export type SupplierInvoiceListItem = {
  id: string;
  companyId: string;
  projectId: string;
  supplierId: string;
  supplierInvoiceNumber: string;
  supplierReference: string;
  invoiceDate: string;
  dueDate: string | null;
  currencyCode: string;
  totalAmount: string;
  state: string;
  approvalInstanceId: string | null;
  submittedAt: string | null;
  approvedAt: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  createdAt: string;
  updatedAt: string;
  supplier: {
    id: string;
    supplierCode: string;
    supplierName: string;
  };
  approvalInstance: {
    approvalState: string;
  } | null;
  _count: { items: number };
};

export type SupplierInvoiceItem = {
  id: string;
  companyId: string;
  projectId: string;
  supplierInvoiceId: string;
  lineNo: number;
  purchaseOrderLineId: string | null;
  goodsReceiptItemId: string | null;
  wbsId: string | null;
  costCodeId: string | null;
  description: string;
  amount: string;
  wbs: { id: string; wbsCode: string; wbsName: string } | null;
  costCode: { id: string; costCode: string; costName: string } | null;
  purchaseOrderLine: {
    id: string;
    lineNo: number;
    description: string;
    purchaseOrder: {
      id: string;
      poNumber: string;
      revisionNo: number;
    };
  } | null;
  goodsReceiptItem: {
    id: string;
    lineNo: number;
    description: string;
    goodsReceipt: {
      id: string;
      receiptNumber: string;
    };
  } | null;
};

export type SupplierInvoiceDetail = Omit<
  SupplierInvoiceListItem,
  'approvalInstance' | '_count'
> & {
  reviewPin?: string;
  project: FinanceProject;
  supplier: {
    id: string;
    supplierCode: string;
    supplierName: string;
  };
  createdBy: { id: string; displayName: string };
  submittedBy: { id: string; displayName: string } | null;
  approvedBy: { id: string; displayName: string } | null;
  rejectedBy: { id: string; displayName: string } | null;
  items: SupplierInvoiceItem[];
  approvalInstance: {
    id: string;
    approvalState: string;
    currentStepNo: number | null;
    startedAt: string;
    completedAt: string | null;
    workflow: {
      id: string;
      workflowCode: string;
      workflowName: string;
    };
    actions: Array<{
      id: string;
      action: string;
      actionAt: string;
      comment: string | null;
      approvalStep: {
        stepNo: number;
        stepName: string;
      } | null;
      actionByUser: {
        id: string;
        displayName: string;
      } | null;
    }>;
  } | null;
};

export type SupplierInvoiceLineInput = {
  description: string;
  amount: string;
  purchaseOrderLineId?: string | null;
  goodsReceiptItemId?: string | null;
  wbsId?: string | null;
  costCodeId?: string | null;
};

function postAction<T>(path: string, body: Record<string, unknown>) {
  return apiRequest<Data<T>>(path, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export const financeApi = {
  projects: () => apiRequest<Data<FinanceProject[]>>('/finance/projects', {cache:'no-store'}),
  workflows: () =>
    apiRequest<Data<FinanceWorkflow[]>>(
      '/finance/supplier-invoice-workflow-options',
      {cache:'no-store'},
    ),
  options: (projectId: string) =>
    apiRequest<Data<SupplierInvoiceOptions>>(
      '/finance/projects/' + projectId + '/supplier-invoice-options',
      {cache:'no-store'},
    ),
  invoiceOptions: (invoiceId: string) =>
    apiRequest<Data<SupplierInvoiceOptions>>(
      '/finance/supplier-invoices/' + invoiceId + '/options',
      {cache:'no-store'},
    ),
  list: (projectId: string) =>
    apiRequest<Data<SupplierInvoiceListItem[]>>(
      '/finance/projects/' + projectId + '/supplier-invoices',
      {cache:'no-store'},
    ),
  detail: (invoiceId: string) =>
    apiRequest<Data<SupplierInvoiceDetail>>(
      '/finance/supplier-invoices/' + invoiceId,
      {cache:'no-store'},
    ),
  create: (
    projectId: string,
    body: {
      supplierId: string;
      supplierReference: string;
      invoiceDate: string;
      dueDate?: string | null;
      createKey: string;
      lines: SupplierInvoiceLineInput[];
    },
  ) =>
    postAction<SupplierInvoiceDetail>(
      '/finance/projects/' + projectId + '/supplier-invoices',
      body,
    ),
  update: (
    invoiceId: string,
    body: Partial<{
      supplierReference: string;
      invoiceDate: string;
      dueDate: string | null;
      expectedReviewPin: string;
    }>,
  ) =>
    apiRequest<Data<SupplierInvoiceDetail>>(
      '/finance/supplier-invoices/' + invoiceId,
      { method: 'PATCH', body: JSON.stringify(body) },
    ),
  addLine: (invoiceId: string, body: SupplierInvoiceLineInput & {expectedReviewPin?:string}) =>
    postAction<SupplierInvoiceDetail>(
      '/finance/supplier-invoices/' + invoiceId + '/items',
      body,
    ),
  updateLine: (
    itemId: string,
    body: Partial<SupplierInvoiceLineInput> & {expectedReviewPin?:string},
  ) =>
    apiRequest<Data<SupplierInvoiceDetail>>(
      '/finance/supplier-invoice-items/' + itemId,
      { method: 'PATCH', body: JSON.stringify(body) },
    ),
  deleteLine: (itemId: string, expectedReviewPin?:string) =>
    apiRequest<Data<SupplierInvoiceDetail>>(
      '/finance/supplier-invoice-items/' + itemId,
      { method: 'DELETE', ...(expectedReviewPin===undefined?{}:{body:JSON.stringify({expectedReviewPin})}) },
    ),
  submit: (invoiceId: string, workflowCode: string, actionKey: string, expectedReviewPin?: string) =>
    postAction<SupplierInvoiceDetail>(
      '/finance/supplier-invoices/' + invoiceId + '/submit',
      { workflowCode, actionKey, expectedReviewPin },
    ),
  approve: (
    invoiceId: string,
    actionKey: string,
    comment?: string | null,
    expectedReviewPin?: string,
  ) =>
    postAction<SupplierInvoiceDetail>(
      '/finance/supplier-invoices/' + invoiceId + '/approve',
      { actionKey, comment: comment ?? null, expectedReviewPin },
    ),
  reject: (
    invoiceId: string,
    actionKey: string,
    comment?: string | null,
    expectedReviewPin?: string,
  ) =>
    postAction<SupplierInvoiceDetail>(
      '/finance/supplier-invoices/' + invoiceId + '/reject',
      { actionKey, comment: comment ?? null, expectedReviewPin },
    ),
};

export type ClientInvoiceOptions = {
  baseCurrencyCode: string;
  customers: Array<{
    id: string;
    customerCode: string;
    customerName: string;
  }>;
};

export type ClientInvoiceItem = {
  id: string;
  companyId: string;
  projectId: string;
  clientInvoiceId: string;
  lineNo: number;
  description: string;
  amount: string;
};

export type ClientInvoiceListItem = {
  id: string;
  companyId: string;
  projectId: string;
  customerId: string;
  clientInvoiceNumber: string;
  invoiceDate: string;
  dueDate: string | null;
  currencyCode: string;
  totalAmount: string;
  state: string;
  approvalInstanceId: string | null;
  submittedAt: string | null;
  approvedAt: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  createdAt: string;
  updatedAt: string;
  customer: {
    id: string;
    customerCode: string;
    customerName: string;
  };
  approvalInstance: { approvalState: string } | null;
  _count: { items: number };
};

export type ClientInvoiceDetail = Omit<
  ClientInvoiceListItem,
  'approvalInstance' | '_count'
> & {
  reviewPin?:string;
  project: FinanceProject;
  createdBy: { id: string; displayName: string };
  submittedBy: { id: string; displayName: string } | null;
  approvedBy: { id: string; displayName: string } | null;
  rejectedBy: { id: string; displayName: string } | null;
  items: ClientInvoiceItem[];
  approvalInstance: {
    id: string;
    approvalState: string;
    currentStepNo: number | null;
    startedAt: string;
    completedAt: string | null;
    workflow: { workflowCode: string; workflowName: string };
    actions: Array<{
      id: string;
      action: string;
      actionAt: string;
      comment: string | null;
      approvalStep: { stepNo: number; stepName: string } | null;
      actionByUser: { id: string; displayName: string } | null;
    }>;
  } | null;
};

export type ClientInvoiceLineInput = {
  description: string;
  amount: string;
};

export type AccountsReceivableRow = {
  id: string;
  clientInvoiceNumber: string;
  invoiceDate: string;
  dueDate: string | null;
  currencyCode: string;
  totalAmount: string;
  allocatedAmount: string;
  outstandingAmount: string;
  customer: { id: string; customerCode: string; customerName: string };
};

export type AccountsPayableRow = {
  id: string;
  supplierInvoiceNumber: string;
  supplierReference: string;
  invoiceDate: string;
  dueDate: string | null;
  currencyCode: string;
  totalAmount: string;
  allocatedAmount: string;
  outstandingAmount: string;
  supplier: { id: string; supplierCode: string; supplierName: string };
};

export const clientFinanceApi = {
  receiptEvidence: async (projectId: string, invoiceId: string) =>
    parseReceiptEvidence(await apiRequest<unknown>(
      '/finance/projects/' + encodeURIComponent(projectId) + '/client-invoices/' + encodeURIComponent(invoiceId) + '/receipt-evidence',
      { cache: 'no-store' },
    ), projectId, invoiceId),
  projects: () =>
    apiRequest<Data<FinanceProject[]>>('/finance/client-invoice-projects',{cache:'no-store'}),
  accountsPayableProjects: () =>
    apiRequest<Data<FinanceProject[]>>('/finance/accounts-payable-projects',{cache:'no-store'}),
  accountsReceivableProjects: () =>
    apiRequest<Data<FinanceProject[]>>('/finance/accounts-receivable-projects',{cache:'no-store'}),
  workflows: () =>
    apiRequest<Data<FinanceWorkflow[]>>('/finance/client-invoice-workflow-options',{cache:'no-store'}),
  options: (projectId: string) =>
    apiRequest<Data<ClientInvoiceOptions>>(
      '/finance/projects/' + projectId + '/client-invoice-options',
      {cache:'no-store'},
    ),
  list: (projectId: string) =>
    apiRequest<Data<ClientInvoiceListItem[]>>(
      '/finance/projects/' + projectId + '/client-invoices',
      {cache:'no-store'},
    ),
  detail: (invoiceId: string) =>
    apiRequest<Data<ClientInvoiceDetail>>('/finance/client-invoices/' + invoiceId,{cache:'no-store'}),
  creationReceipt: (projectId: string, createKey: string) =>
    apiRequest<Data<(ClientInvoiceDetail & { createKey: string }) | null>>(
      '/finance/projects/' + projectId + '/client-invoice-creation-receipt?' + new URLSearchParams({ createKey }),
      { cache: 'no-store' },
    ),
  create: (
    projectId: string,
    body: {
      customerId: string;
      invoiceDate: string;
      dueDate?: string | null;
      createKey: string;
      lines: readonly Readonly<ClientInvoiceLineInput>[];
    },
  ) =>
    postAction<ClientInvoiceDetail & { createKey: string }>(
      '/finance/projects/' + projectId + '/client-invoices',
      body,
    ),
  update: (
    invoiceId: string,
    body: Partial<{ invoiceDate: string; dueDate: string | null; expectedReviewPin:string }>,
  ) =>
    apiRequest<Data<ClientInvoiceDetail>>('/finance/client-invoices/' + invoiceId, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  addLine: (invoiceId: string, body: ClientInvoiceLineInput & {expectedReviewPin?:string}) =>
    postAction<ClientInvoiceDetail>(
      '/finance/client-invoices/' + invoiceId + '/items',
      body,
    ),
  updateLine: (itemId: string, body: Partial<ClientInvoiceLineInput> & {expectedReviewPin?:string}) =>
    apiRequest<Data<ClientInvoiceDetail>>(
      '/finance/client-invoice-items/' + itemId,
      { method: 'PATCH', body: JSON.stringify(body) },
    ),
  deleteLine: (itemId: string, expectedReviewPin?:string) =>
    apiRequest<Data<ClientInvoiceDetail>>(
      '/finance/client-invoice-items/' + itemId,
      { method: 'DELETE', ...(expectedReviewPin===undefined?{}:{body:JSON.stringify({expectedReviewPin})}) },
    ),
  submit: (invoiceId: string, workflowCode: string, actionKey: string, expectedReviewPin?:string) =>
    postAction<ClientInvoiceDetail>(
      '/finance/client-invoices/' + invoiceId + '/submit',
      { workflowCode, actionKey, ...(expectedReviewPin===undefined?{}:{expectedReviewPin}) },
    ),
  approve: (invoiceId: string, actionKey: string, comment?: string | null, expectedReviewPin?:string) =>
    postAction<ClientInvoiceDetail>(
      '/finance/client-invoices/' + invoiceId + '/approve',
      { actionKey, comment: comment ?? null, ...(expectedReviewPin===undefined?{}:{expectedReviewPin}) },
    ),
  reject: (invoiceId: string, actionKey: string, comment?: string | null, expectedReviewPin?:string) =>
    postAction<ClientInvoiceDetail>(
      '/finance/client-invoices/' + invoiceId + '/reject',
      { actionKey, comment: comment ?? null, ...(expectedReviewPin===undefined?{}:{expectedReviewPin}) },
    ),
  accountsReceivable: (projectId: string) =>
    apiRequest<Data<AccountsReceivableRow[]>>(
      '/finance/projects/' + projectId + '/accounts-receivable',
      {cache:'no-store'},
    ),
  accountsPayable: (projectId: string) =>
    apiRequest<Data<AccountsPayableRow[]>>(
      '/finance/projects/' + projectId + '/accounts-payable',
      {cache:'no-store'},
    ),
  accountsReceivableExportUrl: (projectId: string) =>
    apiUrl('/finance/projects/' + encodeURIComponent(projectId) + '/accounts-receivable/export'),
  accountsPayableExportUrl: (projectId: string) =>
    apiUrl('/finance/projects/' + encodeURIComponent(projectId) + '/accounts-payable/export'),
};



export type PaymentDirection = 'OUTBOUND' | 'INBOUND';
export type PaymentAllocationTarget =
  | 'SUPPLIER_INVOICE'
  | 'CLIENT_INVOICE'
  | 'SUBCONTRACT_CERTIFICATION';

export type PaymentOptions = {
  baseCurrencyCode: string;
  suppliers: Array<{
    id: string;
    supplierCode: string;
    supplierName: string;
  }>;
  customers: Array<{
    id: string;
    customerCode: string;
    customerName: string;
  }>;
  subcontractors: Array<{
    id: string;
    subcontractorCode: string;
    subcontractorName: string;
    supplierId: string | null;
  }>;
  supplierInvoices: Array<{
    id: string;
    supplierId: string;
    supplierInvoiceNumber: string;
    supplierReference: string;
    currencyCode: string;
    totalAmount: string;
  }>;
  clientInvoices: Array<{
    id: string;
    customerId: string;
    clientInvoiceNumber: string;
    currencyCode: string;
    totalAmount: string;
  }>;
  certifications: Array<{
    id: string;
    certificationNumber: string;
    currencyCode: string;
    netCertifiedAmount: string | null;
    agreement: {
      subcontractorId: string;
      subcontractor: {
        id: string;
        subcontractorCode: string;
        subcontractorName: string;
      };
    };
  }>;
};

export type PaymentAllocation = {
  id: string;
  allocatedAmount: string;
  createdAt: string;
};

export type PaymentDetail = {
  reviewPin?: string;
  id: string;
  companyId: string;
  projectId: string;
  paymentNumber: string;
  paymentDirection: PaymentDirection;
  paymentDate: string;
  supplierId: string | null;
  customerId: string | null;
  subcontractorId: string | null;
  amount: string;
  currencyCode: string;
  paymentMethod: string | null;
  reference: string | null;
  state: string;
  approvalInstanceId: string | null;
  submittedAt: string | null;
  approvedAt: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  createdAt: string;
  updatedAt: string;
  project: FinanceProject;
  supplier: {
    id: string;
    supplierCode: string;
    supplierName: string;
  } | null;
  customer: {
    id: string;
    customerCode: string;
    customerName: string;
  } | null;
  subcontractor: {
    id: string;
    subcontractorCode: string;
    subcontractorName: string;
  } | null;
  createdBy: { id: string; displayName: string };
  submittedBy: { id: string; displayName: string } | null;
  approvedBy: { id: string; displayName: string } | null;
  rejectedBy: { id: string; displayName: string } | null;
  cancelledBy: { id: string; displayName: string } | null;
  supplierAllocations: Array<
    PaymentAllocation & {
      supplierInvoice: {
        id: string;
        supplierInvoiceNumber: string;
        supplierReference: string;
        totalAmount: string;
        state: string;
      };
    }
  >;
  clientAllocations: Array<
    PaymentAllocation & {
      clientInvoice: {
        id: string;
        clientInvoiceNumber: string;
        totalAmount: string;
        state: string;
      };
    }
  >;
  subcontractAllocations: Array<
    PaymentAllocation & {
      subcontractCertification: {
        id: string;
        certificationNumber: string;
        netCertifiedAmount: string | null;
        state: string;
        reversedAt: string | null;
      };
    }
  >;
  approvalInstance: {
    id: string;
    approvalState: string;
    currentStepNo: number | null;
    workflow: {
      workflowCode: string;
      workflowName: string;
    };
    actions: Array<{
      id: string;
      action: string;
      actionAt: string;
      comment: string | null;
      actionByUser: { id: string; displayName: string };
      approvalStep: {
        id: string;
        stepNo: number;
        stepName: string;
        requiredApprovals: number;
      };
    }>;
  } | null;
};

function customerReceiptRegisterPath(projectId: string, fromDate: string, toDate: string, csv = false) {
  const query = new URLSearchParams({ fromDate, toDate });
  return '/finance/projects/' + encodeURIComponent(projectId) +
    '/unapplied-customer-receipts' + (csv ? '/export' : '') + '?' + query;
}

export const paymentApi = {
  unappliedCustomerReceipts: async (projectId: string, fromDate: string, toDate: string) => {
    const path = customerReceiptRegisterPath(projectId, fromDate, toDate);
    return parseCustomerReceiptRegister(await apiRequest<unknown>(path, { cache: 'no-store' }), projectId, fromDate, toDate);
  },
  unappliedCustomerReceiptsExportUrl: (projectId: string, fromDate: string, toDate: string) =>
    apiUrl(customerReceiptRegisterPath(projectId, fromDate, toDate, true)),
  supplierEvidence: async(projectId:string,invoiceId:string)=>parseSupplierEvidence(await apiRequest<unknown>('/finance/projects/'+encodeURIComponent(projectId)+'/supplier-invoices/'+encodeURIComponent(invoiceId)+'/payment-evidence',{cache:'no-store'}),projectId,invoiceId),
  recentRuns: async (projectId:string,after?:string) => parsePaymentRunHistory(await apiRequest<unknown>('/finance/projects/'+projectId+'/payment-runs'+(after===undefined?'':'?after='+encodeURIComponent(after)),{cache:'no-store'}),projectId,after),
  projects: () =>
    apiRequest<Data<FinanceProject[]>>('/finance/payment-projects',{cache:'no-store'}),
  workflows: () =>
    apiRequest<Data<FinanceWorkflow[]>>('/finance/payment-workflow-options',{cache:'no-store'}),
  options: (projectId: string) =>
    apiRequest<Data<PaymentOptions>>(
      '/finance/projects/' + projectId + '/payment-options',{cache:'no-store'},
    ),
  list: (projectId: string) =>
    apiRequest<Data<PaymentDetail[]>>(
      '/finance/projects/' + projectId + '/payments',{cache:'no-store'},
    ),
  detail: (paymentId: string) =>
    apiRequest<Data<PaymentDetail>>('/finance/payments/' + paymentId,{cache:'no-store'}),
  create: (
    projectId: string,
    body: {
      direction: PaymentDirection;
      paymentDate: string;
      supplierId?: string | null;
      customerId?: string | null;
      subcontractorId?: string | null;
      amount: string;
      paymentMethod?: string | null;
      reference?: string | null;
      createKey: string;
    },
  ) =>
    postAction<PaymentDetail>(
      '/finance/projects/' + projectId + '/payments',
      body,
    ),
  createAllocated: (
    projectId: string,
    body: {
      direction: PaymentDirection; paymentDate: string; amount: string; createKey: string;
      supplierId?: string | null; customerId?: string | null; subcontractorId?: string | null;
      paymentMethod?: string | null; reference?: string | null;
      targetType: PaymentAllocationTarget; targetId: string;
    },
  ) => postAction<PaymentDetail>('/finance/projects/' + projectId + '/payments/allocated-draft', body),
  createAllocatedSplit: (
    projectId: string,
    body: {
      direction: PaymentDirection; paymentDate: string; amount: string; createKey: string;
      supplierId?: string | null; customerId?: string | null; subcontractorId?: string | null;
      paymentMethod?: string | null; reference?: string | null;
      allocations: readonly { targetType: PaymentAllocationTarget; targetId: string; amount: string }[];
    },
  ) => postAction<PaymentDetail>('/finance/projects/' + projectId + '/payments/split-allocated-draft', body),
  update: (
    paymentId: string,
    body: Partial<{
      paymentDate: string;
      amount: string;
      paymentMethod: string | null;
      reference: string | null;
      expectedReviewPin: string;
    }>,
  ) =>
    apiRequest<Data<PaymentDetail>>('/finance/payments/' + paymentId, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  addAllocation: (
    paymentId: string,
    body: {
      targetType: PaymentAllocationTarget;
      targetId: string;
      amount: string;
      actionKey: string;
    },
  ) =>
    postAction<PaymentDetail>(
      '/finance/payments/' + paymentId + '/allocations',
      body,
    ),
  removeAllocation: (
    paymentId: string,
    allocationId: string,
    targetType: PaymentAllocationTarget,
    actionKey: string,
  ) =>
    postAction<PaymentDetail>(
      '/finance/payments/' +
        paymentId +
        '/allocations/' +
        allocationId +
        '/remove',
      { targetType, actionKey },
    ),
  replaceAllocation: (
    paymentId: string,
    allocationId: string,
    body: {targetType: PaymentAllocationTarget; amount: string; actionKey: string},
  ) =>
    postAction<PaymentDetail>(
      '/finance/payments/' + paymentId + '/allocations/' + allocationId + '/replace',
      body,
    ),
  submitRun: (projectId: string, body: {workflowCode: string; actionKey: string; members: {paymentId: string; expectedReviewPin: string}[]}) =>
    postAction<{replayed: boolean; rows: PaymentDetail[]}>('/finance/projects/' + projectId + '/payment-run/submit', body),
  submit: (paymentId: string, workflowCode: string, actionKey: string, expectedReviewPin?: string) =>
    postAction<PaymentDetail>(
      '/finance/payments/' + paymentId + '/submit',
      { workflowCode, actionKey, expectedReviewPin },
    ),
  approve: (
    paymentId: string,
    actionKey: string,
    comment?: string | null,
    expectedReviewPin?: string,
  ) =>
    postAction<PaymentDetail>(
      '/finance/payments/' + paymentId + '/approve',
      { actionKey, comment: comment ?? null, expectedReviewPin },
    ),
  reject: (
    paymentId: string,
    actionKey: string,
    comment?: string | null,
    expectedReviewPin?: string,
  ) =>
    postAction<PaymentDetail>(
      '/finance/payments/' + paymentId + '/reject',
      { actionKey, comment: comment ?? null, expectedReviewPin },
    ),
  cancel: (paymentId: string, actionKey: string, reason: string, expectedReviewPin?: string) =>
    postAction<PaymentDetail>(
      '/finance/payments/' + paymentId + '/cancel',
      { actionKey, reason, expectedReviewPin },
    ),
};

export type RetentionLedgerEntry = {
  id: string;
  entryType: 'WITHHOLDING' | 'REVERSAL';
  amount: string;
  currencyCode: string;
  reversesEntryId: string | null;
  recordedAt: string;
  recordedBy: { id: string; displayName: string };
};

export type RetentionRow = {
  id: string;
  certificationNumber: string;
  currencyCode: string;
  state: string;
  retainedAmount: string;
  netCertifiedAmount: string | null;
  approvedAt: string | null;
  reversedAt: string | null;
  reversalReason: string | null;
  baseCurrencyCode: string;
  financeState:
    | 'ACTIVE'
    | 'REVERSED'
    | 'UNSUPPORTED_CURRENCY'
    | 'MISSING_EVIDENCE';
  retentionBalance: string | null;
  agreement: {
    id: string;
    agreementNumber: string;
    subcontractor: {
      id: string;
      subcontractorCode: string;
      subcontractorName: string;
    };
  };
  retentionLedgerEntries: RetentionLedgerEntry[];
};

export const retentionApi = {
  projects: () =>
    apiRequest<Data<FinanceProject[]>>('/finance/retention-projects', { cache: 'no-store' }),
  list: (projectId: string) =>
    apiRequest<Data<RetentionRow[]>>(
      '/finance/projects/' + projectId + '/retention',
      { cache: 'no-store' },
    ),
};



export type CashFlowSettlementStatus =
  | 'UNALLOCATED'
  | 'PARTIALLY_ALLOCATED'
  | 'FULLY_ALLOCATED';

export type ProjectCashFlowRow = {
  id: string;
  paymentNumber: string;
  paymentDirection: PaymentDirection;
  paymentDate: string;
  amount: string;
  currencyCode: string;
  paymentMethod: string | null;
  reference: string | null;
  counterparty: {
    type: 'SUPPLIER' | 'CUSTOMER' | 'SUBCONTRACTOR';
    id: string;
    code: string;
    name: string;
  } | null;
  inflowAmount: string;
  outflowAmount: string;
  signedAmount: string;
  allocatedAmount: string;
  unallocatedAmount: string;
  settlementStatus: CashFlowSettlementStatus;
  allocations: Array<{
    targetType: PaymentAllocationTarget;
    targetId: string;
    targetNumber: string;
    targetReference: string | null;
    allocatedAmount: string;
  }>;
};

export type ProjectCashFlowReport = {
  baseCurrencyCode: string;
  totals: {
    inflowAmount: string;
    outflowAmount: string;
    netCashFlow: string;
  };
  rows: ProjectCashFlowRow[];
};

export const cashFlowApi = {
  exportUrl: (projectId: string, filters: { fromDate?: string; toDate?: string } = {}) => {
    const query = new URLSearchParams();
    if (filters.fromDate) query.set('fromDate', filters.fromDate);
    if (filters.toDate) query.set('toDate', filters.toDate);
    return apiUrl('/finance/projects/' + encodeURIComponent(projectId) + '/cash-flow/export' + (query.toString() ? '?' + query.toString() : ''));
  },
  projects: () =>
    apiRequest<Data<FinanceProject[]>>('/finance/cash-flow-projects',{cache:'no-store'}),
  report: (
    projectId: string,
    filters: { fromDate?: string; toDate?: string } = {},
  ) => {
    const query = new URLSearchParams();
    if (filters.fromDate) query.set('fromDate', filters.fromDate);
    if (filters.toDate) query.set('toDate', filters.toDate);
    const suffix = query.toString() ? '?' + query.toString() : '';
    return apiRequest<Data<ProjectCashFlowReport>>(
      '/finance/projects/' + projectId + '/cash-flow' + suffix,{cache:'no-store'},
    );
  },
};
