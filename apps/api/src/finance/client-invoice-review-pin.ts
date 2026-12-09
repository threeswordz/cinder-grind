import {createHash} from 'node:crypto';
type Money={toString():string};
type Review={id:string;companyId:string;projectId:string;customerId:string;clientInvoiceNumber:string;currencyCode:string;state:string;invoiceDate:Date;dueDate:Date|null;totalAmount:Money;updatedAt:Date;createdByUserId:string;approvalInstanceId:string|null;
 items:readonly {id:string;companyId:string;projectId:string;clientInvoiceId:string;lineNo:number;description:string;amount:Money}[];
 approvalInstance:{id:string;approvalState:string;currentStepNo:number|null;workflow:{workflowCode:string};actions:readonly {id:string;approvalInstanceId:string;approvalStepId:string;action:string;actionAt:Date;actionByUserId:string;comment:string|null;approvalStep:{id:string;stepNo:number}|null}[]}|null};
/** Bind the exact billing content and approval progression, not display labels. */
export function clientInvoiceReviewPin(row:Review):string{
 const lines=row.items.map(i=>[i.id,i.companyId,i.projectId,i.clientInvoiceId,i.lineNo,i.description,i.amount.toString()]).sort((a,b)=>String(a[0]).localeCompare(String(b[0])));
 const approval=row.approvalInstance;
 return createHash('sha256').update(JSON.stringify(['CLIENT_INVOICE_REVIEW_V1',row.id,row.companyId,row.projectId,row.customerId,row.clientInvoiceNumber,row.currencyCode,row.state,row.invoiceDate,row.dueDate,row.totalAmount.toString(),row.updatedAt,row.createdByUserId,row.approvalInstanceId,lines,approval&&[approval.id,approval.approvalState,approval.currentStepNo,approval.workflow.workflowCode,approval.actions.map(a=>[a.id,a.approvalInstanceId,a.approvalStepId,a.action,a.actionAt,a.actionByUserId,a.comment,a.approvalStep?.id??null,a.approvalStep?.stepNo??null])]])).digest('hex');
}
/** Preserve historical unpinned replay hashes. */
export function clientInvoiceReviewReplayPayload(payload:unknown[],pin?:string):unknown[]{return pin===undefined?payload:[...payload,'CLIENT_INVOICE_REVIEW_V1',pin];}
