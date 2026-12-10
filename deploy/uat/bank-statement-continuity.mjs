import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {readSyntheticBankEnvelope} from './bank-reconciliation.mjs';
import {reconcileMappedBankStatement} from './bank-statement-intake.mjs';

const flags = {
  writeCount: 0, accountAssignmentVerified: false, statementCompletenessVerified: false,
  actualReconciliation: false, postingAuthorized: false, closeAuthorized: false, productionAuthorized: false,
};
const fingerprint = /^[a-f0-9]{64}$/u;
const fields = ['fromDate', 'toDate', 'bankCsv', 'payments', 'statementBalances', 'expectedFingerprint'];
const exact = (value, keys) => value !== null && typeof value === 'object' &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) &&
  Reflect.ownKeys(value).length === keys.length && keys.every(key => {
    const property = Object.getOwnPropertyDescriptor(value, key);
    return property?.enumerable && Object.hasOwn(property, 'value');
  });
const hold = (code, statement = 0) => ({status: 'HOLD', issues: [{code, statement}], ...flags});
const followingDay = date => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().split('T')[0];

/** Verify the caller-declared interval using individually pinned synthetic statements. */
export function reconcileMappedBankStatementSeries(input, {expectedFingerprint} = {}) {
  if (!exact(input, ['companyCode', 'accountCode', 'currency', 'fromDate', 'toDate', 'statements']) ||
      typeof input.fromDate !== 'string' || typeof input.toDate !== 'string' ||
      !Array.isArray(input.statements) || input.statements.length === 0) return hold('BANK_SERIES_INPUT_INVALID');
  if (expectedFingerprint !== undefined && (typeof expectedFingerprint !== 'string' || !fingerprint.test(expectedFingerprint))) {
    return hold('BANK_SERIES_PIN_INVALID');
  }

  const {companyCode, accountCode, currency, fromDate, toDate, statements} = input;
  const scope = {companyCode, accountCode, currency};
  const pins = [];
  const approvedPaymentIds = new Set();
  const counts = {bank: 0, approvedPayments: 0, exactCandidates: 0, bankUnresolved: 0, paymentUnresolved: 0};
  const totals = Object.fromEntries(['bank', 'payments', 'matched', 'unresolvedBank', 'unresolvedPayments']
    .map(key => [key, {inflowSatang: 0n, outflowSatang: 0n}]));
  let nextFrom = fromDate;
  let openingSatang;
  let closingSatang;

  for (const [index, statement] of statements.entries()) {
    const number = index + 1;
    if (!exact(statement, fields) || typeof statement.expectedFingerprint !== 'string' || !fingerprint.test(statement.expectedFingerprint)) {
      return hold('BANK_SERIES_STATEMENT_PIN_REQUIRED', number);
    }
    const {expectedFingerprint: pin, ...payload} = statement;
    const result = reconcileMappedBankStatement({...scope, ...payload}, {expectedFingerprint: pin});
    if (result.status === 'HOLD') return hold(result.issues[0].code, number);
    if (payload.fromDate !== nextFrom || (number === statements.length ? payload.toDate !== toDate : payload.toDate >= toDate)) {
      return hold('BANK_SERIES_INTERVAL_DISCONTINUITY', number);
    }
    const balances = payload.statementBalances;
    if (openingSatang === undefined) openingSatang = balances.openingSatang;
    else if (balances.openingSatang !== closingSatang) return hold('BANK_SERIES_BALANCE_DISCONTINUITY', number);
    closingSatang = balances.closingSatang;
    if (number < statements.length) nextFrom = followingDay(payload.toDate);

    for (const payment of payload.payments) {
      if (payment.state !== 'APPROVED') continue;
      if (approvedPaymentIds.has(payment.id)) return hold('BANK_SERIES_DUPLICATE_PAYMENT', number);
      approvedPaymentIds.add(payment.id);
    }
    pins.push(result.statementFingerprint);
    for (const field of Object.keys(counts)) counts[field] += result.counts[field];
    for (const [group, total] of Object.entries(totals)) {
      total.inflowSatang += BigInt(result.totals[group].inflowSatang);
      total.outflowSatang += BigInt(result.totals[group].outflowSatang);
    }
  }

  const seriesFingerprint = createHash('sha256')
    .update(JSON.stringify(['SYNTHETIC_MAPPED_BANK_SERIES_V1', companyCode, accountCode, currency, fromDate, toDate, pins]))
    .digest('hex');
  if (expectedFingerprint !== undefined && seriesFingerprint !== expectedFingerprint) return hold('BANK_SERIES_PIN_MISMATCH');
  const summarized = Object.fromEntries(Object.entries(totals).map(([group, {inflowSatang, outflowSatang}]) => [group, {
    inflowSatang: inflowSatang.toString(), outflowSatang: outflowSatang.toString(), netSatang: (inflowSatang - outflowSatang).toString(),
  }]));
  return {
    status: counts.bankUnresolved || counts.paymentUnresolved ? 'SYNTHETIC_SERIES_EXCEPTIONS' : 'SYNTHETIC_SERIES_VERIFIED',
    seriesFingerprint, statementCount: pins.length, openingSatang, closingSatang, counts, totals: summarized, ...flags,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  let result = hold('BANK_SERIES_INPUT_INVALID');
  try {
    if (process.argv.length <= 3) {
      result = reconcileMappedBankStatementSeries(await readSyntheticBankEnvelope(process.stdin), {expectedFingerprint: process.argv[2]});
    }
  } catch {}
  console.log(JSON.stringify(result));
  if (result.status === 'HOLD') process.exitCode = 1;
  else if (result.status === 'SYNTHETIC_SERIES_EXCEPTIONS') process.exitCode = 2;
}
