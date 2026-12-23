import {createHash} from 'node:crypto';
import {postingUuid,postingDate} from './operational-gl-policy';
import {thbSatang} from './ledger-contract';
import {parseNormalizedBankCsv} from './bank-normalized-csv';
import {exactBankCandidates,type BankTuple} from './bank-exact-candidate-core';
import type {buildOperationalPaymentHandoff} from './operational-payment-handoff';
export const bankHold=():never=>{throw Error('OPERATIONAL_BANK_REVIEW_HOLD');};
const invalid=():never=>{throw Error('OPERATIONAL_BANK_COMMAND_INVALID');};
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const pin=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const signed=(v:unknown):v is string=>typeof v==='string'&&/^(?:0|-?[1-9][0-9]{0,17})$/.test(v);
const reference=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=200&&v.trim()===v&&v.normalize('NFC')===v&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(v);
const keys=['companyId','projectId','periodId','expectedHandoffPin','statementReference','declaredAccountReference','openingSatang','closingSatang','bankCsv','paymentIds','expectedReviewPin'];
export function bankCommand(raw:unknown){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==keys.length||keys.some(k=>!Object.hasOwn(raw,k)))return invalid();
 const r=raw as Record<string,unknown>;
 if(!postingUuid(r.companyId)||!postingUuid(r.projectId)||!postingUuid(r.periodId)||!pin(r.expectedHandoffPin)||
 !reference(r.statementReference)||!reference(r.declaredAccountReference)||!signed(r.openingSatang)||!signed(r.closingSatang)||
 typeof r.bankCsv!=='string'||!Array.isArray(r.paymentIds)||r.paymentIds.length>1000||!r.paymentIds.every(postingUuid)||new Set(r.paymentIds).size!==r.paymentIds.length||
 (r.expectedReviewPin!==null&&!pin(r.expectedReviewPin)))return invalid();
 const parsed=parseNormalizedBankCsv(r.bankCsv,48*1024,1000);
 if(!('rows' in parsed))return invalid();
 const ids=new Set<string>();
 for(const row of parsed.rows){
  if(!/^[A-Z0-9][A-Z0-9._-]{0,79}$/.test(row.id)||ids.has(row.id)||!postingDate(row.date)||!['INBOUND','OUTBOUND'].includes(row.direction)||
   !/^[1-9][0-9]{0,17}$/.test(row.satang)||(row.reference!==null&&!reference(row.reference)))return invalid();
  ids.add(row.id);
 }
 const bankTotals=totals(parsed.rows);
 if(BigInt(r.openingSatang)+BigInt(bankTotals.netSatang)!==BigInt(r.closingSatang))return invalid();
 return {companyId:r.companyId,projectId:r.projectId,periodId:r.periodId,expectedHandoffPin:r.expectedHandoffPin,statementReference:r.statementReference,
  declaredAccountReference:r.declaredAccountReference,openingSatang:r.openingSatang,closingSatang:r.closingSatang,bankCsv:r.bankCsv,
  bankRows:parsed.rows,paymentIds:[...(r.paymentIds as string[])].sort(),expectedReviewPin:r.expectedReviewPin,bankTotals};
}
type Handoff=ReturnType<typeof buildOperationalPaymentHandoff>;
type Source=Readonly<{id:string;date:string;direction:string;amount:string;reference:string|null;method:string|null;updatedAt:string;approvedAt:string;approvedBy:string;createdBy:string}>;
type PaymentRow=BankTuple&Readonly<{paymentId:string;state:string;method:string|null;selected:boolean}>;
function totals(rows:readonly BankTuple[]){
 let inflow=0n,outflow=0n;
 for(const r of rows){if(r.direction==='INBOUND')inflow+=BigInt(r.satang);else if(r.direction==='OUTBOUND')outflow+=BigInt(r.satang);else return bankHold();}
 return {count:rows.length,inflowSatang:inflow.toString(),outflowSatang:outflow.toString(),netSatang:(inflow-outflow).toString()};
}
/** Read-only monthly evidence. Explicit selection is NOT bank assignment.
 * Compare against the full authorized Project census so an omitted duplicate
 * cannot turn an ambiguous tuple into an exact candidate. */
