import {z} from 'zod';
import {apiRequest,ApiError} from '../api/client';
import {movementCsv} from './acc08-movement-csv.mjs';
import {profitLossCsv} from './acc08-profit-loss-csv.mjs';

const id=z.string().uuid();
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}(?:T.*)?$/);
const money=z.string().regex(/^-?\d+\.\d{2}$/);
const type=z.enum(['ASSET','LIABILITY','EQUITY','REVENUE','EXPENSE']);
const side=z.enum(['DEBIT','CREDIT']);
const key=z.string().regex(/^SYNTHETIC:[0-9a-f-]{36}$/);
const account=z.object({id,companyId:id,code:z.string(),name:z.string(),accountType:type,isActive:z.boolean()});
const project=z.object({id,projectCode:z.string(),projectName:z.string()});
const period=z.object({id,companyId:id,startDate:date,endDate:date,closedAt:date.nullable()});
const mapping=z.object({id,ruleCode:z.string(),version:z.number().int().positive(),sourceType:z.literal('SYNTHETIC_GENERAL'),evidenceReference:z.literal('DISPOSABLE_NATIVE_TEST_ONLY'),
 mapping:z.object({debitAccountIds:z.array(id).min(1).max(1000),creditAccountIds:z.array(id).min(1).max(1000)})});
const line=z.object({accountId:id,projectId:id.nullable(),side,amount:money});
const draftReceipt=z.object({id,version:z.number().int().positive(),sourceEventKey:key});
const receipt=z.object({id,sourceEventKey:key});
const draftRow=draftReceipt.extend({postingDate:date,journal:z.object({id}).nullable()});
const draft=draftRow.extend({periodId:id,ruleRevisionId:id,lines:z.array(line).min(2).max(1000)});
const journalRow=receipt.extend({postingDate:date,reversesJournalId:id.nullable(),draftRevisionId:id.nullable()});
const journal=journalRow.extend({sourceType:z.literal('SYNTHETIC_GENERAL'),periodId:id,currencyCode:z.literal('THB'),ruleRevisionId:id,
 rule:z.object({ruleCode:z.string(),version:z.number().int().positive(),evidenceReference:z.literal('DISPOSABLE_NATIVE_TEST_ONLY')}),
 reversal:receipt.nullable(),lines:z.array(line.extend({lineNo:z.number().int().positive(),account:z.object({code:z.string(),name:z.string()})})).min(2).max(1000)});
const balance=z.object({accountId:id,debit:money,credit:money,net:money});
const movementRow=balance.extend({accountCode:z.string(),accountName:z.string(),accountType:type}).strict();
const movementReport=z.object({periodId:id,startDate:date,endDate:date,locked:z.boolean(),syntheticOnly:z.literal(true),basis:z.literal('PERIOD_MOVEMENTS_ONLY'),currencyCode:z.literal('THB'),journalCount:z.number().int().nonnegative().max(1000),rows:z.array(movementRow).max(1000),totalDebit:money,totalCredit:money,balanced:z.literal(true)}).strict();
export type AccMovementReport=z.infer<typeof movementReport>;
const profitLossRow=movementRow.omit({net:true,accountType:true}).extend({accountType:z.enum(['REVENUE','EXPENSE']),movement:money}).strict();
const profitLossReport=movementReport.omit({rows:true,totalDebit:true,totalCredit:true,balanced:true}).extend({
 reportType:z.literal('PROFIT_LOSS_MOVEMENTS_ONLY'),rows:z.array(profitLossRow).max(1000),
 sourceTotalDebit:money,sourceTotalCredit:money,classifiedDebit:money,classifiedCredit:money,otherDebit:money,otherCredit:money,
 revenueMovement:money,expenseMovement:money,netIncomeMovement:money
}).strict();
const financialMovements=z.object({balance:movementReport,profitLoss:profitLossReport}).strict();
export type AccProfitLossReport=z.infer<typeof profitLossReport>;
const closeObservation=z.object({periodId:id,evidenceFingerprint:z.string().regex(/^[a-f0-9]{64}$/),syntheticOnly:z.literal(true),locked:z.boolean(),latestDraftCount:z.number().int().min(0).max(1000),latestUnpostedDraftCount:z.number().int().min(0).max(1000),sealedJournalCount:z.number().int().min(0).max(1000),unsealedJournalCount:z.number().int().min(0).max(1000),closeAuthorized:z.literal(false),actualFinancialClose:z.literal(false),writeCount:z.literal(0),basis:z.literal('PERIOD_MOVEMENTS_ONLY'),currencyCode:z.literal('THB'),totalDebit:money,totalCredit:money,balanced:z.literal(true)}).strict().refine(v=>v.latestUnpostedDraftCount<=v.latestDraftCount&&v.sealedJournalCount+v.unsealedJournalCount<=1000&&v.totalDebit===v.totalCredit&&!v.totalDebit.startsWith('-'));

