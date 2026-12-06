// Synthetic ACC04/ACC08 exception referral. Never settles payments or closes a period.
import { reconcileSyntheticBankPayments, readSyntheticBankEnvelope } from './bank-reconciliation.mjs';
import { pathToFileURL } from 'node:url';
const flags = { writeCount: 0, actualReconciliation: false, postingAuthorized: false, closeAuthorized: false, productionAuthorized: false };
const hold = code => ({ status: 'HOLD', issues: [{ code }], ...flags });
const shape = (v, keys) => v !== null && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null) && Reflect.ownKeys(v).length === keys.length && keys.every(k => { const d = Object.getOwnPropertyDescriptor(v, k); return d?.enumerable && Object.hasOwn(d, 'value'); });

// Fresh reconciliation is mandatory: a caller cannot supply a forged candidate receipt.
// Referral is an explicit acknowledgement of an unresolved row, not a resolution.
export function prepareSyntheticBankExceptionHandoff(envelope, review) {
  const receipt = reconcileSyntheticBankPayments(envelope);
  if (receipt.status === 'HOLD') return hold('SOURCE_INVALID');
  if (!shape(review, ['sourceFingerprint', 'referrals']) || !Array.isArray(review.referrals) || review.referrals.length > 20000) return hold('REVIEW_INVALID');
  if (review.sourceFingerprint !== receipt.sourceFingerprint) return hold('STALE_SOURCE');
  const exceptions = [
    ...receipt.bankUnresolved.map(e => ({ side: 'bank', ...e })),
    ...receipt.paymentUnresolved.map(e => ({ side: 'payments', ...e })),
  ];
  const expected = new Map(exceptions.map(e => [`${e.side}:${e.row}`, e]));
  const referred = new Set();
  for (const entry of review.referrals) {
    if (!shape(entry, ['side', 'row']) || !['bank', 'payments'].includes(entry.side) || !Number.isSafeInteger(entry.row) || entry.row < 1) return hold('REFERRAL_INVALID');
    const key = `${entry.side}:${entry.row}`;
    if (!expected.has(key)) return hold('NOT_AN_EXCEPTION');
    if (referred.has(key)) return hold('DUPLICATE_REFERRAL');
    referred.add(key);
  }
  const rows = exceptions.map(e => ({ ...e, referred: referred.has(`${e.side}:${e.row}`) }));
  const pendingCount = rows.length - referred.size;
  return {
    status: rows.length === 0 ? 'NO_EXCEPTIONS' : pendingCount ? 'REFERRAL_INCOMPLETE' : 'SYNTHETIC_HANDOFF_PREPARED',
    sourceFingerprint: receipt.sourceFingerprint,
    exceptionCount: rows.length, referredCount: referred.size, pendingCount,
    exceptions: rows, unresolvedTotals: { bank: receipt.totals.unresolvedBank, payments: receipt.totals.unresolvedPayments },
    ...flags,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  let result = hold('INPUT_INVALID');
  try {
    if (process.argv.length === 2) {
      const input = await readSyntheticBankEnvelope(process.stdin);
      if (shape(input, ['envelope', 'review'])) result = prepareSyntheticBankExceptionHandoff(input.envelope, input.review);
    }
  } catch {}
  console.log(JSON.stringify(result));
  if (result.status === 'HOLD') process.exitCode = 1;
  else if (result.status === 'REFERRAL_INCOMPLETE') process.exitCode = 2;
}
