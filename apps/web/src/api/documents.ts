import { apiDownload, apiRequest } from './client';

type Data<T> = { data: T };

export type DocumentProject = {
  id: string;
  projectCode: string;
  projectName: string;
};

export type DocumentType = {
  id: string;
  documentTypeCode: string;
  documentTypeName: string;
  isActive: boolean;
};

export type DocumentTargetType =
  | 'BOQ'
  | 'BUDGET_REVISION'
  | 'CUSTOMER_BOQ'
  | 'WBS'
  | 'ACTIVITY'
  | 'PURCHASE_REQUEST'
  | 'RFQ'
  | 'SUPPLIER_QUOTATION'
  | 'PURCHASE_ORDER'
  | 'GOODS_RECEIPT'
  | 'MATERIAL_RESERVATION'
  | 'MATERIAL_ISSUE'
  | 'MATERIAL_REQUEST'
  | 'RECEIVING_DELIVERY'
  | 'MATERIAL_RETURN'
  | 'STOCK_TRANSFER'
  | 'TRANSFER_RECEIPT'
  | 'SUPPLIER_INVOICE'
  | 'CLIENT_INVOICE'
  | 'PAYMENT'
  | 'SUBCONTRACT_AGREEMENT'
  | 'SUBCONTRACT_WORK_ORDER'
  | 'SUBCONTRACT_CLAIM'
  | 'SUBCONTRACT_CERTIFICATION'
  | 'SUBCONTRACT_VARIATION';

export type DocumentTargetOptions = {
  materialRequests?: Array<{id:string;requestDate:string}>;
  boqs: {id:string;boqName:string}[];
  budgetRevisions: {id:string;revisionNumber:string}[];
  customerBoqs: {id:string;versionNo:number}[];
  wbs: Array<{
    id: string;
    wbsCode: string;
    wbsName: string;
    parentId: string | null;
  }>;
  activities: Array<{
    id: string;
    activityCode: string;
    activityName: string;
    wbsId: string;
  }>;
  purchaseRequests: Array<{ id: string; prNumber: string }>;
  rfqs: Array<{ id: string; rfqNumber: string }>;
  supplierQuotations: Array<{
    id: string;
    supplierReference: string | null;
    rfq: { rfqNumber: string };
    supplier: { supplierCode: string; supplierName: string };
  }>;
  purchaseOrders: Array<{
    id: string;
    poNumber: string;
    revisionNo: number;
    supplier: { supplierCode: string; supplierName: string };
  }>;
  goodsReceipts: Array<{ id: string; receiptNumber: string; postedAt: string | null }>;
  materialReservations: Array<{ id: string; reservationNumber: string; status: string }>;
  materialIssues: Array<{ id: string; issueNumber: string; postedAt: string | null }>;
  materialReturns: Array<{ id: string; returnNumber: string; postedAt: string | null }>;
  stockTransfers: Array<{ id: string; transferNumber: string; postedAt: string | null }>;
  supplierInvoices: Array<{
    id: string;
    supplierInvoiceNumber: string;
    supplierReference: string;
    state: string;
  }>;
  clientInvoices: Array<{ id: string; clientInvoiceNumber: string; state: string }>;
  payments: Array<{
    id: string;
    paymentNumber: string;
    paymentDirection: string;
    state: string;
    reference: string | null;
  }>;
  subcontractAgreements: Array<{
    id: string;
    agreementNumber: string;
    approvalState: string;
  }>;
  subcontractWorkOrders: Array<{
    id: string;
    workOrderNumber: string;
    approvalState: string;
  }>;
  subcontractClaims: Array<{ id: string; claimNumber: string; state: string }>;
  subcontractCertifications: Array<{
    id: string;
    certificationNumber: string;
    state: string;
  }>;
  subcontractVariations: Array<{
    id: string;
    variationNumber: string;
    state: string;
  }>;
};

export type ProjectDocument = {
  id: string;
  documentTypeId: string;
  fileName: string;
  storageProvider: string;
  mimeType: string;
  fileSizeBytes: number;
  checksum: string | null;
  uploadedAt: string;
  isActive: boolean;
  documentType: {
    id: string;
    documentTypeCode: string;
    documentTypeName: string;
  };
  uploadedBy: {
    id: string;
    displayName: string;
  };
};

