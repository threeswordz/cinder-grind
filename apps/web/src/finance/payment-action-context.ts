export type PaymentAction = 'edit' | 'submit' | 'approve' | 'reject' | 'cancel';
export type ReviewedPayment = { id: string; projectId: string; state: string; cancelledAt: string | null };
export function paymentActionContext(input: { projectId: string; paymentId: string; row: ReviewedPayment | undefined; fresh: boolean; busy: boolean; permissions: readonly string[] }, action: PaymentAction) {
  const {projectId, paymentId, row, fresh, busy, permissions} = input;
  if (!fresh || busy || !projectId || !paymentId || !row || row.id !== paymentId || row.projectId !== projectId) return false;
  if (!permissions.includes('finance.payment.view') || !permissions.includes('finance.payment.' + action)) return false;
  if (row.cancelledAt !== null) return false;
  if (action === 'edit' || action === 'submit') return row.state === 'DRAFT';
  if (action === 'approve' || action === 'reject') return row.state === 'SUBMITTED';
  return row.state === 'APPROVED';
}
// A failed/background/paused read must not expose retained query data.
export function freshPaymentRead<T>(query:{isSuccess:boolean;isFetching:boolean;isPaused:boolean;isStale?:boolean;data?:{data:T}|undefined},authorized:boolean):T|undefined {
  return authorized&&query.isSuccess&&!query.isFetching&&!query.isPaused?query.data?.data:undefined;
}
export function scopedPaymentRead<T extends {id:string;projectId:string}>(query:{isSuccess:boolean;isFetching:boolean;isPaused:boolean;data?:{data:T}|undefined},authorized:boolean,projectId:string,paymentId:string):T|undefined {
  const row=freshPaymentRead(query,authorized);
  return projectId&&paymentId&&row?.id===paymentId&&row.projectId===projectId?row:undefined;
}

type PaymentIdentity={id:string;projectId:string;companyId:string};
type Read<T>={isSuccess:boolean;isFetching:boolean;isPaused:boolean;data?:{data:T}|undefined};
// Read-only recovery must not expose a partial/mixed Project list as canonical.
export function scopedPaymentList<T extends PaymentIdentity>(query:Read<T[]>,authorized:boolean,projectId:string):T[]|undefined{
  const rows=freshPaymentRead(query,authorized);
  if(!projectId||!Array.isArray(rows))return undefined;
  const ids=new Set<string>();let companyId:string|undefined;
  for(const row of rows){
    if(!row||typeof row.id!=='string'||!row.id||row.projectId!==projectId||typeof row.companyId!=='string'||!row.companyId||
       ids.has(row.id)||(companyId!==undefined&&row.companyId!==companyId))return undefined;
    companyId=row.companyId;ids.add(row.id);
  }
  return rows;
}
// A detail response must belong to the currently readable list, not just a retained route ID.
export function scopedListedPaymentRead<T extends PaymentIdentity>(query:Read<T>,authorized:boolean,projectId:string,paymentId:string,listed:PaymentIdentity|undefined):T|undefined{
  if(!listed||listed.id!==paymentId||listed.projectId!==projectId||!listed.companyId)return undefined;
  const row=scopedPaymentRead(query,authorized,projectId,paymentId);
  return row&&row.companyId===listed.companyId?row:undefined;
}