export function buildBankReview(cmd:ReturnType<typeof bankCommand>,handoff:Handoff,sources:readonly Source[]){
 const {scope}=handoff;
 if(scope.companyId!==cmd.companyId||scope.projectId!==cmd.projectId||scope.periodId!==cmd.periodId)return bankHold();
 if(handoff.snapshotPin!==cmd.expectedHandoffPin)throw Error('OPERATIONAL_BANK_REVIEW_CHANGED');
 if(cmd.bankRows.some(r=>r.date<scope.from||r.date>scope.through))return invalid();
 const sourceMap=new Map(sources.map(s=>[s.id,s]));
 if(sourceMap.size!==sources.length||sources.length!==handoff.rows.length)return bankHold();
 const selected=new Set(cmd.paymentIds);
 if(cmd.paymentIds.some(id=>!sourceMap.has(id)))return bankHold();
 const payments:PaymentRow[]=handoff.rows.map(p=>{
  const s=sourceMap.get(p.paymentId);
  if(!s||s.date!==p.postingDate||s.direction!==p.direction||s.amount!==p.amount||s.createdBy===s.approvedBy)return bankHold();
  return {paymentId:p.paymentId,date:p.postingDate,direction:p.direction,satang:thbSatang(p.amount).toString(),reference:reference(s.reference)?s.reference:null,
   method:reference(s.method)?s.method:null,state:p.state,selected:selected.has(p.paymentId)};
 });
 const bank=cmd.bankRows.map((row,index)=>({row,index:index+1})),pay=payments.map((row,index)=>({row,index:index+1}));
 const exact=exactBankCandidates(bank,pay),matches:{bankId:string;paymentId:string}[]=[],bankUnresolved:{bankId:string;reason:string}[]=[];
 const matchedIds=new Set<string>(),matchedBank=new Set<string>();
 for(const m of exact.matches){
  const p=payments[m.paymentRow-1]!,b=cmd.bankRows[m.bankRow-1]!;
  if(!p.selected){bankUnresolved.push({bankId:b.id,reason:'PAYMENT_NOT_SELECTED'});continue;}
  matches.push({bankId:b.id,paymentId:p.paymentId});matchedIds.add(p.paymentId);matchedBank.add(b.id);
 }
 for(const e of exact.bankUnresolved)bankUnresolved.push({bankId:cmd.bankRows[e.row-1]!.id,reason:e.reason});
 const paymentUnresolved=exact.paymentUnresolved.filter(e=>payments[e.row-1]!.selected).map(e=>({paymentId:payments[e.row-1]!.paymentId,reason:e.reason}));
 const selectedRows=payments.filter(p=>p.selected);
 if(matches.length+paymentUnresolved.length!==selectedRows.length||matches.length+bankUnresolved.length!==cmd.bankRows.length)return bankHold();
 const result={scope,statementReference:cmd.statementReference,declaredAccountReference:cmd.declaredAccountReference,openingSatang:cmd.openingSatang,closingSatang:cmd.closingSatang,
  handoffPin:handoff.snapshotPin,statementPin:hash(['NORMALIZED_STATEMENT_V1',scope,cmd.statementReference,cmd.declaredAccountReference,cmd.openingSatang,cmd.closingSatang,cmd.bankCsv]),
  basis:'PROJECT_APPROVED_PAYMENT_EXACT_CANDIDATES_ONLY' as const,currencyCode:'THB' as const,
  bankRows:cmd.bankRows,payments,matches,bankUnresolved,paymentUnresolved,totals:{statement:cmd.bankTotals,project:totals(payments),selected:totals(selectedRows),
   unselected:totals(payments.filter(p=>!p.selected)),matched:totals(selectedRows.filter(p=>matchedIds.has(p.paymentId))),
   unresolvedBank:totals(cmd.bankRows.filter(b=>!matchedBank.has(b.id))),unresolvedPayment:totals(selectedRows.filter(p=>!matchedIds.has(p.paymentId)))},
  bankAccountAssignmentVerified:false as const,bankSettlementVerified:false as const,actualReconciliation:false as const,periodCloseAuthorized:false as const,postingAuthorized:false as const};
 const reviewPin=hash(['OPERATIONAL_BANK_REVIEW_V1',result, payments.map(p=>sourceMap.get(p.paymentId))]);
 if(cmd.expectedReviewPin!==null&&cmd.expectedReviewPin!==reviewPin)throw Error('OPERATIONAL_BANK_REVIEW_CHANGED');
 return {...result,reviewPin};
}
