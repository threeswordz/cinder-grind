// Stable cursor navigation over persisted audit IDs. No bank-run master or writes.
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const PAYMENT_RUN_PAGE_SIZE=20;
export function paymentRunCursor(value:unknown):string|undefined {
 if(value===undefined)return undefined;
 if(typeof value!=='string'||!uuid.test(value))throw Error('PAYMENT_RUN_CURSOR_INVALID');
 return value;
}
export function paymentRunPage<T extends {id:string}>(rows:readonly T[],after:string|undefined){
 if(rows.length>PAYMENT_RUN_PAGE_SIZE+1||new Set(rows.map(r=>r.id)).size!==rows.length||rows.some(r=>!uuid.test(r.id)||r.id===after))throw Error('PAYMENT_RUN_PAGE_INVALID');
 const hasMore=rows.length>PAYMENT_RUN_PAGE_SIZE;
 const page=rows.slice(0,PAYMENT_RUN_PAGE_SIZE);
 return {page,hasMore};
}
// Resolve anchor using the same Company/Project/action scope before applying a
// database cursor. The database preserves timestamp precision and tie-breaks by ID.
export async function readRunPage<T extends {id:string}>(after:string|undefined,ops:{anchor:(id:string)=>Promise<boolean>;read:(after:string|undefined,take:number)=>Promise<readonly T[]>}){
 if(after!==undefined&&!await ops.anchor(after))throw Error('PAYMENT_RUN_CURSOR_UNAVAILABLE');
 return paymentRunPage(await ops.read(after,PAYMENT_RUN_PAGE_SIZE+1),after);
}
