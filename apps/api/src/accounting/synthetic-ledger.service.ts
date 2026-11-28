import {ConflictException,NotFoundException,UnprocessableEntityException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import type {AuthenticatedUserContext} from '../auth/auth.types';
import {PrismaService} from '../prisma/prisma.service';
import {AuditService} from '../audit/audit.service';
import {satangText,thbSatang,validateJournal,trialBalance,type JournalLine} from './ledger-contract';
import * as input from '../hr/hr-input';

type Tx=Prisma.TransactionClient;
type Line=JournalLine&{projectId:string|null};
type Command={sourceEventKey:string;periodId:string;ruleRevisionId:string;postingDate:Date;lines:Line[];reversesJournalId:string|null};
type Capability='view'|'draft'|'post'|'reverse';
const deny=()=>new NotFoundException({code:'GL_NOT_FOUND'});
const conflict=()=>new ConflictException({code:'GL_CONFLICT'});
const invalid=()=>new UnprocessableEntityException({code:'GL_INVALID'});
const sourceType='SYNTHETIC_GENERAL';
/** Internal, deliberately unregistered candidate. Only a disposable test
 * composition may construct it with an exact Company and rule allowlist.
 * No controller, runtime DI provider, operational source or real grant. */
export class SyntheticLedgerService {
 constructor(private readonly db:PrismaService,private readonly audit:AuditService,
  private readonly scope:Readonly<{companyId:string;ruleRevisionId:string}>){}
 private async actor(tx:Tx,supplied:AuthenticatedUserContext,capability:Capability){
  if(process.env.NODE_ENV!=='test'||supplied.companyId!==this.scope.companyId)throw deny();
  const session=await tx.userSession.findFirst({where:{id:supplied.sessionId,userId:supplied.userId,revokedAt:null,expiresAt:{gt:new Date()}}});
  const user=await tx.user.findFirst({where:{id:supplied.userId,companyId:this.scope.companyId,isActive:true,company:{isActive:true}},
   include:{userRoles:{include:{role:{include:{rolePermissions:{include:{permission:true}}}}}}}});
  if(!session||!user)throw deny();
  const roles=user.userRoles.filter(r=>r.companyId===user.companyId&&r.role.companyId===user.companyId&&r.role.isActive).map(r=>r.role);
  const permissions=[...new Set(roles.flatMap(r=>r.rolePermissions.map(p=>p.permission.permissionCode)))];
  if(!permissions.includes('accounting.synthetic.'+capability))throw deny();
  return {...supplied,email:user.email,displayName:user.displayName,csrfTokenHash:session.csrfTokenHash,roleCodes:roles.map(r=>r.roleCode),permissions};
 }
 private parse(raw:unknown):Command{
  const v=input.object(raw,['sourceEventKey','periodId','ruleRevisionId','postingDate','lines']);
  const event=input.text(v.sourceEventKey,200);
  if(!/^SYNTHETIC:[0-9a-f-]{36}$/.test(event))throw invalid();
  input.uuid(event.slice(10));
  if(!Array.isArray(v.lines)||v.lines.length<2||v.lines.length>1000)throw invalid();
  const lines=v.lines.map(rawLine=>{
   const l=input.object(rawLine,['accountId','projectId','side','amount']);
   const amount=input.text(l.amount,20);
   let normalized:string;
   try{normalized=satangText(thbSatang(amount));}catch{throw invalid();}
   return {companyId:this.scope.companyId,accountId:input.uuid(l.accountId),projectId:l.projectId==null?null:input.uuid(l.projectId),side:input.choice(l.side,['DEBIT','CREDIT'] as const),amount:normalized};
  });
  try{validateJournal(this.scope.companyId,lines);}catch{throw invalid();}
  return {sourceEventKey:event,periodId:input.uuid(v.periodId),ruleRevisionId:input.uuid(v.ruleRevisionId),postingDate:input.day(v.postingDate),lines,reversesJournalId:null};
 }
 private async validate(tx:Tx,c:Command){
  const companyId=this.scope.companyId;
  if(c.ruleRevisionId!==this.scope.ruleRevisionId||!await tx.glRuleRevision.count({where:{id:c.ruleRevisionId,companyId,sourceType,evidenceReference:'DISPOSABLE_NATIVE_TEST_ONLY'}}))throw deny();
  const period=await tx.glPeriod.findFirst({where:{id:c.periodId,companyId,closedAt:null,startDate:{lte:c.postingDate},endDate:{gte:c.postingDate}}});
  if(!period)throw conflict();
  const accounts=[...new Set(c.lines.map(l=>l.accountId))],projects=[...new Set(c.lines.flatMap(l=>l.projectId?[l.projectId]:[]))];
  if(await tx.glAccount.count({where:{id:{in:accounts},companyId,isActive:true}})!==accounts.length||
     await tx.project.count({where:{id:{in:projects},companyId,isActive:true}})!==projects.length)throw deny();
 }
 private transaction<T>(fn:(tx:Tx)=>Promise<T>){return this.db.$transaction(fn,{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});}
 /** Preview only. No unsealed journal or persistent draft enters trial balance. */
 async preview(supplied:AuthenticatedUserContext,raw:unknown){
  const c=this.parse(raw);
  return this.transaction(async tx=>{await this.actor(tx,supplied,'draft');await this.validate(tx,c);
   return {sourceEventKey:c.sourceEventKey,postingDate:c.postingDate.toISOString().slice(0,10),...validateJournal(this.scope.companyId,c.lines),lines:c.lines};});
 }
 private async append(tx:Tx,auth:AuthenticatedUserContext,c:Command){
  const companyId=this.scope.companyId;
  // Exact event identity is durable; compare all normalized facts on replay.
  const existing=await tx.glJournal.findUnique({where:{companyId_sourceEventKey:{companyId,sourceEventKey:c.sourceEventKey}},include:{lines:{orderBy:{lineNo:'asc'}}}});
  if(existing){
   if(!existing.sealedAt||existing.actorUserId!==auth.userId||existing.periodId!==c.periodId||existing.ruleRevisionId!==c.ruleRevisionId||
      existing.sourceType!==sourceType||existing.postingDate.getTime()!==c.postingDate.getTime()||existing.reversesJournalId!==c.reversesJournalId||
      existing.lines.length!==c.lines.length||existing.lines.some((l,i)=>{const x=c.lines[i]!;return l.accountId!==x.accountId||l.projectId!==x.projectId||l.side!==x.side||l.amountSatang!==thbSatang(x.amount);}))throw conflict();
   return {id:existing.id,sourceEventKey:existing.sourceEventKey};
  }
  await this.validate(tx,c);
  const j=await tx.glJournal.create({data:{companyId,periodId:c.periodId,ruleRevisionId:c.ruleRevisionId,sourceEventKey:c.sourceEventKey,sourceType,postingDate:c.postingDate,actorUserId:auth.userId,reversesJournalId:c.reversesJournalId}});
  await tx.glJournalLine.createMany({data:c.lines.map((l,i)=>({companyId,journalId:j.id,lineNo:i+1,accountId:l.accountId,projectId:l.projectId,side:l.side,amountSatang:thbSatang(l.amount)}))});
  await tx.glJournal.update({where:{id:j.id},data:{sealedAt:new Date()}});
  await this.audit.record({auth,entityType:'GL_SYNTHETIC_JOURNAL',entityId:j.id,action:c.reversesJournalId?'REVERSE':'POST',newValues:{sourceEventKey:c.sourceEventKey,periodId:c.periodId,ruleRevisionId:c.ruleRevisionId,reversesJournalId:c.reversesJournalId}},tx);
  return {id:j.id,sourceEventKey:j.sourceEventKey};
 }
 async post(supplied:AuthenticatedUserContext,raw:unknown){
  const c=this.parse(raw);
  return this.transaction(async tx=>{const auth=await this.actor(tx,supplied,'post');return this.append(tx,auth,c);});
 }
 async reverse(supplied:AuthenticatedUserContext,originalId:string,raw:unknown){
  input.uuid(originalId);
  const v=input.object(raw,['sourceEventKey','periodId','postingDate']);
  return this.transaction(async tx=>{
   const auth=await this.actor(tx,supplied,'reverse');
   const original=await tx.glJournal.findFirst({where:{id:originalId,companyId:this.scope.companyId,ruleRevisionId:this.scope.ruleRevisionId,sourceType,sealedAt:{not:null},reversesJournalId:null},include:{lines:{orderBy:{lineNo:'asc'}}}});
   if(!original)throw deny();
   const c=this.parse({...v,ruleRevisionId:original.ruleRevisionId,lines:original.lines.map(l=>({accountId:l.accountId,projectId:l.projectId,side:l.side==='DEBIT'?'CREDIT':'DEBIT',amount:satangText(l.amountSatang)}))});
   return this.append(tx,auth,{...c,reversesJournalId:original.id});
  });
 }
 /** Exact source-event drilldown, including the immutable reverse link. */
 async journalBySource(supplied:AuthenticatedUserContext,sourceEventKey:string){
  const key=input.text(sourceEventKey,200);
  if(!key.startsWith('SYNTHETIC:'))throw deny();
  input.uuid(key.slice(10));
  return this.transaction(async tx=>{
   await this.actor(tx,supplied,'view');
   const row=await tx.glJournal.findFirst({where:{companyId:this.scope.companyId,sourceEventKey:key,ruleRevisionId:this.scope.ruleRevisionId,sourceType,sealedAt:{not:null}},
     select:{id:true,sourceEventKey:true,sourceType:true,periodId:true,postingDate:true,currencyCode:true,ruleRevisionId:true,reversesJournalId:true,
      reversal:{select:{id:true,sourceEventKey:true,sealedAt:true,sourceType:true,ruleRevisionId:true}},ruleRevision:{select:{ruleCode:true,version:true,evidenceReference:true}},
      lines:{orderBy:{lineNo:'asc'},select:{lineNo:true,accountId:true,projectId:true,side:true,amountSatang:true,account:{select:{code:true,name:true}}}}}});
   if(!row)throw deny();
   const reversal=row.reversal;
   return {id:row.id,sourceEventKey:row.sourceEventKey,sourceType:row.sourceType,periodId:row.periodId,postingDate:row.postingDate.toISOString().slice(0,10),
    currencyCode:row.currencyCode,ruleRevisionId:row.ruleRevisionId,rule:row.ruleRevision,reversesJournalId:row.reversesJournalId,
    reversal:reversal&&reversal.sealedAt&&reversal.sourceType===sourceType&&reversal.ruleRevisionId===this.scope.ruleRevisionId?{id:reversal.id,sourceEventKey:reversal.sourceEventKey}:null,
    lines:row.lines.map(({amountSatang,...line})=>({...line,amount:satangText(amountSatang)}))};
  });
 }
 async balance(supplied:AuthenticatedUserContext,periodId:string){
  input.uuid(periodId);
  return this.transaction(async tx=>{
   await this.actor(tx,supplied,'view');
   const companyId=this.scope.companyId;
   if(!await tx.glPeriod.count({where:{id:periodId,companyId}}))throw deny();
   const journals=await tx.glJournal.findMany({where:{companyId,periodId,ruleRevisionId:this.scope.ruleRevisionId,sourceType,sealedAt:{not:null}},take:1001,include:{lines:true}});
   if(journals.length>1000)throw conflict(); // never silently truncate a balance
   return trialBalance(companyId,journals.map(j=>j.lines.map(l=>({companyId:l.companyId,accountId:l.accountId,side:input.choice(l.side,['DEBIT','CREDIT'] as const),amount:satangText(l.amountSatang)}))));
  });
 }
}
