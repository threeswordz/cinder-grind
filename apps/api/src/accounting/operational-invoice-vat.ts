import {postingDate,postingUuid} from './operational-gl-policy';
import {thbSatang} from './ledger-contract';
import {pinInvoiceRuleSelection,type InvoiceRuleSelection,type VatAllocationRule} from './operational-invoice-rule';
const hold=():never=>{throw Error('OPERATIONAL_INVOICE_ACCRUAL_HOLD');};
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k)&&Object.hasOwn(Object.getOwnPropertyDescriptor(v,k)!,'value'));
const ref=(v:unknown):v is string=>typeof v==='string'&&v.length>=1&&v.length<=200&&v.trim()===v&&!/[\u0000-\u001f]/.test(v);
const pin=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const money=(v:unknown):v is string=>typeof v==='string'&&/^(0|[1-9][0-9]{0,15})\.[0-9]{2}$/.test(v)&&thbSatang(v)>0n;
export const DECLARED_VAT_DISPOSITION='DECLARED_VAT_SEPARATE_LINES' as const;
export type InvoiceVatEvidence=Readonly<{documentReference:string;documentDate:string;base:string;tax:string}>;
export type InvoiceVatValidation=Readonly<{selection:InvoiceRuleSelection;evidence:InvoiceVatEvidence;expectedTaxReviewPin:string;accountingEvidenceReference:string;taxDisposition:typeof DECLARED_VAT_DISPOSITION}>;
export function pinInvoiceVatEvidence(raw:unknown):InvoiceVatEvidence{
 if(!exact(raw,['documentReference','documentDate','base','tax'])||!ref(raw.documentReference)||!postingDate(raw.documentDate)||!money(raw.base)||!money(raw.tax))return hold();
 return Object.freeze({documentReference:raw.documentReference,documentDate:raw.documentDate,base:raw.base,tax:raw.tax});
}
export function pinInvoiceVatValidation(raw:unknown):InvoiceVatValidation{
 if(!exact(raw,['selection','evidence','expectedTaxReviewPin','accountingEvidenceReference','taxDisposition'])||!pin(raw.expectedTaxReviewPin)||!ref(raw.accountingEvidenceReference)||raw.taxDisposition!==DECLARED_VAT_DISPOSITION)return hold();
 return Object.freeze({selection:pinInvoiceRuleSelection(raw.selection as InvoiceRuleSelection),evidence:pinInvoiceVatEvidence(raw.evidence),expectedTaxReviewPin:raw.expectedTaxReviewPin,accountingEvidenceReference:raw.accountingEvidenceReference,taxDisposition:DECLARED_VAT_DISPOSITION});
}
export type VatAllocationReceipt=Readonly<{treatment:'VAT_INPUT'|'VAT_OUTPUT';taxAccountId:string;debitAccountId:string;creditAccountId:string;documentReference:string;documentDate:string;baseSatang:string;taxSatang:string}>;
export function verifyVatAllocation(raw:unknown,kind:'AP'|'AR',e:InvoiceVatEvidence,gross:string,rule:VatAllocationRule,debit:string,credit:string):VatAllocationReceipt{
 const base=thbSatang(e.base),tax=thbSatang(e.tax);
 if(base+tax!==thbSatang(gross)||!exact(raw,['treatment','taxAccountId','debitAccountId','creditAccountId','documentReference','documentDate','baseSatang','taxSatang'])||
 raw.treatment!==rule.treatment||raw.treatment!==(kind==='AP'?'VAT_INPUT':'VAT_OUTPUT')||raw.taxAccountId!==rule.accountId||raw.debitAccountId!==debit||raw.creditAccountId!==credit||
 ![debit,credit,rule.accountId].every(postingUuid)||new Set([debit,credit,rule.accountId]).size!==3||raw.documentReference!==e.documentReference||raw.documentDate!==e.documentDate||raw.baseSatang!==base.toString()||raw.taxSatang!==tax.toString())return hold();
 return Object.freeze({treatment:rule.treatment,taxAccountId:rule.accountId,debitAccountId:debit,creditAccountId:credit,documentReference:e.documentReference,documentDate:e.documentDate,baseSatang:base.toString(),taxSatang:tax.toString()});
}
