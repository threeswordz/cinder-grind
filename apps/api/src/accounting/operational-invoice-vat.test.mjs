import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const hook=registerHooks({resolve(specifier,context,next){if(context.parentURL?.includes('/accounting/operational-invoice-')&&['./operational-gl-policy','./operational-invoice-rule','./ledger-contract'].includes(specifier))return next(specifier+'.ts',context);return next(specifier,context);}});
const {pinInvoiceVatEvidence,pinInvoiceVatValidation,verifyVatAllocation,DECLARED_VAT_DISPOSITION}=await import('./operational-invoice-vat.ts');hook.deregister();
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const selection={companyId:id(1),projectId:id(2),invoiceId:id(3),kind:'AP',revisionId:id(4)},evidence={documentReference:'Exact declared source',documentDate:'2026-01-03',base:'90071992547409.91',tax:'0.02'};
const command={selection,evidence,expectedTaxReviewPin:'a'.repeat(64),accountingEvidenceReference:'Independent accounting evidence',taxDisposition:DECLARED_VAT_DISPOSITION};
const rule={treatment:'VAT_INPUT',accountId:id(7)},allocation={treatment:rule.treatment,taxAccountId:rule.accountId,debitAccountId:id(5),creditAccountId:id(6),documentReference:evidence.documentReference,documentDate:evidence.documentDate,baseSatang:'9007199254740991',taxSatang:'2'};
test('explicit VAT command retains exact source, document and positive satang; never caller rate or accounts',()=>{
 assert.deepEqual(pinInvoiceVatValidation(command),command);assert.ok(Object.isFrozen(pinInvoiceVatValidation(command).evidence));
 for(const raw of [{...command,evidence:{...evidence,tax:'0.00'}},{...command,evidence:{...evidence,tax:'0.001'}},{...command,evidence:{...evidence,documentDate:'2026-02-30'}},{...command,evidence:{...evidence,rate:7}},{...command,taxDisposition:'GROSS_ONLY_NO_SEPARATE_TAX_LINES'},{...command,expectedTaxReviewPin:'x'}])assert.throws(()=>pinInvoiceVatValidation(raw));
 assert.deepEqual(pinInvoiceVatEvidence(evidence),evidence);
});
test('exact source gross and approved mapping reconcile above JS safe integer; altered account or tax denied',()=>{
 assert.deepEqual(verifyVatAllocation(allocation,'AP',evidence,'90071992547409.93',rule,id(5),id(6)),allocation);
 for(const a of [{...allocation,taxSatang:'1'},{...allocation,taxAccountId:id(8)},{...allocation,documentReference:'Different'},{...allocation,treatment:'VAT_OUTPUT'}])assert.throws(()=>verifyVatAllocation(a,'AP',evidence,'90071992547409.93',rule,id(5),id(6)),/HOLD/);
 assert.throws(()=>verifyVatAllocation(allocation,'AP',evidence,'90071992547409.94',rule,id(5),id(6)),/HOLD/);
});
