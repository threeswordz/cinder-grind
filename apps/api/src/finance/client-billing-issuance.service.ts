// ACC03 held issuance service; deliberately not registered in FinanceModule/HTTP.
// Existing AR/export/receipt consumers require coordinated ISSUED support before activation.
import { ConflictException, ForbiddenException, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUserContext } from '../auth/auth.types';
import { withXpAuthorityRead } from '../authorization/xp-authority-transaction';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { matchesBillingIssuanceConfirmation, matchesBillingIssuanceReplay, matchesBillingIssuanceReplayConfirmation, parseBillingIssuanceRequest } from './client-billing-issuance-contract';
import { verifyBillingSourceReadback } from './acc03-billing-r14-readback';

type Context={auth:AuthenticatedUserContext;correlationId?:string};
const select={id:true,companyId:true,projectId:true,clientInvoiceId:true,confirmationId:true,issuedByUserId:true,requestKey:true,snapshotHash:true,issuedAt:true} as const;
function receipt(row:{id:string;clientInvoiceId:string;confirmationId:string;snapshotHash:string;issuedAt:Date}) {
  return {id:row.id,invoiceId:row.clientInvoiceId,confirmationId:row.confirmationId,snapshotHash:row.snapshotHash,issuedAt:row.issuedAt.toISOString(),status:'ISSUED' as const,arConsumerActivated:false as const,glPosted:false as const};
}
function stale():never {throw new ConflictException({code:'CLIENT_BILLING_ISSUANCE_STALE'});}
@Injectable()
export class ClientBillingIssuanceService {
  constructor(private readonly prisma:PrismaService,private readonly access:ProjectAccessService,private readonly audit:AuditService){}
  async issue(context:Context,input:unknown) {
    let req;try{req=parseBillingIssuanceRequest(input);}catch{throw new UnprocessableEntityException({code:'CLIENT_BILLING_ISSUANCE_INVALID'});}
    return withXpAuthorityRead(this.prisma,context.auth,async({tx,auth})=>{
      if(!auth.roleCodes.includes('FINANCE_OFFICER')||!['finance.client_billing.issue','finance.client_invoice.view'].every(p=>auth.permissions.includes(p)))
        throw new ForbiddenException({code:'CLIENT_BILLING_ISSUANCE_DENIED'});
      await this.access.assertAccess(auth,req.projectId,tx);
      const lock=await tx.$queryRaw<{id:string;state:string;approvalInstanceId:string|null}[]>`SELECT id,state,approval_instance_id AS "approvalInstanceId" FROM public.client_invoices WHERE company_id=${auth.companyId}::uuid AND project_id=${req.projectId}::uuid AND id=${req.invoiceId}::uuid FOR UPDATE`;
      if(lock.length!==1||lock[0]?.id!==req.invoiceId)stale();
      const where={companyId_issuedByUserId_requestKey:{companyId:auth.companyId,issuedByUserId:auth.userId,requestKey:req.requestKey}};
      const prior=await tx.clientBillingIssuance.findUnique({where,select});
      const assertAudit=async(row:{id:string})=>{
        if(!await verifyBillingSourceReadback(tx,{
          kind:'issuance',companyId:auth.companyId,projectId:req.projectId,invoiceId:req.invoiceId,
          confirmationId:req.confirmationId,actorUserId:auth.userId,requestKey:req.requestKey,
          expectedSnapshotHash:req.expectedSnapshotHash,issuanceId:row.id,
        })) throw new ConflictException({code:'CLIENT_BILLING_ISSUANCE_AUDIT_INVALID'});
      };
      if(prior){
        if(!matchesBillingIssuanceReplay(auth,req,prior)||lock[0]?.state!=='ISSUED')throw new ConflictException({code:'IDEMPOTENCY_KEY_REUSED'});
        if(lock[0]?.approvalInstanceId!==null)stale();
        const pin=await tx.clientBillingConfirmation.findFirst({where:{id:req.confirmationId,companyId:auth.companyId,projectId:req.projectId,clientInvoiceId:req.invoiceId},select:{id:true,companyId:true,projectId:true,clientInvoiceId:true,confirmedByUserId:true,snapshotHash:true}});
        if(!matchesBillingIssuanceReplayConfirmation(auth,req,prior,pin))stale();
        await assertAudit(prior);
        return receipt(prior);
      }
      if(lock[0]?.state!=='DRAFT')stale();
      const pin=await tx.clientBillingConfirmation.findFirst({where:{id:req.confirmationId,companyId:auth.companyId,projectId:req.projectId,clientInvoiceId:req.invoiceId},select:{id:true,companyId:true,projectId:true,clientInvoiceId:true,confirmedByUserId:true,snapshotHash:true,requestKey:true,sourceDocumentIds:true}});
      if(!pin||!matchesBillingIssuanceConfirmation(auth,req,pin,pin.snapshotHash))stale();
      if(!await verifyBillingSourceReadback(tx,{
        kind:'confirmation',companyId:auth.companyId,projectId:req.projectId,invoiceId:req.invoiceId,
        confirmationId:pin.id,actorUserId:pin.confirmedByUserId,requestKey:pin.requestKey,
        expectedSnapshotHash:req.expectedSnapshotHash,sourceDocumentIds:pin.sourceDocumentIds,
      })) throw new ConflictException({code:'CLIENT_BILLING_CONFIRMATION_AUDIT_INVALID'});
      // Insert trigger checks fresh canonical snapshot and independent authority;
      // AFTER INSERT transitions only this invoice. No second approval instance.
      const row=await tx.clientBillingIssuance.create({data:{companyId:auth.companyId,projectId:req.projectId,clientInvoiceId:req.invoiceId,confirmationId:req.confirmationId,issuedByUserId:auth.userId,requestKey:req.requestKey,snapshotHash:req.expectedSnapshotHash},select});
      const changed=await tx.clientInvoice.findUnique({where:{id:req.invoiceId},select:{state:true,approvalInstanceId:true}});
      if(changed?.state!=='ISSUED'||changed.approvalInstanceId!==null)stale();
      await this.audit.record({...context,auth,entityType:'CLIENT_INVOICE',entityId:req.invoiceId,action:'BILLING_ISSUED',newValues:{issuanceId:row.id,confirmationId:row.confirmationId,snapshotHash:row.snapshotHash,glPosted:false}},tx);
      await assertAudit(row);
      return receipt(row);
    });
  }
}
