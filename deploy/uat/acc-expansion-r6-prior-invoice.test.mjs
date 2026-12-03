import test from 'node:test';
import {priorInvoiceEvidence} from '../../apps/api/src/accounting/acc02-prior-invoice-evidence.mjs';
function fixture(){
 const sc={companyId:'c',projectId:'p',supplierId:'s',currencyCode:'THB'};
 return {...sc,snapshotId:'snap',currentInvoiceId:'new',poLineIds:['pl','other'],receiptPins:[{receiptItemId:'ri',poLineId:'pl',sourceVersion:'v'}],priorRows:[{...sc,id:'i1',invoiceId:'old1',invoiceVersion:'v1',state:'APPROVED',poLineId:'pl',receiptItemId:'ri',amount:'1.01'},{...sc,id:'i2',invoiceId:'old1',invoiceVersion:'v1',state:'APPROVED',poLineId:null,receiptItemId:'ri',amount:'2.02'},{...sc,id:'i3',invoiceId:'old2',invoiceVersion:'v2',state:'DRAFT',poLineId:'pl',receiptItemId:null,amount:'3.03'},{...sc,id:'i4',invoiceId:'old3',invoiceVersion:'v3',state:'REJECTED',poLineId:'pl',receiptItemId:null,amount:'4.04'}]};
}
function eq(a,b){if(JSON.stringify(a)!==JSON.stringify(b))throw Error('assertion: '+JSON.stringify(a)+' != '+JSON.stringify(b))}
function invalid(edit){const s=fixture();edit(s);let err;try{priorInvoiceEvidence(s)}catch(e){err=e}if(err?.message!=='ACC02_PRIOR_SOURCE_INVALID')throw Error('expected invalid source')}
function freeze(x){if(x&&typeof x==='object'){Object.values(x).forEach(freeze);Object.freeze(x)}return x}
test("state-separated observed amounts without consumption decision",()=>{const e=priorInvoiceEvidence(fixture()),p=e.poLines.find(x=>x.poLineId==='pl');eq(p.observedByState.map(x=>x.amount),['3.03','0.00','3.03','4.04']);eq(e.consumptionPolicyApplied,false);eq(e.duplicateLiabilityCleared,false)});
test("dual link is one line; GR-only resolves PO",()=>{const e=priorInvoiceEvidence(fixture());eq(e.rows.length,4);eq(e.rows[1].poLineId,'pl');eq(e.rows[1].directPoLineId,null)});
test("empty prior rows are not proof of completeness",()=>{const s=fixture();s.priorRows=[];const e=priorInvoiceEvidence(s);eq(e.rows,[]);eq(e.sourceCompletenessVerified,false)});
test("deterministic replay and frozen input",()=>{const s=fixture(),before=JSON.stringify(s),e=priorInvoiceEvidence(freeze(s));eq(JSON.stringify(s),before);const t=fixture();t.priorRows.reverse();t.poLineIds.reverse();eq(priorInvoiceEvidence(t),e)});
test("duplicate rows rejected instead of double-counted",()=>invalid(s=>s.priorRows.push(s.priorRows[0])));
test("current invoice rejected from prior population",()=>invalid(s=>s.priorRows[0].invoiceId='new'));
test("mixed version for same prior invoice rejected",()=>invalid(s=>s.priorRows[1].invoiceVersion='different'));
test("mixed state for same prior invoice rejected",()=>invalid(s=>s.priorRows[1].state='REJECTED'));
test("unknown invoice state rejected",()=>invalid(s=>s.priorRows[0].state='UNKNOWN'));
test("foreign company rejected",()=>invalid(s=>s.priorRows[0].companyId='foreign'));
test("foreign project rejected",()=>invalid(s=>s.priorRows[0].projectId='foreign'));
test("foreign supplier rejected",()=>invalid(s=>s.priorRows[0].supplierId='foreign'));
test("foreign currency rejected",()=>invalid(s=>s.priorRows[0].currencyCode='USD'));
test("conflicting direct PO/GR link rejected",()=>invalid(s=>s.priorRows[0].poLineId='other'));
test("unrelated PO link rejected",()=>invalid(s=>s.priorRows[2].poLineId='unrelated'));
test("unknown receipt rejected",()=>invalid(s=>s.priorRows[0].receiptItemId='missing'));
test("unlinked prior row rejected",()=>invalid(s=>s.priorRows[2].poLineId=null));
test("duplicate receipt source pins rejected",()=>invalid(s=>s.receiptPins.push(s.receiptPins[0])));
test("duplicate PO source pins rejected",()=>invalid(s=>s.poLineIds.push('pl')));
test("fractional satang rejected",()=>invalid(s=>s.priorRows[0].amount='1.001'));
test("negative credit not interpreted as invoice consumption",()=>invalid(s=>s.priorRows[0].amount='-1.00'));
test("large satang precision preserved above safe integer",()=>{const s=fixture();s.priorRows[0].amount='9999999999999999.99';const e=priorInvoiceEvidence(s);eq(e.poLines.find(x=>x.poLineId==='pl').observedByState[2].amount,'10000000000000002.01')});
test("source pin change detectable; earlier result remains immutable",()=>{const s=fixture(),e=freeze(priorInvoiceEvidence(s)),before=JSON.stringify(e);s.receiptPins[0].sourceVersion='v2';if(JSON.stringify(priorInvoiceEvidence(s))===before)throw Error('source drift hidden');eq(JSON.stringify(e),before)});
