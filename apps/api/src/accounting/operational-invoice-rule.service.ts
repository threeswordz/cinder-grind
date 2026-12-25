import type {Prisma} from '@prisma/client';
import type {AuthenticatedUserContext} from '../auth/auth.types';
import type {PrismaService} from '../prisma/prisma.service';
import type {ProjectAccessService} from '../projects/project-access.service';
import {withXpAuthorityRead} from '../authorization/xp-authority-transaction';
import {postingUuid,pinGlWriterCredentials,type GlWriterCredentials} from './operational-gl-policy';
import {INVOICE_RULE_PREPARE,INVOICE_RULE_REVIEW,INVOICE_RULE_APPROVE,pinInvoiceRuleProposal,pinInvoiceRuleReview,type InvoiceRuleProposal,type InvoiceRuleReview} from './operational-invoice-rule';
const hold=():never=>{throw Error('OPERATIONAL_INVOICE_RULE_HOLD');};
const one=(rows:readonly {value:InvoiceRuleReview}[])=>rows.length===1&&rows[0]?.value?rows[0].value:hold();
export class OperationalInvoiceRuleService{
 constructor(private readonly prisma:PrismaService,private readonly access:ProjectAccessService){}
 private async inScope(auth:AuthenticatedUserContext,credentials:GlWriterCredentials,projectId:string,permissions:readonly string[],work:(tx:Prisma.TransactionClient,a:AuthenticatedUserContext,c:GlWriterCredentials)=>Promise<InvoiceRuleReview>){
  const c=pinGlWriterCredentials(credentials);if(!postingUuid(projectId))return hold();
  return withXpAuthorityRead(this.prisma,auth,async({tx,auth:a})=>{
   if(!permissions.every(p=>a.permissions.includes(p)))return hold();
   await this.access.assertAccess(a,projectId,tx);
   return work(tx,a,c);
  });
 }
 async prepare(auth:AuthenticatedUserContext,credentials:GlWriterCredentials,projectId:string,raw:InvoiceRuleProposal){
  const p=pinInvoiceRuleProposal(raw);
  return this.inScope(auth,credentials,projectId,[INVOICE_RULE_PREPARE],async(tx,a,c)=>{
   const row=one(await tx.$queryRaw<{value:InvoiceRuleReview}[]>`SELECT gl_operational_private.prepare_invoice_rule(${a.companyId}::uuid,${projectId}::uuid,${a.userId}::uuid,${a.sessionId}::uuid,${c.sessionToken},${c.csrfToken},${JSON.stringify(p)}::jsonb) AS value`);
   return pinInvoiceRuleReview(row,a.companyId,projectId,p.revisionId);
  });
 }
 async review(auth:AuthenticatedUserContext,credentials:GlWriterCredentials,projectId:string,revisionId:string){
  if(!postingUuid(revisionId))return hold();
  return this.inScope(auth,credentials,projectId,[INVOICE_RULE_REVIEW],(tx,a,c)=>readInvoiceRule(tx,a,c,projectId,revisionId));
 }
 async approve(auth:AuthenticatedUserContext,credentials:GlWriterCredentials,projectId:string,revisionId:string,pin:string,reference:string){
  if(!postingUuid(revisionId)||typeof pin!=='string'||!/^[a-f0-9]{64}$/.test(pin)||typeof reference!=='string'||reference.trim()!==reference||reference.length<1||reference.length>200)return hold();
  return this.inScope(auth,credentials,projectId,[INVOICE_RULE_REVIEW,INVOICE_RULE_APPROVE],async(tx,a,c)=>{
   const row=one(await tx.$queryRaw<{value:InvoiceRuleReview}[]>`SELECT gl_operational_private.approve_invoice_rule(${a.companyId}::uuid,${projectId}::uuid,${a.userId}::uuid,${a.sessionId}::uuid,${c.sessionToken},${c.csrfToken},${revisionId}::uuid,${pin},${reference}) AS value`);
   const r=pinInvoiceRuleReview(row,a.companyId,projectId,revisionId);
   if(r.state!=='APPROVED'||r.approvedByUserId!==a.userId||r.proposalPin!==pin||r.approvalReference!==reference)return hold();
   return r;
  });
 }
}
export async function readInvoiceRule(tx:Prisma.TransactionClient,a:AuthenticatedUserContext,c:GlWriterCredentials,projectId:string,revisionId:string){
 const row=one(await tx.$queryRaw<{value:InvoiceRuleReview}[]>`SELECT gl_operational_private.review_invoice_rule(${a.companyId}::uuid,${projectId}::uuid,${a.userId}::uuid,${a.sessionId}::uuid,${c.sessionToken},${c.csrfToken},${revisionId}::uuid) AS value`);
 return pinInvoiceRuleReview(row,a.companyId,projectId,revisionId);
}