export const documentsApi = {
  projects: () =>
    apiRequest<Data<DocumentProject[]>>('/documents/projects'),
  typeOptions: () =>
    apiRequest<Data<Array<Pick<DocumentType, 'id' | 'documentTypeCode' | 'documentTypeName'>>>>(
      '/documents/type-options',
    ),
  projectDocuments: (projectId: string, signal?: AbortSignal) =>
    apiRequest<Data<ProjectDocument[]>>('/documents/projects/' + encodeURIComponent(projectId), { cache: 'no-store', ...(signal ? { signal } : {}) }),
  uploadProjectDocument: (
    projectId: string,
    documentTypeId: string,
    file: File,
  ) => {
    const form = new FormData();
    form.append('documentTypeId', documentTypeId);
    form.append('file', file);
    return apiRequest<Data<ProjectDocument>>('/documents/projects/' + projectId, {
      method: 'POST',
      body: form,
    });
  },
  downloadProjectDocument: (projectId: string, documentId: string, signal?: AbortSignal) =>
    apiDownload(
      '/documents/projects/' + encodeURIComponent(projectId) + '/' + encodeURIComponent(documentId) + '/download',
      { cache: 'no-store', ...(signal ? { signal } : {}) },
    ),
  setProjectDocumentActive: (
    projectId: string,
    documentId: string,
    active: boolean,
  ) =>
    apiRequest<Data<ProjectDocument>>(
      '/documents/projects/' +
        projectId +
        '/' +
        documentId +
        (active ? '/reactivate' : '/archive'),
      { method: 'POST' },
    ),
  targetOptions: (projectId: string) =>
    apiRequest<Data<DocumentTargetOptions>>(
      '/documents/projects/' + projectId + '/targets/options',
    ),
  targetDocuments: (
    projectId: string,
    entityType: DocumentTargetType,
    entityId: string,
  ) =>
    apiRequest<Data<ProjectDocument[]>>(
      '/documents/projects/' +
        projectId +
        '/targets/' +
        entityType +
        '/' +
        entityId,
      { cache: 'no-store' },
    ),
  uploadTargetDocument: (
    projectId: string,
    entityType: DocumentTargetType,
    entityId: string,
    documentTypeId: string,
    file: File,
  ) => {
    const form = new FormData();
    form.append('documentTypeId', documentTypeId);
    form.append('file', file);
    return apiRequest<Data<ProjectDocument>>(
      '/documents/projects/' +
        projectId +
        '/targets/' +
        entityType +
        '/' +
        entityId,
      { method: 'POST', body: form },
    );
  },
  downloadTargetDocument: (
    projectId: string,
    entityType: DocumentTargetType,
    entityId: string,
    documentId: string,
    signal?: AbortSignal,
  ) =>
    apiDownload(
      '/documents/projects/' +
        projectId +
        '/targets/' +
        entityType +
        '/' +
        entityId +
        '/' +
        documentId +
        '/download',
      { cache: 'no-store', ...(signal ? { signal } : {}) },
    ),
  setTargetDocumentActive: (
    projectId: string,
    entityType: DocumentTargetType,
    entityId: string,
    documentId: string,
    active: boolean,
  ) =>
    apiRequest<Data<ProjectDocument>>(
      '/documents/projects/' +
        projectId +
        '/targets/' +
        entityType +
        '/' +
        entityId +
        '/' +
        documentId +
        (active ? '/reactivate' : '/archive'),
      { method: 'POST' },
    ),

  documentTypes: () =>
    apiRequest<Data<DocumentType[]>>('/document-types'),
  createDocumentType: (body: {
    documentTypeCode: string;
    documentTypeName: string;
  }) =>
    apiRequest<Data<DocumentType>>('/document-types', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateDocumentType: (
    id: string,
    body: Partial<Pick<DocumentType, 'documentTypeCode' | 'documentTypeName'>>,
  ) =>
    apiRequest<Data<DocumentType>>('/document-types/' + id, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  setDocumentTypeActive: (id: string, active: boolean) =>
    apiRequest<Data<DocumentType>>(
      '/document-types/' + id + (active ? '/reactivate' : '/archive'),
      { method: 'POST' },
    ),
};
