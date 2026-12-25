import type {CloseScope,CloseReview} from './operational-close-workbench';
export type BankCommand=Readonly<{companyId:string;projectId:string;periodId:string;expectedHandoffPin:string;statementReference:string;declaredAccountReference:string;
 openingSatang:string;closingSatang:string;bankCsv:string;paymentIds:readonly string[];expectedReviewPin:string|null}>;
type Row={date:string;direction:string;satang:string;reference:string|null};
type BankRow=Row&{id:string};
type Payment=Row&{paymentId:string;state:string;method:string|null;selected:boolean};
type Totals={count:number;inflowSatang:string;outflowSatang:string;netSatang:string};
type Summary={statement:Totals;project:Totals;selected:Totals;unselected:Totals;matched:Totals;unresolvedBank:Totals;unresolvedPayment:Totals};
const hold=():never=>{throw Error('OPERATIONAL_BANK_REVIEW_INVALID');};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
const pin=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const signed=(v:unknown):v is string=>typeof v==='string'&&/^(?:0|-?[1-9][0-9]{0,17})$/.test(v);
const ref=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=200&&v===v.trim()&&v===v.normalize('NFC')&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(v);
const shape=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const tuple=(r:Row)=>JSON.stringify([r.date,r.direction,r.satang,r.reference]);
const row=(r:Record<string,unknown>,from:string,through:string):r is Record<string,unknown>&Row=>typeof r.date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(r.date)&&Number.isFinite(Date.parse(r.date))&&new Date(r.date).toISOString().slice(0,10)===r.date&&r.date>=from&&r.date<=through&&
 (r.direction==='INBOUND'||r.direction==='OUTBOUND')&&typeof r.satang==='string'&&/^[1-9][0-9]{0,17}$/.test(r.satang)&&(r.reference===null||ref(r.reference));
