// ACC03 internal held service; deliberately not registered in FinanceModule or HTTP.
import { ConflictException, ForbiddenException, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUserContext } from '../auth/auth.types';
import { withXpAuthorityRead } from '../authorization/xp-authority-transaction';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { billingConfirmationReceipt, matchesBillingConfirmationReplay, parseBillingConfirmationRequest, parseBillingConfirmationSelection, type BillingConfirmationSelection } from './client-billing-confirmation-contract';

import { verifyBillingSourceReadback } from './acc03-billing-r14-readback';

type Context={auth:AuthenticatedUserContext;correlationId?:string};
const permission='finance.client_billing.confirm';
function requireAuthority(auth:AuthenticatedUserContext) {
  // Ben business function; explicit grant required, never name matching.
  if(!auth.roleCodes.includes('MANAGEMENT')||![permission,'finance.client_invoice.view','documents.document.view','budget.cost.full_view']
    .every(p=>auth.permissions.includes(p))) throw new ForbiddenException({code:'CLIENT_BILLING_CONFIRMATION_DENIED'});
}
function stale():never {throw new ConflictException({code:'CLIENT_BILLING_CONFIRMATION_STALE'});}
function parse(input:unknown){try{return parseBillingConfirmationRequest(input);}catch{throw new UnprocessableEntityException({code:'CLIENT_BILLING_CONFIRMATION_INVALID'});}}

@Injectable()
export class ClientBillingConfirmationService {
  constructor(private readonly prisma:PrismaService,private readonly access:ProjectAccessService,private readonly audit:AuditService){}
  private async scopedSnapshot(tx:Prisma.TransactionClient,auth:AuthenticatedUserContext,req:BillingConfirmationSelection) {
    // Database computes the same hash it verifies at append time; never round
    // a DECIMAL through JS Number or trust a client-provided source snapshot.
    const docs=Prisma.sql`ARRAY[${Prisma.join(req.sourceDocumentIds.map(id=>Prisma.sql`${id}::uuid`))}]::uuid[]`;
    const rows=await tx.$queryRaw<{snapshot:Prisma.JsonObject|null;hash:string|null}[]>`
      SELECT snapshot,encode(sha256(convert_to(snapshot::text,'UTF8')),'hex') AS hash
      FROM (SELECT public.client_billing_confirmation_snapshot(${auth.companyId}::uuid,${req.projectId}::uuid,${req.invoiceId}::uuid,${docs}) AS snapshot) s
    `;
    const row=rows[0];if(rows.length!==1||!row?.snapshot||typeof row.hash!=='string'||! /^[a-f0-9]{64}$/.test(row.hash)) stale();
    return {snapshot:row.snapshot,hash:row.hash};
  }

  // Only the exact hash and safe evidence status are returned, not cost BOQ
  // content, storage keys, document bytes or unscoped source metadata.
  async preview(context:Context,input:unknown) {
    let req:BillingConfirmationSelection;
    try{req=parseBillingConfirmationSelection(input);}catch{throw new UnprocessableEntityException({code:'CLIENT_BILLING_CONFIRMATION_INVALID'});}
    return withXpAuthorityRead(this.prisma,context.auth,async({tx,auth})=>{
      requireAuthority(auth);await this.access.assertAccess(auth,req.projectId,tx);
      const current=await this.scopedSnapshot(tx,auth,req);
      return {invoiceId:req.invoiceId,snapshotHash:current.hash,status:'REVIEW_EVIDENCE_ONLY' as const,arRecognized:false};
    });
  }

  async confirm(context:Context,input:unknown) {
    const req=parse(input);
    return withXpAuthorityRead(this.prisma,context.auth,async({tx,auth})=>{
      requireAuthority(auth);await this.access.assertAccess(auth,req.projectId,tx);
      const locked=await tx.$queryRaw<{id:string}[]>`
        SELECT id FROM public.client_invoices WHERE company_id=${auth.companyId}::uuid AND project_id=${req.projectId}::uuid AND id=${req.invoiceId}::uuid FOR UPDATE
      `;
      if(locked.length!==1||locked[0]?.id!==req.invoiceId)stale();
      const assertEvidence=async(confirmationId:string)=>{
        if(!await verifyBillingSourceReadback(tx,{
          kind:'confirmation',companyId:auth.companyId,projectId:req.projectId,invoiceId:req.invoiceId,
          confirmationId,actorUserId:auth.userId,requestKey:req.requestKey,
          expectedSnapshotHash:req.expectedSnapshotHash,sourceDocumentIds:req.sourceDocumentIds,
        })) throw new ConflictException({code:'CLIENT_BILLING_CONFIRMATION_AUDIT_INVALID'});
      };
      const where={companyId_confirmedByUserId_requestKey:{companyId:auth.companyId,confirmedByUserId:auth.userId,requestKey:req.requestKey}};
      const select={id:true,projectId:true,clientInvoiceId:true,snapshotHash:true,sourceDocumentIds:true,confirmedAt:true} as const;
      const prior=await tx.clientBillingConfirmation.findUnique({where,select});
      if(prior){
        if(!matchesBillingConfirmationReplay(prior,req))throw new ConflictException({code:'IDEMPOTENCY_KEY_REUSED'});
        await assertEvidence(prior.id);
        return billingConfirmationReceipt(prior);
      }
      const current=await this.scopedSnapshot(tx,auth,req);
      if(current.hash!==req.expectedSnapshotHash)stale();
      const record=await tx.clientBillingConfirmation.create({data:{
        companyId:auth.companyId,projectId:req.projectId,clientInvoiceId:req.invoiceId,
        confirmedByUserId:auth.userId,requestKey:req.requestKey,sourceDocumentIds:[...req.sourceDocumentIds],
        snapshot:current.snapshot as Prisma.InputJsonObject,snapshotHash:current.hash,
      },select});
      await this.audit.record({...context,auth,entityType:'CLIENT_INVOICE',entityId:req.invoiceId,action:'BILLING_CONFIRMATION_EVIDENCE',
        newValues:{confirmationId:record.id,snapshotHash:record.snapshotHash,arRecognized:false,issued:false}},tx);
      await assertEvidence(record.id);
      return billingConfirmationReceipt(record);
    });
  }
}
