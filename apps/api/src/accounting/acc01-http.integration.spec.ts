import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {Module} from '@nestjs/common';
import {NestFactory,Reflector} from '@nestjs/core';
import {PrismaService} from '../prisma/prisma.service';
import {SessionService} from '../auth/session.service';
import {AuthGuard} from '../auth/auth.guard';
import {CsrfGuard} from '../auth/csrf.guard';
import {PermissionGuard} from '../authorization/permission.guard';
import {AuthorizationService} from '../authorization/authorization.service';
import {AuditService} from '../audit/audit.service';
import {SyntheticLedgerService} from './synthetic-ledger.service';
import {ACC01_SYNTHETIC_SCOPES,Acc01SyntheticController} from './acc01-synthetic.controller';

test('ACC01 disposable HTTP administration, exact drafts and scoped reporting',async()=>{
 const db=new PrismaService();await db.$connect();
 try{
  const suffix=randomUUID().slice(0,8);
  const a=await db.company.create({data:{companyCode:'GL-HTTP-A-'+suffix,companyName:'Synthetic HTTP A'}});
  const b=await db.company.create({data:{companyCode:'GL-HTTP-B-'+suffix,companyName:'Synthetic HTTP B'}});
  const sessions=new SessionService(db);
  async function actor(companyId:string,label:string,caps:string[]){
   const user=await db.user.create({data:{companyId,email:label+'-'+suffix+'@example.invalid',displayName:label,passwordHash:'not-a-login'}});
   const role=await db.role.create({data:{companyId,roleCode:'GL_HTTP_'+label+'_'+suffix,roleName:label}});
   await db.userRole.create({data:{companyId,userId:user.id,roleId:role.id}});
   for(const cap of caps){
    const permission=await db.permission.upsert({where:{permissionCode:'accounting.synthetic.'+cap},create:{permissionCode:'accounting.synthetic.'+cap,moduleCode:'accounting'},update:{}});
    await db.rolePermission.create({data:{roleId:role.id,permissionId:permission.id}});
   }
   return {user,role,session:await sessions.create(user)};
  }
  const maker=await actor(a.id,'MAKER',['view','accounts','periods','mapping','draft']);
  const poster=await actor(a.id,'POSTER',['view','post','reverse']);
  const outsider=await actor(b.id,'FOREIGN',['view','accounts','periods','mapping','draft','post','reverse']);
  const viewer=await actor(a.id,'VIEWER',['view']);
  const makeProject=async(companyId:string,code:string,isActive=true)=>{
   const customer=await db.customer.create({data:{companyId,customerCode:code,customerName:'Synthetic customer'}});
   return db.project.create({data:{companyId,customerId:customer.id,projectCode:code,projectName:'Synthetic '+code,contractValue:'0',contractCurrencyCode:'THB',
    plannedStartDate:new Date('2026-01-01'),plannedCompletionDate:new Date('2027-01-01'),isActive}});
  };
  const assigned=await makeProject(a.id,'SYN-ASSIGNED'),unassigned=await makeProject(a.id,'SYN-UNASSIGNED'),unpinned=await makeProject(a.id,'SYN-UNPINNED'),inactive=await makeProject(a.id,'SYN-INACTIVE',false),foreignProject=await makeProject(b.id,'SYN-FOREIGN');
  const memberships=await Promise.all([maker,poster].map(async who=>{
   const employee=await db.employee.create({data:{companyId:a.id,employeeCode:'GL-'+who.user.displayName,employeeName:'Synthetic member'}});
   await db.user.update({where:{id:who.user.id},data:{employeeId:employee.id}});
   const member=await db.projectMember.create({data:{projectId:assigned.id,employeeId:employee.id,projectRole:'Synthetic accounting'}});
   for(const project of [unpinned,inactive])await db.projectMember.create({data:{projectId:project.id,employeeId:employee.id,projectRole:'Synthetic accounting'}});
   return member;
  }));
  const scopeId=randomUUID(),ruleRevisionId=randomUUID();
  const service=new SyntheticLedgerService(db,new AuditService(db),{companyId:a.id,ruleRevisionId,projectIds:[assigned.id,unassigned.id,inactive.id,foreignProject.id]});
  @Module({controllers:[Acc01SyntheticController],providers:[
   {provide:ACC01_SYNTHETIC_SCOPES,useValue:new Map([[scopeId,service]])},
   {provide:SessionService,useValue:sessions},AuthGuard,CsrfGuard,PermissionGuard,AuthorizationService,Reflector]})
  class Acc01DisposableModule{}
  const app=await NestFactory.create(Acc01DisposableModule,{logger:false});
  try{
   app.setGlobalPrefix('api/v1');await app.listen(0,'127.0.0.1');
   const base=await app.getUrl()+'/api/v1/accounting/synthetic-scopes/';
   const call=async(who:typeof maker|undefined,route:string,status:number,body?:unknown,csrf=true,scope=scopeId)=>{
    const res=await fetch(base+scope+route,{method:body===undefined?'GET':'POST',headers:{
     ...(who?{Cookie:'erp_session='+who.session.sessionToken}:{}),
     ...(who&&csrf?{'x-csrf-token':who.session.csrfToken}:{}),
     ...(body===undefined?{}:{'Content-Type':'application/json'})},
     ...(body===undefined?{}:{body:JSON.stringify(body)})});
    assert.equal(res.status,status,await res.clone().text());
    if(status===200||status===201)assert.equal(res.headers.get('cache-control'),'private, no-store');
    return await res.json() as {data?:unknown};
   };
   const record=(v:unknown)=>{assert.ok(v&&typeof v==='object');return v as Record<string,unknown>;};
   const getId=(v:unknown)=>{const id=record(v).id;assert.equal(typeof id,'string');return id as string;};
   const before=await Promise.all([db.payment.count(),db.supplierInvoice.count(),db.clientInvoice.count(),db.directCostPosting.count(),db.stockTransaction.count()]);
   await call(undefined,'/accounts',401);await call(outsider,'/accounts',404);await call(maker,'/accounts',404,undefined,true,randomUUID());
   await call(undefined,'/projects',401);await call(outsider,'/projects',404);
   assert.deepEqual((await call(maker,'/projects',200)).data,[{id:assigned.id,projectCode:assigned.projectCode,projectName:assigned.projectName}]);
   assert.deepEqual((await call(viewer,'/projects',200)).data,[]);
   const account={code:'SYN-DEBIT',name:'Synthetic debit',accountType:'ASSET'};
   await call(viewer,'/accounts',403,account);await call(maker,'/accounts',403,account,false);
   const debit=getId((await call(maker,'/accounts',201,account)).data);
   const credit=getId((await call(maker,'/accounts',201,{code:'SYN-CREDIT',name:'Synthetic credit',accountType:'EQUITY'})).data);
   const expense=getId((await call(maker,'/accounts',201,{code:'SYN-EXPENSE',name:'Synthetic expense',accountType:'EXPENSE'})).data);
   const revenue=getId((await call(maker,'/accounts',201,{code:'SYN-REVENUE',name:'Synthetic revenue',accountType:'REVENUE'})).data);
   assert.equal(getId((await call(maker,'/accounts',201,account)).data),debit);
   const p=getId((await call(maker,'/periods',201,{startDate:'2026-11-01',endDate:'2026-11-30'})).data);
   const foreign=await db.glAccount.create({data:{companyId:b.id,code:'FOREIGN',name:'Foreign',accountType:'ASSET'}});
   const mapping={ruleCode:'SYNTHETIC',version:1,mapping:{debitAccountIds:[debit,expense],creditAccountIds:[credit,revenue]}};
   await call(maker,'/mapping',404);
   await call(maker,'/mapping',404,{...mapping,mapping:{...mapping.mapping,debitAccountIds:[foreign.id]}});
   await call(maker,'/mapping',201,mapping);await call(viewer,'/mapping',200);
   const command={sourceEventKey:'SYNTHETIC:'+randomUUID(),periodId:p,ruleRevisionId,postingDate:'2026-11-20',
    lines:[{accountId:debit,projectId:assigned.id,side:'DEBIT',amount:'10.01'},{accountId:credit,projectId:null,side:'CREDIT',amount:'10.01'}]};
   for(const denied of [unassigned,unpinned,inactive,foreignProject]){
    await call(maker,'/preview',404,{...command,lines:command.lines.map(l=>({...l,projectId:denied.id}))});
    await call(maker,'/drafts',404,{draftId:randomUUID(),expectedVersion:0,command:{...command,lines:command.lines.map(l=>({...l,projectId:denied.id}))}});
   }
   await call(maker,'/preview',201,command);
   const draftId=randomUUID(),save={draftId,expectedVersion:0,command};
   await call(maker,'/drafts',403,save,false);await call(maker,'/drafts',201,save);
   assert.deepEqual((await call(viewer,'/periods/'+p+'/trial-balance',200)).data,[]);
   await call(outsider,'/drafts/'+draftId,404);
   await call(maker,'/drafts/'+draftId+'/post',403,{expectedVersion:1});
   await call(poster,'/drafts/'+draftId+'/post',403,{expectedVersion:1},false);
   const nextId=randomUUID();
   await call(maker,'/drafts',201,{...save,draftId:nextId,expectedVersion:1});
   await call(poster,'/drafts/'+draftId+'/post',409,{expectedVersion:1});
   await db.projectMember.update({where:{id:memberships[1]!.id},data:{isActive:false}});
   assert.deepEqual((await call(poster,'/projects',200)).data,[]);
   await call(poster,'/drafts/'+nextId+'/post',404,{expectedVersion:2});
   await db.projectMember.update({where:{id:memberships[1]!.id},data:{isActive:true}});
   const posted=await call(poster,'/drafts/'+nextId+'/post',201,{expectedVersion:2});
   assert.deepEqual(await call(poster,'/drafts/'+nextId+'/post',201,{expectedVersion:2}),posted);
   const journalId=getId(posted.data);
   const drill=record((await call(viewer,'/journals/'+encodeURIComponent(command.sourceEventKey),200)).data);
   assert.equal(drill.id,journalId);assert.equal(drill.draftRevisionId,nextId);
   assert.equal((drill.lines as Array<{projectId:string|null}>)[0]?.projectId,assigned.id);
   await call(undefined,'/periods/'+p+'/trial-balance-export',401);
   await call(outsider,'/periods/'+p+'/trial-balance-export',404);
   await call(viewer,'/periods/'+randomUUID()+'/trial-balance-export',404);
   const report=record((await call(viewer,'/periods/'+p+'/trial-balance-export',200)).data);
   assert.equal(report.totalDebit,'10.01');assert.equal(report.totalCredit,'10.01');assert.equal(report.journalCount,1);
   assert.equal(report.basis,'PERIOD_MOVEMENTS_ONLY');assert.equal(report.syntheticOnly,true);
   const balances=(await call(viewer,'/periods/'+p+'/trial-balance',200)).data as Array<{accountId:string;net:string}>;
   assert.equal(balances.find(x=>x.accountId===debit)?.net,'10.01');
   await call(viewer,'/periods/'+p+'/drafts',200);await call(viewer,'/periods/'+p+'/journals',200);
   const reverse={sourceEventKey:'SYNTHETIC:'+randomUUID(),periodId:p,postingDate:'2026-11-21'};
   await db.projectMember.update({where:{id:memberships[1]!.id},data:{isActive:false}});
   await call(poster,'/journals/'+journalId+'/reverse',404,reverse);
   await db.projectMember.update({where:{id:memberships[1]!.id},data:{isActive:true}});
   await call(poster,'/journals/'+journalId+'/reverse',201,reverse);
   const reversed=record((await call(viewer,'/journals/'+encodeURIComponent(reverse.sourceEventKey),200)).data);
   assert.equal((reversed.lines as Array<{projectId:string|null}>)[0]?.projectId,assigned.id);
   const afterReverse=(await call(viewer,'/periods/'+p+'/trial-balance',200)).data as Array<{net:string}>;
   assert.ok(afterReverse.length===2&&afterReverse.every(x=>x.net==='0.00'));
   // ACC08: actual sealed journal movements with recognized account kinds,
   // independent source totals, unposted exclusion, reversal and view ACL.
   const pnl='/periods/'+p+'/profit-loss-movements';
   const paired='/periods/'+p+'/financial-movements';
   await call(undefined,paired,401);await call(outsider,paired,404);
   await call(viewer,'/periods/'+randomUUID()+'/financial-movements',404);
   await call(undefined,pnl,401);await call(outsider,pnl,404);
   await call(viewer,'/periods/'+randomUUID()+'/profit-loss-movements',404);
   const claim=async(d:string,c:string,amount:string)=>{
    const command2={...command,sourceEventKey:'SYNTHETIC:'+randomUUID(),lines:[{accountId:d,projectId:null,side:'DEBIT',amount},{accountId:c,projectId:null,side:'CREDIT',amount}]};
    const id=randomUUID();await call(maker,'/drafts',201,{draftId:id,expectedVersion:0,command:command2});return id;
   };
   const revenueDraft=await claim(debit,revenue,'90.05');
   const unpostedReport=record((await call(viewer,pnl,200)).data);
   assert.equal(unpostedReport.journalCount,2);assert.deepEqual(unpostedReport.rows,[]);assert.equal(unpostedReport.netIncomeMovement,'0.00');
   const revenueJournal=getId((await call(poster,'/drafts/'+revenueDraft+'/post',201,{expectedVersion:1})).data);
   const expenseDraft=await claim(expense,credit,'31.02');
   await call(poster,'/drafts/'+expenseDraft+'/post',201,{expectedVersion:1});
   const pnlReport=record((await call(viewer,pnl,200)).data);
   const sourceReport=record((await call(viewer,'/periods/'+p+'/trial-balance-export',200)).data);
   assert.equal(pnlReport.journalCount,4);assert.equal(pnlReport.sourceTotalDebit,'141.09');assert.equal(pnlReport.sourceTotalDebit,sourceReport.totalDebit);assert.equal(pnlReport.sourceTotalCredit,sourceReport.totalCredit);
   assert.deepEqual([pnlReport.revenueMovement,pnlReport.expenseMovement,pnlReport.netIncomeMovement],['90.05','31.02','59.03']);
   assert.deepEqual((await call(viewer,paired,200)).data,{balance:sourceReport,profitLoss:pnlReport});
   assert.equal(pnlReport.reportType,'PROFIT_LOSS_MOVEMENTS_ONLY');assert.equal(pnlReport.syntheticOnly,true);
   await call(poster,'/journals/'+revenueJournal+'/reverse',201,{...reverse,sourceEventKey:'SYNTHETIC:'+randomUUID()});
   const correctedReport=record((await call(viewer,pnl,200)).data);
   assert.deepEqual([correctedReport.revenueMovement,correctedReport.expenseMovement,correctedReport.netIncomeMovement],['0.00','31.02','-31.02']);
   await call(maker,'/periods/'+p+'/lock',201,{});
   assert.equal(record((await call(viewer,pnl,200)).data).locked,true);
   const lockedPair=record((await call(viewer,paired,200)).data);
   assert.equal(record(lockedPair.balance).locked,true);
   assert.equal(record(lockedPair.profitLoss).locked,true);
   assert.equal(record(lockedPair.profitLoss).netIncomeMovement,'-31.02');
   await call(maker,'/preview',409,{...command,sourceEventKey:'SYNTHETIC:'+randomUUID()});
   const permission=await db.permission.findUniqueOrThrow({where:{permissionCode:'accounting.synthetic.view'}});
   await db.rolePermission.deleteMany({where:{roleId:viewer.role.id,permissionId:permission.id}});
   await call(viewer,'/accounts',403);
   await call(viewer,'/periods/'+p+'/trial-balance-export',403);
   await call(viewer,pnl,403);
   await call(viewer,paired,403);
   assert.deepEqual(await Promise.all([db.payment.count(),db.supplierInvoice.count(),db.clientInvoice.count(),db.directCostPosting.count(),db.stockTransaction.count()]),before);
  }finally{await app.close();}
 }finally{await db.$disconnect();}
});
