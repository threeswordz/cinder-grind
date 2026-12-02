// Called only after the existing family, PO-row, award and Finance locks, and
// before creating the successor. Match legacy revision's row-version fence.
// No business timestamp or historical field is changed.
type RevisionTx = {$executeRaw(query:TemplateStringsArray,...values:unknown[]):PromiseLike<number>};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export async function touchXpRevisionPredecessor(tx:RevisionTx,companyId:string,orderId:string):Promise<boolean>{
 if(!uuid.test(companyId)||!uuid.test(orderId))return false;
 const count=await tx.$executeRaw`
  UPDATE public.purchase_orders SET updated_at=updated_at
  WHERE id=${orderId}::uuid AND company_id=${companyId}::uuid
    AND scope_kind='CONSOLIDATED' AND cancelled_at IS NULL`;
 return count===1;
}
