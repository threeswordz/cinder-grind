// ACC04 bounded synthetic bank/Payment candidate reconciliation. No bank connector,
// payment mutation, journal, fuzzy matching, or accounting acceptance.
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const MAX_ROWS = 10000, MAX_BYTES = 16 * 1024 * 1024;
const hold = (code, side = 'input', row = 0) => ({status:'HOLD',issues:[{code,side,row}],writeCount:0,actualReconciliation:false,postingAuthorized:false,productionAuthorized:false});
const shape = (v, keys) => v !== null && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null) && Reflect.ownKeys(v).length === keys.length && keys.every(k => {const d=Object.getOwnPropertyDescriptor(v,k);return d?.enumerable && Object.hasOwn(d,'value');});
const synthetic = v => typeof v === 'string' && /^SYN_[A-Z0-9_]{1,46}$/u.test(v);
const id = v => typeof v === 'string' && /^[A-Z0-9][A-Z0-9._-]{0,79}$/u.test(v);
const reference = v => v === null || (typeof v === 'string' && v.length > 0 && v.length <= 200 && v.trim() === v && v.normalize('NFC') === v && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(v));
const day = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(v) && !v.startsWith('0000') && Number.isFinite(Date.parse(v+'T00:00:00Z')) && new Date(v+'T00:00:00Z').toISOString().slice(0,10) === v;
const amount = v => typeof v === 'string' && /^[1-9][0-9]{0,17}$/u.test(v);
const direction = v => v === 'INBOUND' || v === 'OUTBOUND';
const add = (totals, row) => { totals[row.direction] += BigInt(row.satang); };
const empty = () => ({INBOUND:0n,OUTBOUND:0n});
const serial = t => ({inflowSatang:t.INBOUND.toString(),outflowSatang:t.OUTBOUND.toString(),netSatang:(t.INBOUND-t.OUTBOUND).toString()});
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const key = row => row.reference === null ? null : JSON.stringify([row.date,row.direction,row.satang,row.reference]);
const paymentKeys = ['id','companyCode','accountCode','currency','date','direction','satang','reference','state','cancelled'];
const bankKeys = ['id','companyCode','accountCode','currency','date','direction','satang','reference'];
const allowedStates = new Set(['DRAFT','SUBMITTED','APPROVED','REJECTED','CANCELLED']);
function index(rows, side, envelope) {
  const seen = new Set(), groups = new Map(), included = [], excluded = [];
  const totals = empty();
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) return hold('ROW_LIMIT_OR_SHAPE',side);
  for (const [i,row] of rows.entries()) {
    if (!shape(row,side === 'payments' ? paymentKeys : bankKeys) || !id(row.id) || !day(row.date) || !direction(row.direction) || !amount(row.satang) || !reference(row.reference)) return hold('ROW_INVALID',side,i+1);
    if (row.companyCode !== envelope.companyCode || row.accountCode !== envelope.accountCode || row.currency !== 'THB') return hold('SCOPE_OR_CURRENCY_MISMATCH',side,i+1);
    if (seen.has(row.id)) return hold('DUPLICATE_ROW_ID',side,i+1);
    seen.add(row.id);
    if (side === 'payments') {
      if (!allowedStates.has(row.state) || typeof row.cancelled !== 'boolean' || (row.state === 'CANCELLED') !== row.cancelled) return hold('PAYMENT_STATE_INVALID',side,i+1);
      if (row.state !== 'APPROVED') { excluded.push(i+1); continue; }
    }
    if (row.date < envelope.fromDate || row.date > envelope.toDate) return hold('DATE_OUTSIDE_INTERVAL',side,i+1);
    const entry={row,index:i+1};included.push(entry);add(totals,row);
    const k=key(row);if(k!==null){const g=groups.get(k)??[];g.push(entry);groups.set(k,g);}
  }
  return {included,excluded,groups,totals};
}
export function reconcileSyntheticBankPayments(envelope) {
  if (!shape(envelope,['companyCode','accountCode','currency','fromDate','toDate','bank','payments']) || !synthetic(envelope.companyCode) || !synthetic(envelope.accountCode) || envelope.currency !== 'THB' || !day(envelope.fromDate) || !day(envelope.toDate) || envelope.fromDate > envelope.toDate) return hold('SYNTHETIC_SCOPE_REQUIRED');
  const bank=index(envelope.bank,'bank',envelope);if(bank.status==='HOLD')return bank;
  const payments=index(envelope.payments,'payments',envelope);if(payments.status==='HOLD')return payments;
  const bankUnresolved=[],paymentUnresolved=[],matches=[],matchedPayment=new Set(),matchedTotals=empty(),bankUnresolvedTotals=empty(),paymentUnresolvedTotals=empty();
  for(const entry of bank.included){
    const k=key(entry.row), left=k===null?[]:bank.groups.get(k),right=k===null?[]:(payments.groups.get(k)??[]);
    if(left.length===1&&right.length===1){matches.push({bankRow:entry.index,paymentRow:right[0].index});matchedPayment.add(right[0].index);add(matchedTotals,entry.row);}
    else {bankUnresolved.push({row:entry.index,reason:k===null?'MISSING_REFERENCE':left.length>1||right.length>1?'AMBIGUOUS':'NO_EXACT_CANDIDATE'});add(bankUnresolvedTotals,entry.row);}
  }
  for(const entry of payments.included){
    if(matchedPayment.has(entry.index))continue;
    const k=key(entry.row),left=k===null?[]:(bank.groups.get(k)??[]),right=k===null?[]:payments.groups.get(k);
    paymentUnresolved.push({row:entry.index,reason:k===null?'MISSING_REFERENCE':left.length>1||right.length>1?'AMBIGUOUS':'NO_EXACT_CANDIDATE'});add(paymentUnresolvedTotals,entry.row);
  }
  // Fingerprint is bound to ordered rows since the receipt uses input row numbers.
  const canonical=(rows,keys)=>rows.map(row=>keys.map(k=>row[k]));
  const sourceFingerprint=hash(['SYNTHETIC_BANK_CANDIDATE_V1',envelope.companyCode,envelope.accountCode,'THB',envelope.fromDate,envelope.toDate,canonical(envelope.bank,bankKeys),canonical(envelope.payments,paymentKeys)]);
  return {status:bankUnresolved.length||paymentUnresolved.length?'SYNTHETIC_CANDIDATE_EXCEPTIONS':'SYNTHETIC_EXACT_CANDIDATES_ONLY',sourceFingerprint,counts:{bank:bank.included.length,approvedPayments:payments.included.length,excludedPayments:payments.excluded.length,exactCandidates:matches.length,bankUnresolved:bankUnresolved.length,paymentUnresolved:paymentUnresolved.length},totals:{bank:serial(bank.totals),payments:serial(payments.totals),matched:serial(matchedTotals),unresolvedBank:serial(bankUnresolvedTotals),unresolvedPayments:serial(paymentUnresolvedTotals)},matches,bankUnresolved,paymentUnresolved,excludedPaymentRows:payments.excluded,writeCount:0,actualReconciliation:false,postingAuthorized:false,productionAuthorized:false};
}
export async function readSyntheticBankEnvelope(stream){
  let size=0;const chunks=[];for await(const chunk of stream){size+=chunk.length;if(size>MAX_BYTES)throw Error('INPUT_SIZE');chunks.push(chunk);}
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  let result=hold('INPUT_INVALID');try{if(process.argv.length===2)result=reconcileSyntheticBankPayments(await readSyntheticBankEnvelope(process.stdin));}catch{}
  console.log(JSON.stringify(result));if(result.status==='HOLD')process.exitCode=1;else if(result.status==='SYNTHETIC_CANDIDATE_EXCEPTIONS')process.exitCode=2;
}
