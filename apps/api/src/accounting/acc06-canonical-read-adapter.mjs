// Compatibility entry point for existing UAT imports. Build the API first.
// All executable accounting logic lives in the corresponding TypeScript module.
export {readCanonicalAsset,recheckCanonicalAsset} from '../../dist/accounting/acc06-canonical-read-adapter.js';
