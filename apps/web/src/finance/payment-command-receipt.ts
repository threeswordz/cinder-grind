// The existing API returns the canonical payment row, including on replay.
// Validate its identity before clearing retry keys or refreshing any scope.
type Identity={projectId:string;id?:string;companyId?:string};
type Row={projectId:string;id:string;companyId:string};
export function requirePaymentReceipt<T extends {data:Row}>(result:T,expected:Readonly<Identity>):T{
 const row=result?.data;
 if(!row||typeof row.id!=='string'||!row.id||typeof row.companyId!=='string'||!row.companyId||
    !expected.projectId||row.projectId!==expected.projectId||
    (expected.id!==undefined&&row.id!==expected.id)||
    (expected.companyId!==undefined&&row.companyId!==expected.companyId))throw Error('PAYMENT_COMMAND_RECEIPT_SCOPE_MISMATCH');
 return result;
}
