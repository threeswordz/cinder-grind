import type {AuthenticatedRequest,AuthenticatedUserContext} from '../auth/auth.types';
import {readSessionCookie} from '../auth/cookie.util';
import {singleCredentialHeader} from '../auth/request-credentials';
import {pinGlWriterCredentials,pinGlRuleProposal,pinGlRuleListQuery,pinPaymentPostingSelection,pinPaymentPostingBatch,postingUuid,type GlRuleProposal,type GlRuleListQuery,type PaymentPostingSelection} from './operational-gl-policy';
import {pinInvoiceAccrualCommand,type InvoiceAccrualCommand} from './operational-invoice-accrual';

import {pinInvoiceRuleProposal,pinInvoiceRuleSelection,pinInvoiceValidationCommand,type InvoiceRuleProposal,type InvoiceRuleSelection,type InvoiceValidationCommand} from './operational-invoice-rule';

import {pinInvoiceVatEvidence,pinInvoiceVatValidation} from './operational-invoice-vat';
export type OperationalAccountingOperation='INVOICE_VAT_PREVIEW'|'INVOICE_VAT_POST'|'INVOICE_VALIDATION_PREVIEW'|'INVOICE_VALIDATE_AND_POST'|'INVOICE_RULE_PREPARE'|'INVOICE_RULE_REVIEW'|'INVOICE_RULE_APPROVE'|'INVOICE_MAPPED_PREVIEW'|'INVOICE_MAPPED_RECHECK'|'RULE_PREPARE'|'RULE_LIST'|'RULE_REVIEW'|'RULE_APPROVE'|'PAYMENT_PREVIEW'|'PAYMENT_POST'|'BATCH_PREVIEW'|'BATCH_POST'|'INVOICE_PREVIEW'|'INVOICE_RECHECK'|'HANDOFF_PREVIEW'|'HANDOFF_RECHECK';
const invalid=():never=>{throw Error('OPERATIONAL_ACCOUNTING_COMMAND_INVALID');};
const denied=():never=>{throw Error('OPERATIONAL_ACCOUNTING_AUTHORITY_DENIED');};
const fields=(value:unknown,keys:readonly string[]):Record<string,unknown>=>{
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==keys.length||
   !keys.every(k=>Object.hasOwn(value,k)&&Object.hasOwn(Object.getOwnPropertyDescriptor(value,k)!,'value')))return invalid();
 return value as Record<string,unknown>;
};
const id=(v:unknown)=>postingUuid(v)?v:invalid();
const pin=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)?v:invalid();
const reference=(v:unknown)=>typeof v==='string'&&v.length>0&&v.length<=200&&v.trim()===v?v:invalid();
const checked=<T>(fn:()=>T):T=>{try{return fn();}catch{return invalid();}};
/** Called only after AuthGuard and CsrfGuard. No body-supplied credentials or
 * auth snapshot-derived tokens; SQL writer independently checks raw credentials. */
