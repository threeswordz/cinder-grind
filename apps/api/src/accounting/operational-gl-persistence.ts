import type {Prisma} from '@prisma/client';
import type {AuthenticatedUserContext} from '../auth/auth.types';
import type {PrismaService} from '../prisma/prisma.service';
import type {ProjectAccessService} from '../projects/project-access.service';
import {withXpAuthorityRead} from '../authorization/xp-authority-transaction';
import {pinPaymentPostingPolicy,postingUuid,postingDate,pinGlWriterCredentials,pinGlRuleProposal,pinGlRuleListQuery,pinGlRuleReviewPage,type GlRuleListQuery,type GlRuleReviewPage,type GlWriterCredentials,type GlRuleProposal,type PaymentPostingPolicy,type PaymentPostingSelection} from './operational-gl-policy';

export const GL_RULE_PREPARE='accounting.operational.rule.prepare';
export const GL_RULE_REVIEW='accounting.operational.rule.review';
export const GL_RULE_APPROVE='accounting.operational.rule.approve';
export {pinGlWriterCredentials,pinGlRuleProposal,type GlWriterCredentials,type GlRuleProposal} from './operational-gl-policy';
const hold=():never=>{throw Error('OPERATIONAL_GL_WRITER_HOLD');};
const pin=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function one<T>(rows:readonly {value:T}[]):T{
  if(rows.length!==1||rows[0]?.value===undefined||rows[0]?.value===null)return hold();
  return rows[0].value;
}

/** No grants or route registration. Credentials must come from the real
 * authenticated request, never inferred from the auth snapshot/ID/hash. */
export class OperationalGlRuleService {
  constructor(private readonly prisma:PrismaService,private readonly access:ProjectAccessService){}
  private async inScope<T>(auth:AuthenticatedUserContext,credentials:GlWriterCredentials,projectId:string,permissions:readonly string[],work:(tx:Prisma.TransactionClient,effective:AuthenticatedUserContext,c:GlWriterCredentials)=>Promise<T>){
    const pinned=pinGlWriterCredentials(credentials);
    if(!postingUuid(projectId))return hold();
    return withXpAuthorityRead(this.prisma,auth,async({tx,auth:effective})=>{
      if(!permissions.every(p=>effective.permissions.includes(p)))return hold();
      await this.access.assertAccess(effective,projectId,tx);
      return work(tx,effective,pinned);
    });
  }
  async prepare(auth:AuthenticatedUserContext,credentials:GlWriterCredentials,projectId:string,raw:GlRuleProposal){
    const cmd=pinGlRuleProposal(raw);
    return this.inScope(auth,credentials,projectId,[GL_RULE_PREPARE],async(tx,a,c)=>
      one(await tx.$queryRaw<{value:unknown}[]>`SELECT gl_operational_private.prepare_rule(${a.companyId}::uuid,${projectId}::uuid,${a.userId}::uuid,${a.sessionId}::uuid,${c.sessionToken},${c.csrfToken},${JSON.stringify(cmd)}::jsonb) AS value`));
  }
  async list(auth:AuthenticatedUserContext,credentials:GlWriterCredentials,projectId:string,raw:GlRuleListQuery){
    const cmd=pinGlRuleListQuery(raw);
    return this.inScope(auth,credentials,projectId,[GL_RULE_REVIEW],async(tx,a,c)=>{
      const page=one(await tx.$queryRaw<{value:GlRuleReviewPage}[]>`SELECT gl_operational_private.list_rule_reviews(${a.companyId}::uuid,${projectId}::uuid,${a.userId}::uuid,${a.sessionId}::uuid,${c.sessionToken},${c.csrfToken},${cmd.state},${cmd.afterId}::uuid,${cmd.limit}::integer) AS value`);
      return pinGlRuleReviewPage(a.companyId,projectId,cmd,page);
    });
  }
  async review(auth:AuthenticatedUserContext,credentials:GlWriterCredentials,projectId:string,revisionId:string){
    if(!postingUuid(revisionId))return hold();
    return this.inScope(auth,credentials,projectId,[GL_RULE_REVIEW],async(tx,a,c)=>
      one(await tx.$queryRaw<{value:unknown}[]>`SELECT gl_operational_private.review_rule(${a.companyId}::uuid,${projectId}::uuid,${a.userId}::uuid,${a.sessionId}::uuid,${c.sessionToken},${c.csrfToken},${revisionId}::uuid) AS value`));
  }
  async approve(auth:AuthenticatedUserContext,credentials:GlWriterCredentials,projectId:string,revisionId:string,expectedProposalPin:string,reference:string){
    if(!postingUuid(revisionId)||!pin(expectedProposalPin)||typeof reference!=='string'||reference.length<1||reference.length>200||reference.trim()!==reference)return hold();
    return this.inScope(auth,credentials,projectId,[GL_RULE_REVIEW,GL_RULE_APPROVE],async(tx,a,c)=>{
      const result=one(await tx.$queryRaw<{value:PaymentPostingPolicy}[]>`SELECT gl_operational_private.approve_rule(${a.companyId}::uuid,${projectId}::uuid,${a.userId}::uuid,${a.sessionId}::uuid,${c.sessionToken},${c.csrfToken},${revisionId}::uuid,${expectedProposalPin},${reference}) AS value`);
      return pinPaymentPostingPolicy(result);
    });
  }
}

export type PersistedPaymentPlan=Readonly<{policy:PaymentPostingPolicy;periodId:string;postingDate:string;amount:string;makerId:string;sourcePin:string}>;
export type GlBatchMember=Readonly<{paymentId:string;direction:PaymentPostingSelection['direction'];reviewPin:string}>;
export class OperationalGlProtectedWriter {
  async plan(tx:Prisma.TransactionClient,a:AuthenticatedUserContext,c:GlWriterCredentials,s:PaymentPostingSelection):Promise<PersistedPaymentPlan>{
    const result=one(await tx.$queryRaw<{value:PersistedPaymentPlan}[]>`SELECT gl_operational_private.payment_plan(${s.companyId}::uuid,${s.projectId}::uuid,${a.userId}::uuid,${a.sessionId}::uuid,${c.sessionToken},${c.csrfToken},${s.paymentId}::uuid,${s.direction}) AS value`);
    const policy=pinPaymentPostingPolicy(result.policy);
    if(!pin(result.sourcePin)||!postingUuid(result.periodId)||!postingDate(result.postingDate)||!postingUuid(result.makerId)||typeof result.amount!=='string'||policy.companyId!==s.companyId||policy.projectId!==s.projectId||policy.direction!==s.direction)return hold();
    return Object.freeze({...result,policy});
  }
  async append(tx:Prisma.TransactionClient,a:AuthenticatedUserContext,c:GlWriterCredentials,s:PaymentPostingSelection,sourcePin:string,reviewPin:string,batchPin?:string,batchMembers?:readonly GlBatchMember[]){
    const id=one(await tx.$queryRaw<{value:string}[]>`SELECT gl_operational_private.append_payment(${s.companyId}::uuid,${s.projectId}::uuid,${a.userId}::uuid,${a.sessionId}::uuid,${c.sessionToken},${c.csrfToken},${s.paymentId}::uuid,${s.direction},${sourcePin},${reviewPin},${batchPin??null}::text,${batchMembers===undefined?null:JSON.stringify(batchMembers)}::jsonb) AS value`);
    if(!postingUuid(id))return hold();
    return id;
  }
}
