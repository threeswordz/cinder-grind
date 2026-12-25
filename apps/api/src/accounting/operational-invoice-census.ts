import {createHash} from 'node:crypto';
import {postingDate,postingUuid} from './operational-gl-policy';
import {satangText,thbSatang} from './ledger-contract';
import type {InvoiceCloseMember} from './operational-invoice-close';
const hold=():never=>{throw Error('OPERATIONAL_CLOSE_REVIEW_HOLD');};
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const key=(kind:string,id:string)=>kind+':'+id;
type Candidate=Readonly<{companyId:string;projectId:string;invoiceId:string;kind:'AP'|'AR';state:string;currencyCode:string;invoiceDate:string;updatedAt:string;amount:string}>;
export type InvoiceCensusStatus='POSTED_SELECTED_PERIOD'|'POSTED_OTHER_PERIOD'|'UNPOSTED_CANDIDATE'|'LEGACY_AR_HELD';
/** Independently enumerate recorded approved AP and issued/legacy-approved AR
 * headers, not journals or rule-selected invoices. All dates are retained:
 * absent approved recognition evidence, an unposted candidate cannot be
 * assigned to a period. A status-only source is not accounting validation. */
export function buildInvoiceCensus(companyId:string,periodId:string,candidates:readonly Candidate[],members:readonly InvoiceCloseMember[]){
 if(!postingUuid(companyId)||!postingUuid(periodId)||candidates.length>1000||members.length>1000||
 new Set(candidates.map(c=>key(c.kind,c.invoiceId))).size!==candidates.length||new Set(members.map(m=>key(m.kind,m.invoiceId))).size!==members.length||
 new Set(members.map(m=>m.journalId)).size!==members.length)return hold();
 const bySource=new Map(members.map(m=>[key(m.kind,m.invoiceId),m]));
 const counts={approvedAP:0,issuedAR:0,legacyAR:0,postedSelected:0,postedOther:0,unpostedAP:0,unpostedIssuedAR:0};
 const rows=[...candidates].sort((a,b)=>key(a.kind,a.invoiceId).localeCompare(key(b.kind,b.invoiceId))).map(c=>{
  if(c.companyId!==companyId||!postingUuid(c.invoiceId)||!postingUuid(c.projectId)||c.currencyCode!=='THB'||!postingDate(c.invoiceDate)||
   !Number.isFinite(Date.parse(c.updatedAt))||new Date(c.updatedAt).toISOString()!==c.updatedAt||
   !(c.kind==='AP'&&c.state==='APPROVED'||c.kind==='AR'&&['ISSUED','APPROVED'].includes(c.state)))return hold();
  const gross=satangText(thbSatang(c.amount)),m=bySource.get(key(c.kind,c.invoiceId));
  const legacy=c.kind==='AR'&&c.state==='APPROVED';
  if(c.kind==='AP')counts.approvedAP++;else if(legacy)counts.legacyAR++;else counts.issuedAR++;
  let status:InvoiceCensusStatus=legacy?'LEGACY_AR_HELD':'UNPOSTED_CANDIDATE';
  if(m){
   if(legacy||m.projectId!==c.projectId||m.amount!==gross||!postingUuid(m.journalId)||!postingUuid(m.periodId)||!hash(m.evidencePin))return hold();
   bySource.delete(key(c.kind,c.invoiceId));
   if(m.periodId===periodId){status='POSTED_SELECTED_PERIOD';counts.postedSelected++;}else{status='POSTED_OTHER_PERIOD';counts.postedOther++;}
  }else if(!legacy){if(c.kind==='AP')counts.unpostedAP++;else counts.unpostedIssuedAR++;}
  return {invoiceId:c.invoiceId,projectId:c.projectId,kind:c.kind,invoiceDate:c.invoiceDate,gross,status,journalId:m?.journalId??null,journalPeriodId:m?.periodId??null};
 });
 if(bySource.size!==0)return hold();
 const censusPin=createHash('sha256').update(JSON.stringify(['ACC08_CURRENT_INVOICE_CANDIDATE_CENSUS_V1',companyId,periodId,counts,rows,
  [...candidates].sort((a,b)=>key(a.kind,a.invoiceId).localeCompare(key(b.kind,b.invoiceId))).map(c=>[c.kind,c.invoiceId,c.state,c.updatedAt]),
  [...members].sort((a,b)=>a.journalId.localeCompare(b.journalId)).map(m=>[m.journalId,m.periodId,m.evidencePin])])).digest('hex');
 return {basis:'COMPANY_CURRENT_APPROVED_AP_ISSUED_AND_LEGACY_AR' as const,counts,rows,censusPin,candidateCensusComplete:true as const,unpostedRecognitionPeriodVerified:false as const};
}
export type InvoiceCensus=ReturnType<typeof buildInvoiceCensus>;