function sum(rows:readonly Row[]):Totals{
 let i=0n,o=0n;for(const r of rows){if(r.direction==='INBOUND')i+=BigInt(r.satang);else o+=BigInt(r.satang);}
 return {count:rows.length,inflowSatang:i.toString(),outflowSatang:o.toString(),netSatang:(i-o).toString()};
}
export function pinBankCommand(scope:CloseScope,close:CloseReview,input:Omit<BankCommand,'companyId'|'periodId'|'expectedHandoffPin'>):BankCommand{
 const p=close.projectReviews.find(p=>p.projectId===input.projectId);
 if(!p||close.scope.companyId!==scope.companyId||!uuid(scope.companyId)||!uuid(close.scope.periodId)||!pin(p.snapshotPin)||!ref(input.statementReference)||!ref(input.declaredAccountReference)||
 !signed(input.openingSatang)||!signed(input.closingSatang)||typeof input.bankCsv!=='string'||new TextEncoder().encode(input.bankCsv).length>48*1024||input.paymentIds.length>1000||
 !input.paymentIds.every(uuid)||new Set(input.paymentIds).size!==input.paymentIds.length||(input.expectedReviewPin!==null&&!pin(input.expectedReviewPin)))return hold();
 return {...input,companyId:scope.companyId,periodId:close.scope.periodId,expectedHandoffPin:p.snapshotPin,paymentIds:[...input.paymentIds].sort()};
}
export function validateBankReview(cmd:BankCommand,close:CloseReview,raw:unknown){
 if(!shape(raw,['scope','statementReference','declaredAccountReference','openingSatang','closingSatang','handoffPin','statementPin','basis','currencyCode','bankRows','payments','matches','bankUnresolved','paymentUnresolved','totals','bankAccountAssignmentVerified','bankSettlementVerified','actualReconciliation','periodCloseAuthorized','postingAuthorized','reviewPin'])||
 raw.basis!=='PROJECT_APPROVED_PAYMENT_EXACT_CANDIDATES_ONLY'||raw.currencyCode!=='THB'||raw.bankAccountAssignmentVerified!==false||raw.bankSettlementVerified!==false||raw.actualReconciliation!==false||raw.periodCloseAuthorized!==false||raw.postingAuthorized!==false||
 raw.statementReference!==cmd.statementReference||raw.declaredAccountReference!==cmd.declaredAccountReference||raw.openingSatang!==cmd.openingSatang||raw.closingSatang!==cmd.closingSatang||raw.handoffPin!==cmd.expectedHandoffPin||!pin(raw.statementPin)||!pin(raw.reviewPin)||(cmd.expectedReviewPin!==null&&raw.reviewPin!==cmd.expectedReviewPin))return hold();
 const s=raw.scope,p=close.projectReviews.find(p=>p.projectId===cmd.projectId);
 if(!p||!shape(s,['companyId','projectId','periodId','from','through','locked'])||s.companyId!==cmd.companyId||s.projectId!==cmd.projectId||s.periodId!==cmd.periodId||s.from!==close.scope.from||s.through!==close.scope.through||s.locked!==!!close.scope.closedAt||
 !Array.isArray(raw.bankRows)||raw.bankRows.length>1000||!Array.isArray(raw.payments)||raw.payments.length!==p.approvedPayments||!Array.isArray(raw.matches)||!Array.isArray(raw.bankUnresolved)||!Array.isArray(raw.paymentUnresolved))return hold();
 const bank=new Map<string,BankRow>(),payments=new Map<string,Payment>();
 for(const b of raw.bankRows){if(!shape(b,['id','date','direction','satang','reference'])||!row(b,s.from as string,s.through as string)||typeof b.id!=='string'||!/^[A-Z0-9][A-Z0-9._-]{0,79}$/.test(b.id)||bank.has(b.id))return hold();bank.set(b.id,{id:b.id,date:b.date,direction:b.direction,satang:b.satang,reference:b.reference});}
 for(const r of raw.payments){if(!shape(r,['paymentId','date','direction','satang','reference','method','state','selected'])||!row(r,s.from as string,s.through as string)||!uuid(r.paymentId)||payments.has(r.paymentId)||
 typeof r.state!=='string'||!['POSTED','NOT_POSTED','UNSUPPORTED_SOURCE'].includes(r.state)||(r.method!==null&&!ref(r.method))||r.selected!==cmd.paymentIds.includes(r.paymentId))return hold();
 payments.set(r.paymentId,{paymentId:r.paymentId,date:r.date,direction:r.direction,satang:r.satang,reference:r.reference,method:r.method as string|null,state:r.state,selected:r.selected as boolean});}
 const all=[...payments.values()],banks=[...bank.values()],selected=all.filter(x=>x.selected);
 if(selected.length!==cmd.paymentIds.length||all.filter(x=>x.state==='POSTED').length!==p.postedPayments)return hold();
 const matchedBank=new Set<string>(),matchedPayments=new Set<string>(),matches:{bankId:string;paymentId:string}[]=[];
 const multiplicity=(rows:readonly Row[],r:Row)=>r.reference===null?0:rows.filter(x=>tuple(x)===tuple(r)).length;
 for(const m of raw.matches){
  if(!shape(m,['bankId','paymentId'])||typeof m.bankId!=='string'||typeof m.paymentId!=='string'||matchedBank.has(m.bankId)||matchedPayments.has(m.paymentId))return hold();
  const b=bank.get(m.bankId),r=payments.get(m.paymentId);
  if(!b||!r?.selected||b.reference===null||tuple(b)!==tuple(r)||multiplicity(banks,b)!==1||multiplicity(all,r)!==1)return hold();
  matchedBank.add(m.bankId);matchedPayments.add(m.paymentId);matches.push({bankId:m.bankId,paymentId:m.paymentId});
 }
 const exceptionReason=(r:Row,bankSide:boolean)=>{
  if(r.reference===null)return 'MISSING_REFERENCE';
  const l=multiplicity(banks,r),right=multiplicity(all,r);
  if(l>1||right>1)return 'AMBIGUOUS';
  if(l===1&&right===1){return bankSide&&!all.find(x=>tuple(x)===tuple(r))?.selected?'PAYMENT_NOT_SELECTED':null;}
  return 'NO_EXACT_CANDIDATE';
 };
 const bankUnresolved:{bankId:string;reason:string}[]=[],paymentUnresolved:{paymentId:string;reason:string}[]=[];
 const seenBank=new Set(matchedBank),seenPayment=new Set(matchedPayments);
 for(const e of raw.bankUnresolved){if(!shape(e,['bankId','reason'])||typeof e.bankId!=='string'||seenBank.has(e.bankId)||typeof e.reason!=='string')return hold();const b=bank.get(e.bankId);if(!b||exceptionReason(b,true)!==e.reason)return hold();seenBank.add(e.bankId);bankUnresolved.push({bankId:e.bankId,reason:e.reason});}
 for(const e of raw.paymentUnresolved){if(!shape(e,['paymentId','reason'])||typeof e.paymentId!=='string'||seenPayment.has(e.paymentId)||typeof e.reason!=='string')return hold();const r=payments.get(e.paymentId);if(!r?.selected||exceptionReason(r,false)!==e.reason)return hold();seenPayment.add(e.paymentId);paymentUnresolved.push({paymentId:e.paymentId,reason:e.reason});}
 if(seenBank.size!==banks.length||seenPayment.size!==selected.length)return hold();
 const totals:Summary={statement:sum(banks),project:sum(all),selected:sum(selected),unselected:sum(all.filter(x=>!x.selected)),matched:sum(selected.filter(x=>matchedPayments.has(x.paymentId))),unresolvedBank:sum(banks.filter(x=>!matchedBank.has(x.id))),unresolvedPayment:sum(selected.filter(x=>!matchedPayments.has(x.paymentId)))};
 if(BigInt(cmd.openingSatang)+BigInt(totals.statement.netSatang)!==BigInt(cmd.closingSatang)||!shape(raw.totals,Object.keys(totals)))return hold();
 for(const [k,v] of Object.entries(totals)){const t=raw.totals[k];if(!shape(t,Object.keys(v))||Object.entries(v).some(([key,value])=>t[key]!==value))return hold();}
 return {bankRows:banks,payments:all,matches,bankUnresolved,paymentUnresolved,totals,reviewPin:raw.reviewPin,statementPin:raw.statementPin};
}
export type BankReview=ReturnType<typeof validateBankReview>;
export type BankPort=(scope:CloseScope,close:CloseReview,cmd:BankCommand)=>Promise<BankReview>;
export function createOperationalBankPort(request:(path:string,init:RequestInit)=>Promise<unknown>,scope:CloseScope):BankPort{
 const identity=Object.freeze({...scope});
 return async(s,close,cmd)=>{
  if(s.companyId!==identity.companyId||s.userId!==identity.userId||cmd.companyId!==identity.companyId||cmd.periodId!==close.scope.periodId)return hold();
  const body=pinBankCommand(identity,close,cmd);
  if(body.expectedHandoffPin!==cmd.expectedHandoffPin)return hold();
  const r=await request('/accounting/operational/close/bank/review',{method:'POST',cache:'no-store',body:JSON.stringify(body)});
  if(!shape(r,['data']))return hold();return validateBankReview(body,close,r.data);
 };
}
