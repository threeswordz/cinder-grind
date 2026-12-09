import { createHash } from 'node:crypto';
type Money = { toString(): string };
type Review = {
  id: string; companyId: string; projectId: string; supplierId: string;
  supplierInvoiceNumber: string; supplierReference: string; currencyCode: string;
  state: string; invoiceDate: Date; dueDate: Date | null; totalAmount: Money;
  updatedAt: Date; createdByUserId: string; approvalInstanceId: string | null;
  items: readonly { id: string; companyId: string; projectId: string; supplierInvoiceId: string;
    lineNo: number; description: string; amount: Money; purchaseOrderLineId: string | null;
    goodsReceiptItemId: string | null; wbsId: string | null; costCodeId: string | null }[];
  approvalInstance: { id: string; approvalState: string; currentStepNo: number | null;
    workflow: { id: string; workflowCode: string };
    actions: readonly { id: string; approvalInstanceId: string; approvalStepId: string;
      action: string; actionAt: Date; actionByUserId: string; comment: string | null;
      approvalStep: { stepNo: number } | null }[] } | null;
};
/** Exact invoice content and approval progression; not a posting authorization. */
export function supplierInvoiceReviewPin(row: Review): string {
  const sorted = (rows: unknown[][]) => rows.sort((a,b) => String(a[0]).localeCompare(String(b[0])));
  const lines = sorted(row.items.map(i => [i.id,i.companyId,i.projectId,i.supplierInvoiceId,i.lineNo,
    i.description,i.amount.toString(),i.purchaseOrderLineId,i.goodsReceiptItemId,i.wbsId,i.costCodeId]));
  const a = row.approvalInstance;
  const actions = a && sorted(a.actions.map(x => [x.id,x.approvalInstanceId,x.approvalStepId,
    x.action,x.actionAt,x.actionByUserId,x.comment,x.approvalStep?.stepNo ?? null]));
  return createHash('sha256').update(JSON.stringify(['SUPPLIER_INVOICE_REVIEW_V1',row.id,row.companyId,
    row.projectId,row.supplierId,row.supplierInvoiceNumber,row.supplierReference,row.currencyCode,
    row.state,row.invoiceDate,row.dueDate,row.totalAmount.toString(),row.updatedAt,row.createdByUserId,
    row.approvalInstanceId,lines,a && [a.id,a.approvalState,a.currentStepNo,a.workflow.id,a.workflow.workflowCode,actions]])).digest('hex');
}
export function supplierInvoiceReviewReplayPayload(payload: unknown[], pin?: string): unknown[] {
  return pin === undefined ? payload : [...payload,'SUPPLIER_INVOICE_REVIEW_V1',pin];
}
