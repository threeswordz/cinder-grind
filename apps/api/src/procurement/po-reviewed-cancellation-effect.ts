import {Prisma} from '@prisma/client';
import {AuditService} from '../audit/audit.service';
import {AuthenticatedUserContext} from '../auth/auth.types';

type Context={auth:AuthenticatedUserContext;correlationId?:string};
// Internal shared effect only. Both callers must already hold canonical
// family/case/Finance locks and independently re-admit the exact Ben event,
// receipt and invoice guards in the SAME transaction. No public route.
export async function applyReviewedPoCancellation(tx:Prisma.TransactionClient,audit:AuditService,context:Context,orderId:string,reason:string,state:string){
 const cancelledAt=new Date();
 const updated=await tx.purchaseOrder.update({where:{id:orderId},data:{
  cancelledByUserId:context.auth.userId,cancelledAt,cancellationReason:reason}});
 await audit.record({...context,entityType:'PURCHASE_ORDER',entityId:orderId,action:'CANCEL',
  oldValues:{lifecycleState:state},newValues:{lifecycleState:'CANCELLED',cancelledAt,cancellationReason:reason}},tx);
 return {...updated,lifecycleState:'CANCELLED' as const};
}
