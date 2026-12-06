// Compatibility entry point for existing UAT imports. Build the API first.
// All executable accounting logic lives in the corresponding TypeScript module.
export {canonicalAccountingDecimal,pinAccountingAuth,accountingReadActor,accountingReadTransaction,readCanonicalAp,recheckCanonicalAp,recheckCanonicalSyntheticAp} from '../../dist/accounting/acc02-canonical-read-adapter.js';