const preview=z.object({sourceEventKey:key,postingDate:date,debit:money,credit:money,lines:z.array(line.extend({companyId:id})).min(2).max(1000)});
export type AccAccount=z.infer<typeof account>;
export type AccPeriod=z.infer<typeof period>;
export type AccMapping=z.infer<typeof mapping>;
export type AccLine=z.infer<typeof line>;
export type AccDraft=z.infer<typeof draft>;
export type AccJournal=z.infer<typeof journal>;
export type AccCommand={sourceEventKey:string;periodId:string;ruleRevisionId:string;postingDate:string;lines:AccLine[]};
const segment=(v:string)=>encodeURIComponent(v);
const route=(scopeId:string)=>'/accounting/synthetic-scopes/'+segment(scopeId);
/** Validate the envelope separately from its generic payload. Missing data
 * is not a successful response, even for a schema accepting undefined. */
function parseResponse<S extends z.ZodTypeAny>(raw:unknown,schema:S):z.infer<S>{
 const envelope=z.record(z.string(),z.unknown()).parse(raw);
 if(!Object.prototype.hasOwnProperty.call(envelope,'data'))throw new Error('ACC01_RESPONSE_DATA_REQUIRED');
 return schema.parse(envelope['data']);
}
async function read<S extends z.ZodTypeAny>(scopeId:string,path:string,schema:S):Promise<z.infer<S>>{
 return parseResponse(await apiRequest<unknown>(route(scopeId)+path,{cache:'no-store'}),schema);
}
async function write<S extends z.ZodTypeAny>(scopeId:string,path:string,body:unknown,schema:S):Promise<z.infer<S>>{
 return parseResponse(await apiRequest<unknown>(route(scopeId)+path,{method:'POST',body:JSON.stringify(body),cache:'no-store'}),schema);
}
export const accApi={
 projects:(s:string)=>read(s,'/projects',z.array(project).max(1000)),
 accounts:(s:string)=>read(s,'/accounts',z.array(account).max(1000)),
 periods:(s:string)=>read(s,'/periods',z.array(period).max(1000)),
 mapping:async(s:string)=>{try{return await read(s,'/mapping',mapping);}catch(e){if(e instanceof ApiError&&e.status===404)return null;throw e;}},
 createAccount:(s:string,b:{code:string;name:string;accountType:AccAccount['accountType']})=>write(s,'/accounts',b,account),
 createPeriod:(s:string,b:{startDate:string;endDate:string})=>write(s,'/periods',b,period),
 lock:(s:string,p:string,expectedEvidenceFingerprint?:string)=>write(s,'/periods/'+segment(p)+'/lock',expectedEvidenceFingerprint===undefined?{}:{expectedEvidenceFingerprint},period),
 register:(s:string,b:{ruleCode:string;version:number;mapping:AccMapping['mapping']})=>write(s,'/mapping',b,mapping),
 preview:(s:string,b:AccCommand)=>write(s,'/preview',b,preview),
 save:(s:string,b:{draftId:string;expectedVersion:number;command:AccCommand})=>write(s,'/drafts',b,draftReceipt),
 draft:(s:string,d:string)=>read(s,'/drafts/'+segment(d),draft),
 post:(s:string,d:string,expectedVersion:number)=>write(s,'/drafts/'+segment(d)+'/post',{expectedVersion},receipt),
 drafts:(s:string,p:string)=>read(s,'/periods/'+segment(p)+'/drafts',z.array(draftRow).max(1000)),
 journals:(s:string,p:string)=>read(s,'/periods/'+segment(p)+'/journals',z.array(journalRow).max(1000)),
 journal:(s:string,k:string)=>read(s,'/journals/'+segment(k),journal),
 reverse:(s:string,j:string,b:{sourceEventKey:string;periodId:string;postingDate:string})=>write(s,'/journals/'+segment(j)+'/reverse',b,receipt),
 closePreflight:async(s:string,p:string)=>{const result=await read(s,'/periods/'+segment(p)+'/close-preflight',closeObservation);if(result.periodId!==p)throw Error('ACC08_CLOSE_SCOPE_MISMATCH');return result;},
 balance:(s:string,p:string)=>read(s,'/periods/'+segment(p)+'/trial-balance',z.array(balance).max(1000)),
 financialMovements:async(s:string,p:string)=>{const result=await read(s,'/periods/'+segment(p)+'/financial-movements',financialMovements);profitLossCsv(result,p);return result;},
 balanceExport:async(s:string,p:string)=>{const result=await read(s,'/periods/'+segment(p)+'/trial-balance-export',movementReport);movementCsv(result,p);return result;},
};
