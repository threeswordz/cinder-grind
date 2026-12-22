import type {Prisma} from '@prisma/client';
import type {AuthenticatedUserContext} from '../auth/auth.types';
import type {ProjectAccessService} from '../projects/project-access.service';
import {buildInvoiceCensus} from './operational-invoice-census';
import {INVOICE_POSTING_SOURCE,reconcileInvoiceClose,type InvoiceCloseMember} from './operational-invoice-close';
const hold=():never=>{throw Error('OPERATIONAL_CLOSE_REVIEW_HOLD');};
const day=(d:Date)=>d.toISOString().slice(0,10);
const select={id:true,companyId:true,projectId:true,state:true,currencyCode:true,invoiceDate:true,updatedAt:true,totalAmount:true} as const;
/** Same authority transaction as close review; independent Company source
 * enumeration and all-period journal census. Never omit an overflow, missing
 * receipt, cross-period orphan or inaccessible project. */
export async function readInvoiceCensus(tx:Prisma.TransactionClient,a:AuthenticatedUserContext,access:ProjectAccessService,periodId:string,accountIds:ReadonlySet<string>){
 const companyId=a.companyId;
 const [ap,ar,journals]=await Promise.all([
  tx.supplierInvoice.findMany({where:{companyId,state:'APPROVED'},select,orderBy:{id:'asc'},take:1001}),
  tx.clientInvoice.findMany({where:{companyId,state:{in:['APPROVED','ISSUED']}},select,orderBy:{id:'asc'},take:1001}),
  tx.glJournal.findMany({where:{companyId,OR:[{sourceType:INVOICE_POSTING_SOURCE},{sourceEventKey:{startsWith:'OPERATIONAL_INVOICE:'}}]},orderBy:{id:'asc'},take:1001,include:{lines:{orderBy:{lineNo:'asc'},take:3}}}),
 ]);
 if(ap.length+ar.length>1000||journals.length>1000||journals.some(j=>j.sourceType!==INVOICE_POSTING_SOURCE||j.lines.some(l=>!accountIds.has(l.accountId))))return hold();
 const [audits,rules,periods]=await Promise.all([
  tx.auditLog.findMany({where:{companyId,entityType:'GL_OPERATIONAL_INVOICE',entityId:{in:journals.map(j=>j.id)}},take:1001,orderBy:{id:'asc'},select:{id:true,companyId:true,entityType:true,entityId:true,action:true,actorUserId:true,newValues:true,occurredAt:true}}),
  tx.glRuleRevision.findMany({where:{companyId,id:{in:[...new Set(journals.map(j=>j.ruleRevisionId))]}},take:1001,select:{id:true,companyId:true,sourceType:true,evidenceReference:true,syntheticMapping:true}}),
  tx.glPeriod.findMany({where:{companyId},take:1001,select:{id:true,startDate:true,endDate:true}}),
 ]);
 if(audits.length!==journals.length||rules.length>1000||periods.length>1000)return hold();
 const members:InvoiceCloseMember[]=[];
 for(const id of new Set(journals.map(j=>j.periodId))){
  const p=periods.find(p=>p.id===id),group=journals.filter(j=>j.periodId===id);
  if(!p||group.some(j=>periods.filter(p=>p.startDate<=j.postingDate&&p.endDate>=j.postingDate).length!==1))return hold();
  members.push(...reconcileInvoiceClose({companyId,periodId:id,from:day(p.startDate),through:day(p.endDate)},group,audits.filter(a=>group.some(j=>j.id===a.entityId)),rules.filter(r=>group.some(j=>j.ruleRevisionId===r.id))));
 }
 const candidates=[...ap.map(x=>({...x,kind:'AP' as const})),...ar.map(x=>({...x,kind:'AR' as const}))].map(x=>({companyId:x.companyId,projectId:x.projectId,invoiceId:x.id,kind:x.kind,state:x.state,currencyCode:x.currencyCode,invoiceDate:day(x.invoiceDate),updatedAt:x.updatedAt.toISOString(),amount:x.totalAmount.toFixed()}));
 for(const id of new Set([...candidates.map(c=>c.projectId),...members.map(m=>m.projectId)]))await access.assertAccess(a,id,tx);
 return {census:buildInvoiceCensus(companyId,periodId,candidates,members),members:members.filter(m=>m.periodId===periodId)};
}