export function operationalRequestAuthority(req:AuthenticatedRequest){
 if(!req.auth)return denied();
 const sessionToken=readSessionCookie(singleCredentialHeader(req,'cookie'));
 const csrfToken=singleCredentialHeader(req,'x-csrf-token');
 if(!sessionToken||!csrfToken)return denied();
 try{return {auth:req.auth,credentials:pinGlWriterCredentials({sessionToken,csrfToken})};}catch{return denied();}
}
function scope(auth:AuthenticatedUserContext,raw:unknown){
 const v=fields(raw,['companyId','projectId']);
 const companyId=id(v.companyId),projectId=id(v.projectId);
 if(companyId!==auth.companyId)return denied();
 return {companyId,projectId};
}
function company(auth:AuthenticatedUserContext,selection:{companyId:string}){
 if(selection.companyId!==auth.companyId)return denied();
}
export function operationalAccountingCommand(auth:AuthenticatedUserContext,operation:OperationalAccountingOperation,raw:unknown){
 switch(operation){
  case 'RULE_PREPARE':{
   const b=fields(raw,['scope','proposal']);
   return {operation,...scope(auth,b.scope),proposal:checked(()=>pinGlRuleProposal(b.proposal as GlRuleProposal))} as const;
  }
  case 'RULE_LIST':{
   const b=fields(raw,['scope','query']);
   return {operation,...scope(auth,b.scope),query:checked(()=>pinGlRuleListQuery(b.query as GlRuleListQuery))} as const;
  }
  case 'RULE_REVIEW':{
   const b=fields(raw,['scope','revisionId']);
   return {operation,...scope(auth,b.scope),revisionId:id(b.revisionId)} as const;
  }
  case 'RULE_APPROVE':{
   const b=fields(raw,['scope','revisionId','expectedProposalPin','reference']);
   return {operation,...scope(auth,b.scope),revisionId:id(b.revisionId),expectedProposalPin:pin(b.expectedProposalPin),reference:reference(b.reference)} as const;
  }
  case 'PAYMENT_PREVIEW':{
   const b=fields(raw,['selection']),selection=checked(()=>pinPaymentPostingSelection(b.selection as PaymentPostingSelection));
   company(auth,selection);return {operation,selection} as const;
  }
  case 'PAYMENT_POST':{
   const b=fields(raw,['selection','expectedReviewPin']),selection=checked(()=>pinPaymentPostingSelection(b.selection as PaymentPostingSelection));
   company(auth,selection);return {operation,selection,expectedReviewPin:pin(b.expectedReviewPin)} as const;
  }
  case 'BATCH_PREVIEW':{
   const b=fields(raw,['selections']),selections=checked(()=>pinPaymentPostingBatch(b.selections as PaymentPostingSelection[]));
   company(auth,selections[0]!);return {operation,selections} as const;
  }
  case 'BATCH_POST':{
   const b=fields(raw,['selections','expectedBatchReviewPin']),selections=checked(()=>pinPaymentPostingBatch(b.selections as PaymentPostingSelection[]));
   company(auth,selections[0]!);return {operation,selections,expectedBatchReviewPin:pin(b.expectedBatchReviewPin)} as const;
  }
  case 'INVOICE_RULE_PREPARE':{
   const b=fields(raw,['scope','proposal']);
   return {operation,...scope(auth,b.scope),proposal:checked(()=>pinInvoiceRuleProposal(b.proposal as InvoiceRuleProposal))} as const;
  }
  case 'INVOICE_RULE_REVIEW':{
   const b=fields(raw,['scope','revisionId']);
   return {operation,...scope(auth,b.scope),revisionId:id(b.revisionId)} as const;
  }
  case 'INVOICE_RULE_APPROVE':{
   const b=fields(raw,['scope','revisionId','expectedProposalPin','reference']);
   return {operation,...scope(auth,b.scope),revisionId:id(b.revisionId),expectedProposalPin:pin(b.expectedProposalPin),reference:reference(b.reference)} as const;
  }
  case 'INVOICE_VAT_PREVIEW':{
   const b=fields(raw,['selection','evidence']),selection=checked(()=>pinInvoiceRuleSelection(b.selection as InvoiceRuleSelection)),evidence=checked(()=>pinInvoiceVatEvidence(b.evidence));
   company(auth,selection);return {operation,selection,evidence} as const;
  }
  case 'INVOICE_VAT_POST':{
   const command=checked(()=>pinInvoiceVatValidation(raw));company(auth,command.selection);return {operation,command} as const;
  }
  case 'INVOICE_VALIDATION_PREVIEW':
  case 'INVOICE_MAPPED_PREVIEW':{
   const b=fields(raw,['selection']),selection=checked(()=>pinInvoiceRuleSelection(b.selection as InvoiceRuleSelection));
   company(auth,selection);return {operation,selection} as const;
  }
  case 'INVOICE_VALIDATE_AND_POST':{
   const command=checked(()=>pinInvoiceValidationCommand(raw as InvoiceValidationCommand));
   company(auth,command.selection);return {operation,command} as const;
  }
  case 'INVOICE_MAPPED_RECHECK':{
   const b=fields(raw,['selection','expectedReviewPin']),selection=checked(()=>pinInvoiceRuleSelection(b.selection as InvoiceRuleSelection));
   company(auth,selection);return {operation,selection,expectedReviewPin:pin(b.expectedReviewPin)} as const;
  }
  case 'INVOICE_PREVIEW':{
   const b=fields(raw,['selection']),selection=checked(()=>pinInvoiceAccrualCommand(b.selection as InvoiceAccrualCommand));
   company(auth,selection);return {operation,selection} as const;
  }
  case 'INVOICE_RECHECK':{
   const b=fields(raw,['selection','expectedReviewPin']),selection=checked(()=>pinInvoiceAccrualCommand(b.selection as InvoiceAccrualCommand));
   company(auth,selection);return {operation,selection,expectedReviewPin:pin(b.expectedReviewPin)} as const;
  }
  case 'HANDOFF_PREVIEW':{
   const b=fields(raw,['scope','periodId']);
   return {operation,...scope(auth,b.scope),periodId:id(b.periodId)} as const;
  }
  case 'HANDOFF_RECHECK':{
   const b=fields(raw,['scope','periodId','expectedSnapshotPin']);
   return {operation,...scope(auth,b.scope),periodId:id(b.periodId),expectedSnapshotPin:pin(b.expectedSnapshotPin)} as const;
  }
  default:return invalid();
 }
}
