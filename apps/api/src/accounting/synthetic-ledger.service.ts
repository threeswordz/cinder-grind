import type { XpAuthorityReadTransaction } from '../authorization/xp-authority-transaction';
import {createHash as closeEvidenceHash} from 'node:crypto';
import {closeEvidencePayload} from './close-evidence-payload';
import {closeReviewContent} from './close-review-content';
import {closeReviewPin,runReviewedClose,matchesReviewedLock} from './close-review-guard';
import {ConflictException,NotFoundException,UnprocessableEntityException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import type {AuthenticatedUserContext} from '../auth/auth.types';
import {PrismaService} from '../prisma/prisma.service';
import {AuditService} from '../audit/audit.service';
import {satangText,thbSatang,validateJournal,trialBalance,trialBalanceExport,profitLossMovementExport,type JournalLine} from './ledger-contract';
import * as input from '../hr/hr-input';
import {observeSyntheticClose} from './close-preflight';
import {ProjectAccessService} from '../projects/project-access.service';
import {ProjectScopeService} from '../authorization/project-scope.service';
import {AuthorizationService} from '../authorization/authorization.service';

type Tx=Prisma.TransactionClient;
type Line=JournalLine&{projectId:string|null};
type Command={sourceEventKey:string;periodId:string;ruleRevisionId:string;postingDate:Date;lines:Line[];reversesJournalId:string|null;draftRevisionId?:string};
type Capability='view'|'draft'|'post'|'reverse'|'accounts'|'periods'|'mapping';
type Mapping={debitAccountIds:string[];creditAccountIds:string[]};
const deny=()=>new NotFoundException({code:'GL_NOT_FOUND'});
const conflict=()=>new ConflictException({code:'GL_CONFLICT'});
const invalid=()=>new UnprocessableEntityException({code:'GL_INVALID'});
const sourceType='SYNTHETIC_GENERAL';
/** Internal, deliberately unregistered candidate. Only a disposable test
 * composition may construct it with an exact Company and rule allowlist.
 * No controller, runtime DI provider, operational source or real grant. */
export class SyntheticLedgerService {
 constructor(private readonly db:PrismaService,private readonly audit:AuditService,
  private readonly scope:Readonly<{companyId:string;ruleRevisionId:string;projectIds?:readonly string[]}>){}
 private projectAccess(){return new ProjectAccessService(this.db,new ProjectScopeService(new AuthorizationService()));}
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
 private mappingFacts(raw:unknown):Mapping{
  const v=input.object(raw,['debitAccountIds','creditAccountIds']);
  const ids=(value:unknown)=>{
   if(!Array.isArray(value)||value.length<1||value.length>1000)throw invalid();
   const result=value.map(input.uuid);
   if(new Set(result).size!==result.length)throw invalid();
   return result.sort();
  };
  return {debitAccountIds:ids(v.debitAccountIds),creditAccountIds:ids(v.creditAccountIds)};
 }
 private async pinnedMapping(tx:Tx){
  const row=await tx.glRuleRevision.findFirst({where:{id:this.scope.ruleRevisionId,companyId:this.scope.companyId,sourceType,evidenceReference:'DISPOSABLE_NATIVE_TEST_ONLY'}});
  if(!row||row.syntheticMapping===null)throw deny();
  return {id:row.id,ruleCode:row.ruleCode,version:row.version,sourceType:row.sourceType,evidenceReference:row.evidenceReference,mapping:this.mappingFacts(row.syntheticMapping)};
 }
 /** Append-only synthetic COA. Existing journal account identity is not edited. */
 async createAccount(supplied:AuthenticatedUserContext,raw:unknown){
  const v=input.object(raw,['code','name','accountType']);
  const code=input.text(v.code,50),name=input.text(v.name,200);
  if(!/^SYN-[A-Z0-9-]+$/.test(code))throw invalid();
  const accountType=input.choice(v.accountType,['ASSET','LIABILITY','EQUITY','REVENUE','EXPENSE'] as const);
  return this.transaction(async tx=>{
   const auth=await this.actor(tx,supplied,'accounts'),companyId=this.scope.companyId;
   const old=await tx.glAccount.findUnique({where:{companyId_code:{companyId,code}}});
   if(old){if(old.name!==name||old.accountType!==accountType||!old.isActive)throw conflict();return old;}
   const row=await tx.glAccount.create({data:{companyId,code,name,accountType}});
   await this.audit.record({auth,entityType:'GL_SYNTHETIC_ACCOUNT',entityId:row.id,action:'CREATE',newValues:{code,name,accountType}},tx);
   return row;
  });
 }
 async accounts(supplied:AuthenticatedUserContext){
  return this.transaction(async tx=>{
   await this.actor(tx,supplied,'view');
   const rows=await tx.glAccount.findMany({where:{companyId:this.scope.companyId},orderBy:{code:'asc'},take:1001});
   if(rows.length>1000)throw conflict();return rows;
  });
 }
 async createPeriod(supplied:AuthenticatedUserContext,raw:unknown){
  const v=input.object(raw,['startDate','endDate']),startDate=input.day(v.startDate),endDate=input.day(v.endDate);
  if(startDate>endDate)throw invalid();
  return this.transaction(async tx=>{
   const auth=await this.actor(tx,supplied,'periods'),companyId=this.scope.companyId;
   const old=await tx.glPeriod.findUnique({where:{companyId_startDate:{companyId,startDate}}});
   if(old){if(old.endDate.getTime()!==endDate.getTime())throw conflict();return old;}
   if(await tx.glPeriod.count({where:{companyId,startDate:{lte:endDate},endDate:{gte:startDate}}}))throw conflict();
   const row=await tx.glPeriod.create({data:{companyId,startDate,endDate}});
   await this.audit.record({auth,entityType:'GL_SYNTHETIC_PERIOD',entityId:row.id,action:'CREATE',newValues:{startDate:startDate.toISOString(),endDate:endDate.toISOString()}},tx);
   return row;
  });
 }
 async periods(supplied:AuthenticatedUserContext){
  return this.transaction(async tx=>{
   await this.actor(tx,supplied,'view');
   const rows=await tx.glPeriod.findMany({where:{companyId:this.scope.companyId},orderBy:{startDate:'asc'},take:1001});
   if(rows.length>1000)throw conflict();return rows;
  });
 }
 /** One-way lock: reopening needs a separately approved policy. */
 async lockPeriod(supplied:AuthenticatedUserContext,periodId:string,rawPin?:unknown){
  input.uuid(periodId);
  let expected:string|undefined;
  try{expected=closeReviewPin(rawPin);}catch{throw invalid();}
  return this.transaction(async tx=>{
   const auth=await this.actor(tx,supplied,'periods'),companyId=this.scope.companyId;
   const old=await tx.glPeriod.findFirst({where:{id:periodId,companyId}});
   if(!old)throw deny();
   try{return await runReviewedClose(expected,{
    readLockedReplay:async pin=>{
     if(!old.closedAt)return undefined;
     await this.actor(tx,supplied,'view');
     const receipts=await tx.auditLog.findMany({where:{companyId,entityType:'GL_SYNTHETIC_PERIOD',entityId:old.id,action:'LOCK'},take:2,
      select:{companyId:true,entityType:true,entityId:true,action:true,actorUserId:true,newValues:true}});
     if(!matchesReviewedLock({companyId,periodId:old.id,actorUserId:auth.userId,ruleRevisionId:this.scope.ruleRevisionId,closedAt:old.closedAt},pin,receipts))throw Error('GL_CLOSE_REVIEW_STALE');
     return old;
    },
    readFingerprint:async()=>(await this.readCloseObservation(tx,supplied,periodId)).evidenceFingerprint,
    lock:async()=>{
     if(old.closedAt)return old;
     const row=await tx.glPeriod.update({where:{id:old.id},data:{closedAt:new Date()}});
     await this.audit.record({auth,entityType:'GL_SYNTHETIC_PERIOD',entityId:row.id,action:'LOCK',newValues:{closedAt:row.closedAt!.toISOString(),...(expected===undefined?{}:{reviewedEvidenceFingerprint:expected,ruleRevisionId:this.scope.ruleRevisionId})}},tx);
     return row;
    },
   });}catch(e){if(e instanceof Error&&e.message==='GL_CLOSE_REVIEW_STALE')throw new ConflictException({code:'GL_CLOSE_REVIEW_STALE'});throw e;}
  });
 }
 /** One immutable explicit mapping at the composition-pinned revision. */
 async registerMapping(supplied:AuthenticatedUserContext,raw:unknown){
  const v=input.object(raw,['ruleCode','version','mapping']),ruleCode=input.text(v.ruleCode,50),version=input.integer(v.version,1),mapping=this.mappingFacts(v.mapping);
  if(!/^SYNTHETIC(?:-[A-Z0-9-]+)?$/.test(ruleCode))throw invalid();
  return this.transaction(async tx=>{
   const auth=await this.actor(tx,supplied,'mapping'),companyId=this.scope.companyId,id=this.scope.ruleRevisionId;
   const old=await tx.glRuleRevision.findUnique({where:{id}});
   if(old){
    if(old.companyId!==companyId||old.sourceType!==sourceType||old.evidenceReference!=='DISPOSABLE_NATIVE_TEST_ONLY'||old.ruleCode!==ruleCode||old.version!==version||input.stable(old.syntheticMapping)!==input.stable(mapping))throw conflict();
    return this.pinnedMapping(tx);
   }
   const accountIds=[...new Set([...mapping.debitAccountIds,...mapping.creditAccountIds])];
   if(await tx.glAccount.count({where:{id:{in:accountIds},companyId,isActive:true}})!==accountIds.length)throw deny();
   await tx.glRuleRevision.create({data:{id,companyId,ruleCode,version,sourceType,evidenceReference:'DISPOSABLE_NATIVE_TEST_ONLY',syntheticMapping:mapping}});
   await this.audit.record({auth,entityType:'GL_SYNTHETIC_MAPPING',entityId:id,action:'REGISTER',newValues:{ruleCode,version,mapping}},tx);
   return this.pinnedMapping(tx);
  });
 }
 async mapping(supplied:AuthenticatedUserContext){
  return this.transaction(async tx=>{await this.actor(tx,supplied,'view');return this.pinnedMapping(tx);});
 }
 /** Only explicitly pinned disposable Projects, intersected with the canonical live
  * Employee/member scope. No grants or Company-wide Project discovery. */
 private async projectWhere(tx:Tx,auth:AuthenticatedUserContext):Promise<Prisma.ProjectWhereInput>{
  const ids=[...new Set(this.scope.projectIds??[])];
  if(ids.length>1000)throw conflict();
  return {AND:[await this.projectAccess().scopeWhere(auth,tx),{companyId:this.scope.companyId,isActive:true,id:{in:ids}}]};
 }
 async projects(supplied:AuthenticatedUserContext){
  return this.transaction(async tx=>{
   const auth=await this.actor(tx,supplied,'view');
   return tx.project.findMany({where:await this.projectWhere(tx,auth),orderBy:{projectCode:'asc'},select:{id:true,projectCode:true,projectName:true}});
  });
 }
 private async validateProjects(tx:Tx,auth:AuthenticatedUserContext,c:Command){
  const ids=[...new Set(c.lines.flatMap(l=>l.projectId?[l.projectId]:[]))];
  if(!ids.length)return;
  if(await tx.project.count({where:{AND:[await this.projectWhere(tx,auth),{id:{in:ids}}]}})!==ids.length)throw deny();
 }
 private async validate(tx:Tx,c:Command){
  const companyId=this.scope.companyId;
  if(c.ruleRevisionId!==this.scope.ruleRevisionId)throw deny();
  const {mapping}=await this.pinnedMapping(tx);
  for(const line of c.lines){
   const debit=c.reversesJournalId?line.side==='CREDIT':line.side==='DEBIT';
   if(!(debit?mapping.debitAccountIds:mapping.creditAccountIds).includes(line.accountId))throw deny();
  }
  const period=await tx.glPeriod.findFirst({where:{id:c.periodId,companyId,closedAt:null,startDate:{lte:c.postingDate},endDate:{gte:c.postingDate}}});
  if(!period)throw conflict();
  const accounts=[...new Set(c.lines.map(l=>l.accountId))],projects=[...new Set(c.lines.flatMap(l=>l.projectId?[l.projectId]:[]))];
  if(await tx.glAccount.count({where:{id:{in:accounts},companyId,isActive:true}})!==accounts.length||
     await tx.project.count({where:{id:{in:projects},companyId,isActive:true}})!==projects.length)throw deny();
 }
 private transaction<T>(fn:(tx:Tx)=>Promise<T>){return this.db.$transaction(fn,{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});}
 private draftLines(c:Command){return c.lines.map(({accountId,projectId,side,amount})=>({accountId,projectId,side,amount}));}
 /** Preview only. No unsealed journal or persistent draft enters trial balance. */
 async preview(supplied:AuthenticatedUserContext,raw:unknown){
  const c=this.parse(raw);
  return this.transaction(async tx=>{const auth=await this.actor(tx,supplied,'draft');await this.validateProjects(tx,auth,c);await this.validate(tx,c);
   return {sourceEventKey:c.sourceEventKey,postingDate:c.postingDate.toISOString().slice(0,10),...validateJournal(this.scope.companyId,c.lines),lines:c.lines};});
 }
 private async append(tx:Tx,auth:AuthenticatedUserContext,c:Command){
  const companyId=this.scope.companyId;
  await this.validateProjects(tx,auth,c);
  // Exact event identity is durable; compare all normalized facts on replay.
  const existing=await tx.glJournal.findUnique({where:{companyId_sourceEventKey:{companyId,sourceEventKey:c.sourceEventKey}},include:{lines:{orderBy:{lineNo:'asc'}}}});
  if(existing){
   if(!existing.sealedAt||existing.actorUserId!==auth.userId||existing.periodId!==c.periodId||existing.ruleRevisionId!==c.ruleRevisionId||
      existing.sourceType!==sourceType||existing.postingDate.getTime()!==c.postingDate.getTime()||existing.reversesJournalId!==c.reversesJournalId||existing.draftRevisionId!==(c.draftRevisionId??null)||
      existing.lines.length!==c.lines.length||existing.lines.some((l,i)=>{const x=c.lines[i]!;return l.accountId!==x.accountId||l.projectId!==x.projectId||l.side!==x.side||l.amountSatang!==thbSatang(x.amount);}))throw conflict();
   return {id:existing.id,sourceEventKey:existing.sourceEventKey};
  }
  await this.validate(tx,c);
  const j=await tx.glJournal.create({data:{companyId,periodId:c.periodId,ruleRevisionId:c.ruleRevisionId,sourceEventKey:c.sourceEventKey,sourceType,postingDate:c.postingDate,actorUserId:auth.userId,reversesJournalId:c.reversesJournalId,draftRevisionId:c.draftRevisionId??null}});
  await tx.glJournalLine.createMany({data:c.lines.map((l,i)=>({companyId,journalId:j.id,lineNo:i+1,accountId:l.accountId,projectId:l.projectId,side:l.side,amountSatang:thbSatang(l.amount)}))});
  await tx.glJournal.update({where:{id:j.id},data:{sealedAt:new Date()}});
  await this.audit.record({auth,entityType:'GL_SYNTHETIC_JOURNAL',entityId:j.id,action:c.reversesJournalId?'REVERSE':'POST',newValues:{sourceEventKey:c.sourceEventKey,periodId:c.periodId,ruleRevisionId:c.ruleRevisionId,reversesJournalId:c.reversesJournalId,draftRevisionId:c.draftRevisionId??null}},tx);
  return {id:j.id,sourceEventKey:j.sourceEventKey};
 }
 /** Append immutable non-ledger draft versions, replay only identical normalized facts. */
 async saveDraft(supplied:AuthenticatedUserContext,raw:unknown){
  return this.transaction(tx=>this.saveDraftInTransaction(tx,supplied,raw));
 }
 /** Internal disposable settlement composition; the enclosing authority
  * fence must already own this Serializable transaction. No route admits it. */
 async saveFencedDraft(scope:XpAuthorityReadTransaction,batchCommandPin:string,raw:unknown){
  if(process.env.NODE_ENV!=='test'||!scope.auth.permissions.includes('accounting.synthetic.draft')||
     scope.auth.companyId!==this.scope.companyId||typeof scope.epoch!=='bigint'||scope.epoch<0n||
     typeof batchCommandPin!=='string'||!/^[0-9a-f]{64}$/.test(batchCommandPin))throw deny();
  return this.saveDraftInTransaction(scope.tx,scope.auth,raw,batchCommandPin);
 }
 private async saveDraftInTransaction(tx:Tx,supplied:AuthenticatedUserContext,raw:unknown,batchCommandPin?:string){
  const v=input.object(raw,['draftId','expectedVersion','command']),id=input.uuid(v.draftId),version=input.integer(v.expectedVersion)+1,c=this.parse(v.command);
   const auth=await this.actor(tx,supplied,'draft'),companyId=this.scope.companyId,lines=this.draftLines(c);
   await this.validateProjects(tx,auth,c);
   const old=await tx.glJournalDraft.findFirst({where:{id,companyId}});
   if(old){
    if(old.makerUserId!==auth.userId||old.version!==version||old.sourceEventKey!==c.sourceEventKey||old.periodId!==c.periodId||old.ruleRevisionId!==c.ruleRevisionId||
      old.postingDate.getTime()!==c.postingDate.getTime()||input.stable(old.lines)!==input.stable(lines))throw conflict();
    const saves=await tx.auditLog.findMany({where:{companyId,entityType:'GL_SYNTHETIC_DRAFT',entityId:id,action:'SAVE'},take:2,
      select:{actorUserId:true,newValues:true}});
    const evidence=saves[0]?.newValues;
    if(saves.length!==1||saves[0]?.actorUserId!==auth.userId||!evidence||typeof evidence!=='object'||Array.isArray(evidence)||
      evidence.sourceEventKey!==c.sourceEventKey||evidence.version!==version||evidence.batchCommandPin!==batchCommandPin)throw conflict();
    return {id:old.id,version:old.version,sourceEventKey:old.sourceEventKey};
   }
   const last=await tx.glJournalDraft.findFirst({where:{companyId,sourceEventKey:c.sourceEventKey},orderBy:{version:'desc'}});
   if((last?.version??0)!==version-1||last&&last.makerUserId!==auth.userId||await tx.glJournal.count({where:{companyId,sourceEventKey:c.sourceEventKey}}))throw conflict();
   await this.validate(tx,c);
   const row=await tx.glJournalDraft.create({data:{id,companyId,sourceEventKey:c.sourceEventKey,version,periodId:c.periodId,ruleRevisionId:c.ruleRevisionId,postingDate:c.postingDate,makerUserId:auth.userId,lines}});
   await this.audit.record({auth,entityType:'GL_SYNTHETIC_DRAFT',entityId:id,action:'SAVE',newValues:{sourceEventKey:c.sourceEventKey,version,...(batchCommandPin===undefined?{}:{batchCommandPin})}},tx);
   return {id:row.id,version:row.version,sourceEventKey:row.sourceEventKey};
 }
 async draftById(supplied:AuthenticatedUserContext,draftId:string){
  input.uuid(draftId);
  return this.transaction(async tx=>{
   await this.actor(tx,supplied,'view');
   const row=await tx.glJournalDraft.findFirst({where:{id:draftId,companyId:this.scope.companyId,ruleRevisionId:this.scope.ruleRevisionId},select:{id:true,version:true,sourceEventKey:true,periodId:true,ruleRevisionId:true,postingDate:true,lines:true,journal:{select:{id:true}}}});
   if(!row)throw deny();return {...row,postingDate:row.postingDate.toISOString().slice(0,10)};
  });
 }
 async postDraft(supplied:AuthenticatedUserContext,draftId:string,expectedVersion:number){
  input.uuid(draftId);input.integer(expectedVersion,1);
  return this.transaction(async tx=>{
   const auth=await this.actor(tx,supplied,'post'),companyId=this.scope.companyId;
   const row=await tx.glJournalDraft.findFirst({where:{id:draftId,companyId,ruleRevisionId:this.scope.ruleRevisionId}});
   if(!row)throw deny();
   const last=await tx.glJournalDraft.findFirst({where:{companyId,sourceEventKey:row.sourceEventKey},orderBy:{version:'desc'},select:{id:true}});
   if(row.version!==expectedVersion||last?.id!==row.id)throw conflict();
   const c=this.parse({sourceEventKey:row.sourceEventKey,periodId:row.periodId,ruleRevisionId:row.ruleRevisionId,postingDate:row.postingDate.toISOString().slice(0,10),lines:row.lines});
   return this.append(tx,auth,{...c,draftRevisionId:row.id});
  });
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
     select:{id:true,sourceEventKey:true,sourceType:true,periodId:true,postingDate:true,currencyCode:true,ruleRevisionId:true,reversesJournalId:true,draftRevisionId:true,
      reversal:{select:{id:true,sourceEventKey:true,sealedAt:true,sourceType:true,ruleRevisionId:true}},ruleRevision:{select:{ruleCode:true,version:true,evidenceReference:true}},
      lines:{orderBy:{lineNo:'asc'},select:{lineNo:true,accountId:true,projectId:true,side:true,amountSatang:true,account:{select:{code:true,name:true}}}}}});
   if(!row)throw deny();
   const reversal=row.reversal;
   return {id:row.id,sourceEventKey:row.sourceEventKey,sourceType:row.sourceType,periodId:row.periodId,postingDate:row.postingDate.toISOString().slice(0,10),
    currencyCode:row.currencyCode,ruleRevisionId:row.ruleRevisionId,rule:row.ruleRevision,reversesJournalId:row.reversesJournalId,draftRevisionId:row.draftRevisionId,
    reversal:reversal&&reversal.sealedAt&&reversal.sourceType===sourceType&&reversal.ruleRevisionId===this.scope.ruleRevisionId?{id:reversal.id,sourceEventKey:reversal.sourceEventKey}:null,
    lines:row.lines.map(({amountSatang,...line})=>({...line,amount:satangText(amountSatang)}))};
  });
 }
 async journals(supplied:AuthenticatedUserContext,periodId:string){
  input.uuid(periodId);
  return this.transaction(async tx=>{
   await this.actor(tx,supplied,'view');
   const companyId=this.scope.companyId;
   if(!await tx.glPeriod.count({where:{id:periodId,companyId}}))throw deny();
   const rows=await tx.glJournal.findMany({where:{companyId,periodId,ruleRevisionId:this.scope.ruleRevisionId,sourceType,sealedAt:{not:null}},
    orderBy:[{postingDate:'asc'},{id:'asc'}],take:1001,select:{id:true,sourceEventKey:true,postingDate:true,reversesJournalId:true,draftRevisionId:true}});
   if(rows.length>1000)throw conflict();return rows.map(row=>({...row,postingDate:row.postingDate.toISOString().slice(0,10)}));
  });
 }
 async drafts(supplied:AuthenticatedUserContext,periodId:string){
  input.uuid(periodId);
  return this.transaction(async tx=>{
   await this.actor(tx,supplied,'view');
   const companyId=this.scope.companyId;
   if(!await tx.glPeriod.count({where:{id:periodId,companyId}}))throw deny();
   const rows=await tx.glJournalDraft.findMany({where:{companyId,periodId,ruleRevisionId:this.scope.ruleRevisionId},orderBy:[{sourceEventKey:'asc'},{version:'asc'}],take:1001,
    select:{id:true,sourceEventKey:true,version:true,postingDate:true,journal:{select:{id:true}}}});
   if(rows.length>1000)throw conflict();return rows.map(row=>({...row,postingDate:row.postingDate.toISOString().slice(0,10)}));
  });
 }
 private async readPeriodMovements(tx:Tx,supplied:AuthenticatedUserContext,periodId:string){
   await this.actor(tx,supplied,'view');
   const companyId=this.scope.companyId;
   const period=await tx.glPeriod.findFirst({where:{id:periodId,companyId},select:{id:true,startDate:true,endDate:true,closedAt:true}});
   if(!period)throw deny();
   const journals=await tx.glJournal.findMany({where:{companyId,periodId,ruleRevisionId:this.scope.ruleRevisionId,sourceType,sealedAt:{not:null}},take:1001,include:{lines:true}});
   if(journals.length>1000)throw conflict(); // never silently truncate a balance
   const lines=journals.map(j=>j.lines.map(l=>({companyId:l.companyId,accountId:l.accountId,side:input.choice(l.side,['DEBIT','CREDIT'] as const),amount:satangText(l.amountSatang)})));
   return {companyId,period,lines,sealedJournals:journals};
 }
 /** Read-only technical observations, scoped to the existing synthetic rule.
  * All counts and canonical sealed movements use the same transaction snapshot.
  * Does not decide close eligibility or change the existing lock contract. */
 async closePreflight(supplied:AuthenticatedUserContext,periodId:string){
  input.uuid(periodId);
  return this.transaction(tx=>this.readCloseObservation(tx,supplied,periodId));
 }
 private async readCloseObservation(tx:Tx,supplied:AuthenticatedUserContext,periodId:string){
   const {companyId,period,lines,sealedJournals}=await this.readPeriodMovements(tx,supplied,periodId);
   const ruleRevisionId=this.scope.ruleRevisionId;
   const drafts=await tx.glJournalDraft.findMany({where:{companyId,ruleRevisionId},take:1001,
    select:{id:true,companyId:true,periodId:true,ruleRevisionId:true,sourceEventKey:true,version:true,postingDate:true,makerUserId:true,lines:true}});
   const journals=await tx.glJournal.findMany({where:{companyId,periodId,ruleRevisionId,sourceType},take:1001,
    select:{id:true,companyId:true,periodId:true,ruleRevisionId:true,sourceEventKey:true,sealedAt:true,draftRevisionId:true,postingDate:true,reversesJournalId:true,lines:{take:1001,select:{id:true,companyId:true,journalId:true,lineNo:true,accountId:true,projectId:true,side:true,amountSatang:true}}}});
   const ids=[...new Set(lines.flatMap(j=>j.map(l=>l.accountId)))];
   if(ids.length>1000)throw conflict();
   const accounts=await tx.glAccount.findMany({where:{companyId,id:{in:ids}},select:{id:true,companyId:true,code:true,name:true,accountType:true}});
   if(accounts.length!==ids.length)throw conflict();
   try{
    const observed=observeSyntheticClose({companyId,periodId,ruleRevisionId,closedAt:period.closedAt},drafts,journals);
    const movement=trialBalanceExport(companyId,lines,accounts);
    if(observed.sealedJournalCount!==movement.journalCount)throw Error('GL_CLOSE_EVIDENCE_INVALID');
    const original=closeEvidencePayload({companyId,periodId,ruleRevisionId,startDate:period.startDate,endDate:period.endDate,closedAt:period.closedAt},drafts,journals,sealedJournals.flatMap(j=>j.lines));
    const content=closeReviewContent(companyId,drafts,journals,accounts);
    const evidenceFingerprint=closeEvidenceHash('sha256').update(JSON.stringify([original,content])).digest('hex');
    return {...observed,evidenceFingerprint,basis:movement.basis,currencyCode:movement.currencyCode,totalDebit:movement.totalDebit,totalCredit:movement.totalCredit,balanced:movement.balanced};
   }catch{throw conflict();}
 }
 async balance(supplied:AuthenticatedUserContext,periodId:string){
  input.uuid(periodId);
  return this.transaction(async tx=>{
   const {companyId,lines}=await this.readPeriodMovements(tx,supplied,periodId);
   return trialBalance(companyId,lines);
  });
 }
 // Same synthetic Company-level view boundary and serializable snapshot as
 // the existing balance; no new grants, real ledger access or write effects.
 async balanceExport(supplied:AuthenticatedUserContext,periodId:string){
  input.uuid(periodId);
  return this.transaction(async tx=>{
   const {companyId,period,lines}=await this.readPeriodMovements(tx,supplied,periodId);
   const ids=[...new Set(lines.flatMap(j=>j.map(l=>l.accountId)))];
   if(ids.length>1000)throw conflict();
   const accounts=await tx.glAccount.findMany({where:{companyId,id:{in:ids}},select:{id:true,companyId:true,code:true,name:true,accountType:true}});
   if(accounts.length!==ids.length)throw conflict();
   return {periodId:period.id,startDate:period.startDate.toISOString().slice(0,10),endDate:period.endDate.toISOString().slice(0,10),
    locked:period.closedAt!==null,syntheticOnly:true,...trialBalanceExport(companyId,lines,accounts)};
  });
 }
 /** Both statements use one authorized Serializable read, not two requests
  * which could straddle a posting or reversal. Legacy contracts stay intact. */
 async financialMovements(supplied:AuthenticatedUserContext,periodId:string){
  input.uuid(periodId);
  return this.transaction(async tx=>{
   const {companyId,period,lines}=await this.readPeriodMovements(tx,supplied,periodId);
   const ids=[...new Set(lines.flatMap(j=>j.map(l=>l.accountId)))];
   if(ids.length>1000)throw conflict();
   const accounts=await tx.glAccount.findMany({where:{companyId,id:{in:ids}},select:{id:true,companyId:true,code:true,name:true,accountType:true}});
   if(accounts.length!==ids.length)throw conflict();
   const meta={periodId:period.id,startDate:period.startDate.toISOString().slice(0,10),endDate:period.endDate.toISOString().slice(0,10),locked:period.closedAt!==null,syntheticOnly:true as const};
   try{return {balance:{...meta,...trialBalanceExport(companyId,lines,accounts)},profitLoss:{...meta,...profitLossMovementExport(companyId,lines,accounts)}};}catch{throw conflict();}
  });
 }
 // Same read-only sealed movement snapshot and synthetic Company scope as
 // balanceExport. A separate route leaves the established strict export and
 // close-preflight contracts unchanged; no new permission or close action.
 async profitLossMovements(supplied:AuthenticatedUserContext,periodId:string){
  input.uuid(periodId);
  return this.transaction(async tx=>{
   const {companyId,period,lines}=await this.readPeriodMovements(tx,supplied,periodId);
   const ids=[...new Set(lines.flatMap(j=>j.map(l=>l.accountId)))];
   if(ids.length>1000)throw conflict();
   const accounts=await tx.glAccount.findMany({where:{companyId,id:{in:ids}},select:{id:true,companyId:true,code:true,name:true,accountType:true}});
   if(accounts.length!==ids.length)throw conflict();
   try{return {periodId:period.id,startDate:period.startDate.toISOString().slice(0,10),endDate:period.endDate.toISOString().slice(0,10),
    locked:period.closedAt!==null,syntheticOnly:true,...profitLossMovementExport(companyId,lines,accounts)};}catch{throw conflict();}
  });
 }
}
