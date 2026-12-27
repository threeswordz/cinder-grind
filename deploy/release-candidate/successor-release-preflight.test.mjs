import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {frozenPredecessor,successorRuntime,migrationBlobs,assertExactSuccessorDelta,stripExactSuccessorSchema} from './successor-release-preflight.mjs';
import {stripHrAllowanceSchema,verifyAllowanceCandidateSource} from './hr-allowance-release-contract.mjs';
import {stripXpBillingSchema,xpBillingPredecessor} from './xp-billing-release-contract.mjs';
const path='apps/api/prisma/schema.prisma';
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trimEnd();
const schemaAt=ref=>execFileSync('git',['show',ref+':'+path],{encoding:'utf8'});
const before=schemaAt(frozenPredecessor),after=schemaAt(successorRuntime);
assert.deepEqual(assertExactSuccessorDelta(before,after),{models:14,parentFields:20,migrations:7});
// Validate the exact separately pinned outer layer before testing the historical layer.
const allowance=stripHrAllowanceSchema(readFileSync(path,'utf8'));
assert.equal(allowance.present,true);
verifyAllowanceCandidateSource();
const current=stripXpBillingSchema(allowance.text);
assert.equal(current.present,true);
assert.equal(current.text,schemaAt(xpBillingPredecessor));
assert.deepEqual(assertExactSuccessorDelta(before,current.text),{models:14,parentFields:20,migrations:7});
for(const [name,blob] of Object.entries(migrationBlobs)){
 const p='apps/api/prisma/migrations/'+name+'/migration.sql';
 assert.equal(git('hash-object',p),blob);
}
assert.throws(()=>stripExactSuccessorSchema(after.replace('model HrActualOvertimeEvidence {','model AlteredEvidence {')));
assert.throws(()=>stripExactSuccessorSchema(after.replace('hrActualOvertimeEvidence HrActualOvertimeEvidence[]','changedEvidence HrActualOvertimeEvidence[]')));
assert.throws(()=>assertExactSuccessorDelta(before,after.replace(/^model Company \{/m,'model AlteredCompany {')));
console.log('SUCCESSOR_EXACT_RELEASE_PREFLIGHT_PASS');

const {classifySchema}=await import('./schema-contract.mjs');
const {assertHistoricalTables}=await import('./historical-snapshot.mjs');
const {GROUPS}=await import('./ci-parallel-rehearsals.mjs');
const {successorTables,successorCatalog,assertSuccessorCatalog,verifySuccessorSourcePins,assertSuccessorReleaseEvidence}=await import('./successor-release-preflight.mjs');
const {createHash}=await import('node:crypto');
assert.equal(stripExactSuccessorSchema(after).text,before);
assert.equal(classifySchema(before,after),'migration-aware-hr-accounting-successor-schema');
assert.throws(()=>classifySchema(after,before));
for(const entry of GROUPS.flat()){
 const old=schemaAt(entry.previous);
 const legacy=classifySchema(old,before);
 assert.equal(classifySchema(old,after),'migration-aware-hr-accounting-successor-'+legacy.slice('migration-aware-'.length));
}
const empty={count:'0',digest:createHash('sha256').update('').digest('hex')};
const prior={companies:{count:'1',digest:'old'},role_permissions:{count:'2',digest:'grants'},...Object.fromEntries(['customer_boq_versions','customer_boq_edits','customer_boq_lines','customer_boq_mappings','customer_boq_replays'].map(n=>[n,empty]))};
const next={...prior,...Object.fromEntries(successorTables.map(n=>[n,empty]))};
const verify=(a,b)=>assertHistoricalTables(a,b,...Array(17).fill(false),true);
verify(prior,next);
assert.throws(()=>verify(prior,prior));
assert.throws(()=>verify(prior,{...next,gl_accounts:{count:'1',digest:'x'}}));
assert.throws(()=>verify(prior,{...next,role_permissions:{count:'3',digest:'new'}}));
assert.throws(()=>verify(prior,{...next,unapproved_table:empty}));
assert.deepEqual(assertSuccessorCatalog(successorCatalog,'0',true),successorCatalog.map(p=>p.id));
assert.throws(()=>assertSuccessorCatalog(successorCatalog,'1',true));
assert.throws(()=>assertSuccessorCatalog(successorCatalog.slice(1),'0',true));
assert.throws(()=>assertSuccessorCatalog(successorCatalog,'0',false));
assert.throws(()=>assertSuccessorCatalog([{...successorCatalog[0],description:'changed'},...successorCatalog.slice(1)],'0',true));
const names=Object.keys(migrationBlobs);
verifySuccessorSourcePins(names,true);
assert.throws(()=>verifySuccessorSourcePins(names.slice(1),true));
assert.throws(()=>verifySuccessorSourcePins(names,false));
assert.throws(()=>verifySuccessorSourcePins(names,true,()=>Buffer.from('changed')));
const evidence={migrationNames:names,hrAccountingSuccessor:{sourceContract:'PASS',historicalPreservation:'PASS',rollbackAbsence:'PASS',migrationBlobs}};
assertSuccessorReleaseEvidence(evidence);
assert.throws(()=>assertSuccessorReleaseEvidence({migrationNames:names}));
assert.throws(()=>assertSuccessorReleaseEvidence({...evidence,migrationNames:names.slice(1)}));
assert.throws(()=>assertSuccessorReleaseEvidence({...evidence,hrAccountingSuccessor:{...evidence.hrAccountingSuccessor,rollbackAbsence:'FAIL'}}));
console.log('SUCCESSOR_HISTORICAL_RELEASE_CONTRACT_PASS');

const {verifySuccessorHistoricalIncrement}=await import('./successor-release-preflight.mjs');
const applied=names.map(migration_name=>({migration_name,checksum:createHash('sha256').update(readFileSync('apps/api/prisma/migrations/'+migration_name+'/migration.sql')).digest('hex')}));
const mock=(history,rows,grants)=>({$queryRawUnsafe:async sql=>sql.includes('"_prisma_migrations"')?history:sql.includes('FROM permissions')?rows:[{n:grants}]});
assert.deepEqual(await verifySuccessorHistoricalIncrement(mock([],[],'0'),undefined,true),{present:false,ids:[]});
assert.deepEqual(await verifySuccessorHistoricalIncrement(mock(applied,successorCatalog,'0'),[],true),{present:true,ids:successorCatalog.map(p=>p.id)});
assert.deepEqual(await verifySuccessorHistoricalIncrement(mock([],[],'0'),[],false),{present:false,ids:[]});
await assert.rejects(verifySuccessorHistoricalIncrement(mock(applied,successorCatalog,'0'),[],false));
await assert.rejects(verifySuccessorHistoricalIncrement(mock(applied.slice(1),successorCatalog,'0'),[],true));
await assert.rejects(verifySuccessorHistoricalIncrement(mock(applied,successorCatalog,'1'),[],true));
await assert.rejects(verifySuccessorHistoricalIncrement(mock([{...applied[0],checksum:'bad'},...applied.slice(1)],successorCatalog,'0'),[],true));
assert.deepEqual(await verifySuccessorHistoricalIncrement(mock(applied,successorCatalog,'9'),applied,false),{present:false,ids:[]});
// Preserve the original successor binding at its historical release boundary.
const runtimePaths=['apps','packages','deploy/uat','pnpm-lock.yaml'];
assert.equal(git('diff','--name-only',successorRuntime,xpBillingPredecessor,'--',...runtimePaths),'');
// The original R16 remote/Mac evidence belongs only to this historical source
// (#414 comments 7422554634, 7437600695, 7438832532). B4 is an exact bounded
// successor, not an assertion that its changed paths already passed CI/Mac.
const r16ValidatedRuntime='ae5a251f85688b2d2cb5d92252b6d44d2c2bb8e5';
const r16B4Candidate='5928497d0f684bdfd14d5da934bb9822ac7674d4';
// Guard application, deployment/recovery and validation source, excluding only
// this binding test so its correction does not create a self-referential pin.
const b4Paths=['apps','packages','deploy','pnpm-lock.yaml','.github/workflows/validate.yml',':(exclude)deploy/release-candidate/successor-release-preflight.test.mjs'];
const expectedB4Delta=[
 '.github/workflows/validate.yml',
 'apps/api/src/procurement/procurement-governance.integration.spec.ts',
 'apps/api/src/release/v0-1-release.integration.spec.ts',
 'apps/web/src/finance/PaymentRunHistoryPanel.tsx',
 'apps/web/src/finance/payment-run-history-pagination-r8.test.mjs',
 'apps/web/src/hr/HrOfficeAttendancePanel.tsx',
 'deploy/recovery/encrypted-copy-freshness.mjs',
 'deploy/recovery/recovery-schedule-preflight.mjs',
 'deploy/recovery/recovery-schedule-preflight.test.mjs',
 'deploy/release-candidate/ci-production-smoke-fixture.sh',
 'deploy/release-candidate/fm02-legacy-preflight.test.mjs',
 'deploy/release-candidate/schema-contract.test.mjs',
 'deploy/uat/finance-payment-run-history-browser-fixture.tsx',
 'deploy/uat/finance-payment-run-history-browser.mjs',
 'deploy/uat/hr06-r16-office-source-browser-fixture.tsx',
 'deploy/uat/launch-r14-browser-artifact.mjs',
 'deploy/uat/launch-r14-browser-artifact.test.mjs',
];
assert.deepEqual(git('diff','--no-renames','--name-only',r16ValidatedRuntime,r16B4Candidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),expectedB4Delta.slice().sort());
// Comparing against the pinned candidate (not just an allowlist of names)
// rejects changed bytes, modes, removed paths or further runtime increments.
const fm03EvidenceCandidate='e0ca28b7205d0854ca796b1c0e75cfb3f3ba4800';
const fm03Delta=["deploy/release-candidate/prototype-fm03-upgrade.test.mjs","deploy/uat/prototype-fm03-state.mjs","deploy/uat/prototype-material-run-native.mjs"];
assert.deepEqual(git('diff','--no-renames','--name-only',r16B4Candidate,fm03EvidenceCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),fm03Delta);
const authEpochPredecessor='6153c5937831d7335567878ee63374cf78eea6a9';
const authEpochCandidate='c017f09b192a9e43242c5f5f62092d93d8f819b0';
assert.equal(git('diff','--no-renames','--name-only',fm03EvidenceCandidate,authEpochPredecessor,'--',...b4Paths),'');
const authEpochDelta=["deploy/release-candidate/prototype-fm03-upgrade.test.mjs","deploy/uat/prototype-fm03-state.mjs","deploy/uat/prototype-material-run-native.mjs","deploy/uat/prototype-receiving-state.mjs","deploy/uat/prototype-subcontract-state.mjs","deploy/uat/prototype-transfer-continuation-core.mjs","deploy/uat/prototype-transfer-failure-state.mjs","deploy/uat/prototype-transfer-state.mjs","deploy/uat/prototype-uom-state.mjs"];
assert.deepEqual(git('diff','--no-renames','--name-only',authEpochPredecessor,authEpochCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),authEpochDelta);
const artifactFixturePredecessor='00759835c7029d1b33b01fcc853147e848ff5d99';
const artifactFixtureCandidate='bed5d285359859c4d8ba48eb4dfd2edb0aa0cab9';
assert.equal(git('diff','--no-renames','--name-only',authEpochCandidate,artifactFixturePredecessor,'--',...b4Paths),'');
const artifactFixtureDelta=['deploy/release-candidate/prototype-material-artifacts.test.mjs','deploy/uat/prototype-material-artifacts-native.mjs'];
assert.deepEqual(git('diff','--no-renames','--name-only',artifactFixturePredecessor,artifactFixtureCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),artifactFixtureDelta);
const artifactOverlayPredecessor='b4dd73a1363cfc0a077fcdfa55ac1db162a263cb';
const artifactOverlayCandidate='cbb45120ed90f25b8c090ee418ed0271a4ed1b90';
assert.equal(git('diff','--no-renames','--name-only',artifactFixtureCandidate,artifactOverlayPredecessor,'--',...b4Paths),'');
const artifactOverlayDelta=['deploy/release-candidate/prototype-material-artifact-dependencies.test.mjs','deploy/release-candidate/prototype-material-artifacts.test.mjs','deploy/uat/prototype-material-artifact-dependencies.mjs','deploy/uat/prototype-material-artifacts-native.mjs'];
assert.deepEqual(git('diff','--no-renames','--name-only',artifactOverlayPredecessor,artifactOverlayCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),artifactOverlayDelta);
const artifactSchemaPredecessor='d727e4d17bc2dc98d28e4613f02b68d280a6b313';
const artifactSchemaCandidate='5fbc62d6006d6430d6cf153ee0708b559b4fa9b4';
assert.equal(git('diff','--no-renames','--name-only',artifactOverlayCandidate,artifactSchemaPredecessor,'--',...b4Paths),'');
const artifactSchemaDelta=["deploy/release-candidate/prototype-material-schema-proof.test.mjs","deploy/uat/prototype-material-artifacts-native.mjs","deploy/uat/prototype-material-schema-proof.mjs"];
assert.deepEqual(git('diff','--no-renames','--name-only',artifactSchemaPredecessor,artifactSchemaCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),artifactSchemaDelta);
const sec05Predecessor='4fd9ca988e9cb30db1dd197bb5aef51adbdc9acb';
const sec05Candidate='78ce3c03f8831b7bdb436fc09cda1de1718dd6b5';
assert.equal(git('diff','--no-renames','--name-only',artifactSchemaCandidate,sec05Predecessor,'--',...b4Paths),'');
const sec05Delta=[".github/workflows/validate.yml","deploy/security/sec05-denial-receipt.mjs","deploy/security/sec05-denial-receipt.test.mjs","deploy/security/sec05-incident-reconcile.test.mjs","deploy/security/sec05-request-log-preflight.mjs","deploy/security/sec05-request-log-preflight.test.mjs"];
assert.deepEqual(git('diff','--no-renames','--name-only',sec05Predecessor,sec05Candidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),sec05Delta);
const acc08ReceiptPredecessor='0ccdcee1ad1a2944e9c9609f85e9cff547d4fb75';
const acc08ReceiptCandidate='a41c1100f7518f7d6f6637eeb67f4cf512a77e0f';
assert.equal(git('diff','--no-renames','--name-only',sec05Candidate,acc08ReceiptPredecessor,'--',...b4Paths),'');
const acc08ReceiptDelta=[".github/workflows/validate.yml","apps/web/src/accounting/acc08-lock-receipt-r13.test.mjs","apps/web/src/accounting/acc08-lock-receipt.ts"];
assert.deepEqual(git('diff','--no-renames','--name-only',acc08ReceiptPredecessor,acc08ReceiptCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),acc08ReceiptDelta);
const artifactLayoutPredecessor='b727bb83b8eb4ee133d7cc40a63ff2efb16f0b1d';
const artifactLayoutCandidate='f49d170f40190548398b02e8b43529ed7221f5d6';
assert.equal(git('diff','--no-renames','--name-only',acc08ReceiptCandidate,artifactLayoutPredecessor,'--',...b4Paths),'');
const artifactLayoutDelta=["deploy/release-candidate/prototype-material-schema-proof.test.mjs","deploy/uat/prototype-material-artifacts-native.mjs","deploy/uat/prototype-material-schema-proof.mjs"];
assert.deepEqual(git('diff','--no-renames','--name-only',artifactLayoutPredecessor,artifactLayoutCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),artifactLayoutDelta);
const artifactFormatterPredecessor='8439af09c2fe94d11dbf8f909d807f587d674859';
const artifactFormatterCandidate='7addae50074bba49dc253941154c1bf0b14656f0';
assert.equal(git('diff','--no-renames','--name-only',artifactLayoutCandidate,artifactFormatterPredecessor,'--',...b4Paths),'');
const artifactFormatterDelta=["deploy/release-candidate/prototype-material-schema-proof.test.mjs","deploy/uat/prototype-material-artifacts-native.mjs","deploy/uat/prototype-material-schema-proof.mjs"];
assert.deepEqual(git('diff','--no-renames','--name-only',artifactFormatterPredecessor,artifactFormatterCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),artifactFormatterDelta);
const historicalSeedPredecessor='9a7830d57cdfb186519a7f1cba519bd2a1da0e75';
const historicalSeedCandidate='36c099deecadfcd7c7817669724fcadc268d18da';
assert.equal(git('diff','--no-renames','--name-only',artifactFormatterCandidate,historicalSeedPredecessor,'--',...b4Paths),'');
const historicalSeedDelta=["deploy/release-candidate/historical-predecessor-seed.mjs","deploy/release-candidate/historical-predecessor-seed.test.mjs","deploy/release-candidate/receiving-predecessor.mjs","deploy/release-candidate/site-issue-predecessor.mjs"];
assert.deepEqual(git('diff','--no-renames','--name-only',historicalSeedPredecessor,historicalSeedCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),historicalSeedDelta);
const uomBrowserPredecessor='78dbedbabf36ba09e5bef1ff793141bc78d02cd3';
const uomBrowserCandidate='a51cd3df3bdac0816059b05a4fc8423d886ca387';
assert.equal(git('diff','--no-renames','--name-only',historicalSeedCandidate,uomBrowserPredecessor,'--',...b4Paths),'');
const uomBrowserDelta=['deploy/uat/material-uom-stage-c-browser.mjs'];
assert.deepEqual(git('diff','--no-renames','--name-only',uomBrowserPredecessor,uomBrowserCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),uomBrowserDelta);
const hrRegistrationBrowserPredecessor='4851b5f4109665e24819aebe3cc46d9534473169';
const hrRegistrationBrowserCandidate='fd90b8c43bf3f87983d96dd0f4d143520893d04b';
assert.equal(git('diff','--no-renames','--name-only',uomBrowserCandidate,hrRegistrationBrowserPredecessor,'--',...b4Paths),'');
const hrRegistrationBrowserDelta=['deploy/uat/hr1a-employee-browser.mjs'];
assert.deepEqual(git('diff','--no-renames','--name-only',hrRegistrationBrowserPredecessor,hrRegistrationBrowserCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),hrRegistrationBrowserDelta);
const recoveryDatabasePredecessor='120df34861bb51ff71dd540bfed647d3077af0e4';
const recoveryDatabaseCandidate='c0b59bad7f09abe257c018394ff102552abe2bfd';
assert.equal(git('diff','--no-renames','--name-only',hrRegistrationBrowserCandidate,recoveryDatabasePredecessor,'--',...b4Paths),'');
const recoveryDatabaseDelta=['.github/workflows/validate.yml'];
assert.deepEqual(git('diff','--no-renames','--name-only',recoveryDatabasePredecessor,recoveryDatabaseCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),recoveryDatabaseDelta);
const productionStartupPredecessor='cd70791e4a855b0704cd9bdb23b4cc9613972d3f';
const productionStartupCandidate='cdf3eff56783a81c76d664312e5128f323d05d99';
assert.equal(git('diff','--no-renames','--name-only',recoveryDatabaseCandidate,productionStartupPredecessor,'--',...b4Paths),'');
const productionStartupDelta=['.github/workflows/validate.yml'];
assert.deepEqual(git('diff','--no-renames','--name-only',productionStartupPredecessor,productionStartupCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),productionStartupDelta);
const archiveStreamPredecessor='1c73dd80b45e805b5b253a0647da5a6ef6035272';
const archiveStreamCandidate='8ad55d3aabd8ecaadeb0c4be8390531f1dfc76c2';
assert.equal(git('diff','--no-renames','--name-only',productionStartupCandidate,archiveStreamPredecessor,'--',...b4Paths),'');
const archiveStreamDelta=['deploy/recovery/ci-safety-regressions.sh','deploy/recovery/common.sh'];
assert.deepEqual(git('diff','--no-renames','--name-only',archiveStreamPredecessor,archiveStreamCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),archiveStreamDelta);
const round16Main='16b798b89e103cad24c4b79bc5b416266d1e6928';
assert.equal(git('diff','--no-renames','--name-only',archiveStreamCandidate,round16Main,'--',...b4Paths),'');
const financeHrCandidate='724de5e23604468bfdc283f35bad16f6bc414a15';
const financeHrDelta=[
 'apps/api/src/accounting/acc02-canonical-read-adapter.ts',
 'apps/api/src/accounting/acc02-synthetic-exact-match.ts',
 'apps/api/src/hr/hr-payroll-canonical-source.ts',
 'apps/api/src/hr/hr-payroll-period-native-r15.test.mjs',
 'apps/api/src/hr/hr-payroll-readiness-workflow.ts',
 'apps/api/src/hr/hr-payroll-tcj-calendar.ts',
 'apps/api/src/inventory/receiving-test-fixture.ts',
 'deploy/uat/acc-expansion-r7-canonical-read.test.mjs',
 'deploy/uat/acc02-exact-synthetic-native.test.mjs',
];
assert.deepEqual(git('diff','--no-renames','--name-only',round16Main,financeHrCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),financeHrDelta);
const financeHrBoundCandidate='ad0137b621f63acba0f777fc0cb8064c81ff5e34';
assert.equal(git('diff','--no-renames','--name-only',financeHrCandidate,financeHrBoundCandidate,'--',...b4Paths),'');
const hrCheckerCandidate='d5ee5ea261c071f25545a265b71781fc96b48b45';
const hrCheckerDelta=[
 'apps/api/src/hr/hr-payroll-canonical-source.ts',
 'apps/api/src/hr/hr-payroll-period-native-r15.test.mjs',
 'apps/api/src/hr/hr-payroll-readiness-workflow.ts',
];
assert.deepEqual(git('diff','--no-renames','--name-only',financeHrBoundCandidate,hrCheckerCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),hrCheckerDelta);
// Bind the exact GL07/short-main successor without attributing predecessor evidence to it.
const gl07ShortMainCandidate='e725d8d55560fe6f814bfd5d35f057375664a976';
const gl07ShortMainDelta=[
 ".github/workflows/validate.yml",
 "deploy/release-candidate/ci-held-runtime-grants.sql",
 "deploy/release-candidate/ci-main-checks.mjs",
 "deploy/release-candidate/ci-short-main-runtime.mjs",
 "deploy/release-candidate/ci-short-main-runtime.test.mjs",
 "deploy/release-candidate/gl07-branch-policy-preflight.test.mjs",
 "deploy/release-candidate/gl07-check-source-regression.test.mjs",
 "deploy/uat/gl07-branch-policy-preflight.mjs"
];
assert.deepEqual(git('diff','--no-renames','--name-only',hrCheckerCandidate,gl07ShortMainCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),gl07ShortMainDelta);
const shortMainDiagnosticCandidate='f061fdeffa373a088b160972dda16e27850cdb9b';
const shortMainDiagnosticDelta=["deploy/release-candidate/ci-main-integration.mjs","deploy/release-candidate/ci-main-integration.test.mjs"];
assert.deepEqual(git('diff','--no-renames','--name-only',gl07ShortMainCandidate,shortMainDiagnosticCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),shortMainDiagnosticDelta);
const functionalCandidate='a7c25dbe50d925f2d7496d2bb392929128596043';
const functionalDelta=[
  ".github/workflows/validate.yml",
  "apps/api/src/accounting/acc02-canonical-read-adapter.mjs",
  "apps/api/src/accounting/acc02-canonical-read-adapter.ts",
  "apps/api/src/accounting/acc02-synthetic-exact-match.ts",
  "apps/web/src/finance/ClientFinanceWorkspace.tsx",
  "apps/web/src/finance/FinanceReportingWorkspace.tsx",
  "apps/web/src/finance/PaymentRunHistoryPanel.tsx",
  "apps/web/src/finance/finance-balance-summary.test.mjs",
  "apps/web/src/finance/finance-balance-summary.ts",
  "apps/web/src/finance/payment-run-history-pagination-r8.test.mjs",
  "apps/web/src/finance/payment-run-history-response.ts",
  "apps/web/src/hr/HrOfficeAttendancePanel.tsx",
  "apps/web/src/hr/hr-attendance-correction-policy.test.mjs",
  "apps/web/src/hr/hr-attendance-correction-policy.ts",
  "deploy/uat/acc-expansion-r7-canonical-read.test.mjs",
  "deploy/uat/acc02-exact-synthetic-native-ci.sh",
  "deploy/uat/acc02-exact-synthetic-native.test.mjs",
  "deploy/uat/finance-payment-run-history-browser.mjs",
  "deploy/uat/hr06-r16-office-source-browser-fixture.tsx"
];
assert.deepEqual(git('diff','--no-renames','--name-only',shortMainDiagnosticCandidate,functionalCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),functionalDelta);
const functionalBoundCandidate='0147955760a647948f6392d9ebd5a070fbbe5db7';
assert.equal(git('diff','--no-renames','--name-only',functionalCandidate,functionalBoundCandidate,'--',...b4Paths),'');
const functionalFollowUp='7a9b8fe8023755fb5ab15070d8bc207f04f8dde8';
const functionalFollowUpDelta=[
  "apps/api/src/accounting/acc02-canonical-read-adapter.ts",
  "apps/web/src/finance/FinanceReportingWorkspace.tsx",
  "apps/web/src/finance/PaymentRunHistoryPanel.tsx",
  "apps/web/src/finance/finance-balance-summary.test.mjs",
  "apps/web/src/finance/finance-balance-summary.ts",
  "apps/web/src/finance/payment-run-history-pagination-r8.test.mjs",
  "apps/web/src/hr/HrOfficeAttendancePanel.tsx",
  "deploy/uat/finance-payment-run-history-browser.mjs",
  "deploy/uat/hr06-r16-office-source-browser-fixture.tsx",
];
assert.deepEqual(git('diff','--no-renames','--name-only',functionalBoundCandidate,functionalFollowUp,'--',...b4Paths).split('\n').filter(Boolean).sort(),functionalFollowUpDelta);
const functionalFollowUpBound='8b01bb35f4d4cfb380ef5f5b1d56398d9cda1b40';
assert.equal(git('diff','--no-renames','--name-only',functionalFollowUp,functionalFollowUpBound,'--',...b4Paths),'');
const paymentBrowserPointerCandidate='d2fb73e0d88927cabdc8d9fcc1433491cfa76786';
const paymentBrowserPointerDelta=[
  "deploy/uat/finance-payment-run-history-browser-fixture.tsx",
  "deploy/uat/finance-payment-run-history-browser.mjs",
];
assert.deepEqual(git('diff','--no-renames','--name-only',functionalFollowUpBound,paymentBrowserPointerCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),paymentBrowserPointerDelta);
const functionalIntegrated='54c232edc48c2809cd808aa8de452e538807eae9';
assert.equal(git('diff','--no-renames','--name-only',paymentBrowserPointerCandidate,functionalIntegrated,'--',...b4Paths),'');
const clientReceiptEvidenceCandidate='46c72972cd9f72f495b7358d63c1cf3c46aa9f0c';
const clientReceiptEvidenceDelta=[
  ".github/workflows/validate.yml",
  "apps/api/src/finance/client-invoice.controller.ts",
  "apps/api/src/finance/client-invoice.service.ts",
  "apps/api/src/finance/supplier-payment-evidence.test.mjs",
  "apps/api/src/finance/supplier-payment-evidence.ts",
  "apps/web/src/api/finance.ts",
  "apps/web/src/finance/FinanceReportingWorkspace.tsx",
  "apps/web/src/finance/SupplierEvidencePanel.tsx",
  "apps/web/src/finance/supplier-evidence-response.test.mjs",
  "apps/web/src/finance/supplier-evidence-response.ts",
  "deploy/uat/acc03-billing-issuance-native.test.mjs",
  "deploy/uat/acc03-receipt-http.mjs",
];
assert.deepEqual(git('diff','--no-renames','--name-only',functionalIntegrated,clientReceiptEvidenceCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),clientReceiptEvidenceDelta);
const clientReceiptIntegrated='47feb851b33aeded99a901b411c60671a04f612b';
assert.equal(git('diff','--no-renames','--name-only',clientReceiptEvidenceCandidate,clientReceiptIntegrated,'--',...b4Paths),'');
const allocationFilterCandidate='531d594d1eb73c2551819c7db93939aa201b7fed';
const allocationFilterDelta=[
  "apps/web/src/finance/SupplierEvidencePanel.tsx",
  "apps/web/src/finance/invoice-allocation-filter.test.mjs",
  "apps/web/src/finance/invoice-allocation-filter.ts",
  "apps/web/src/finance/supplier-evidence-response.test.mjs"
];
assert.deepEqual(git('diff','--no-renames','--name-only',clientReceiptIntegrated,allocationFilterCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),allocationFilterDelta);
const officePreviewPredecessor='3c7e4f599f15ab8857d650566dc57dc76c0f109f';
assert.equal(git('diff','--no-renames','--name-only',allocationFilterCandidate,officePreviewPredecessor,'--',...b4Paths),'');
const officePreviewCandidate='bbe2eb28d9df124b9a9635b6b648e830e1b608d6';
const officePreviewDelta=[
  "apps/web/src/hr/HrOfficeAttendancePanel.tsx",
  "apps/web/src/hr/hr-attendance-correction-policy.test.mjs",
  "apps/web/src/hr/hr-office-preview-diff.test.mjs",
  "apps/web/src/hr/hr-office-preview-diff.ts"
];
assert.deepEqual(git('diff','--no-renames','--name-only',officePreviewPredecessor,officePreviewCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),officePreviewDelta);
const allocationOfficeBrowserPredecessor='9f02b0547e720ea63c825f34d9796e89660a9c8f';
assert.equal(git('diff','--no-renames','--name-only',officePreviewCandidate,allocationOfficeBrowserPredecessor,'--',...b4Paths),'');
const allocationOfficeBrowserCandidate='4dae6e0419c8136cd8859bb917f9f3cd8e3f49c5';
const allocationOfficeBrowserDelta=[
  "deploy/uat/finance-payment-run-history-browser-fixture.tsx",
  "deploy/uat/finance-payment-run-history-browser.mjs",
  "deploy/uat/hr06-r16-office-source-browser-fixture.tsx"
];
assert.deepEqual(git('diff','--no-renames','--name-only',allocationOfficeBrowserPredecessor,allocationOfficeBrowserCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),allocationOfficeBrowserDelta);
const allocationOfficeIntegrated='1e345c976a2ba615ffedc242e2ef1c8e9457a693';
assert.equal(git('diff','--no-renames','--name-only',allocationOfficeBrowserCandidate,allocationOfficeIntegrated,'--',...b4Paths),'');
const invoiceReconciliationCandidate='c37958d0df033bb10fbed7c743fb1765123a6c5e';
const invoiceReconciliationDelta=[
  "apps/api/src/finance/finance.integration.spec.ts",
  "apps/api/src/finance/finance.service.ts",
  "apps/api/src/finance/payment.service.ts",
  "apps/api/src/finance/supplier-payment-evidence.test.mjs",
  "apps/api/src/finance/supplier-payment-evidence.ts",
  "apps/web/src/finance/FinanceReportingWorkspace.tsx",
  "apps/web/src/finance/SupplierEvidencePanel.tsx",
  "apps/web/src/finance/supplier-evidence-response.test.mjs",
  "apps/web/src/finance/supplier-evidence-response.ts",
  "deploy/uat/finance-payment-run-history-browser-fixture.tsx",
  "deploy/uat/finance-payment-run-history-browser.mjs"
];
assert.deepEqual(git('diff','--no-renames','--name-only',allocationOfficeIntegrated,invoiceReconciliationCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),invoiceReconciliationDelta);
const invoiceReconciliationIntegrated='57306e9d3073e20b8f2b6c7ed44cb18bb4113071';
assert.equal(git('diff','--no-renames','--name-only',invoiceReconciliationCandidate,invoiceReconciliationIntegrated,'--',...b4Paths),'');
const attendanceReadbackCandidate='d0ed2d382b09dec3c360457d52c0c0ad025e31a1';
const attendanceReadbackDelta=[
  "apps/web/src/hr/HrSiteAttendancePanel.tsx",
  "apps/web/src/hr/HrWorkspace.tsx",
  "apps/web/src/hr/hr-attendance-correction-policy.test.mjs",
  "apps/web/src/hr/hr-attendance-readback.test.mjs",
  "apps/web/src/hr/hr-attendance-readback.ts",
  "apps/web/src/hr/hr-attendance-revision-diff.test.mjs",
  "apps/web/src/hr/hr-attendance-revision-diff.ts",
  "apps/web/src/hr/hr06-site-source-policy.test.mjs",
  "apps/web/src/hr/hr06-site-source-policy.ts",
  "deploy/uat/hr-round2-lifecycle-browser-fixture.tsx",
  "deploy/uat/hr02-attendance-browser-fixture.tsx",
  "deploy/uat/hr06-r15-site-source-browser-fixture.tsx"
];
assert.deepEqual(git('diff','--no-renames','--name-only',invoiceReconciliationIntegrated,attendanceReadbackCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),attendanceReadbackDelta);
const attendanceReadbackIntegrated='5ff3b5e15d86b825c1824b2af3dee29c3e7d41de';
assert.equal(git('diff','--no-renames','--name-only',attendanceReadbackCandidate,attendanceReadbackIntegrated,'--',...b4Paths),'');
const customerReceiptRegisterCandidate='79cfa5fd0b4a33a8c053636ae03cc7eab2a0bc10';
const customerReceiptRegisterDelta=[
  "apps/api/src/documents/documents.integration.spec.ts",
  "apps/api/src/finance/accounts-receivable-csv.test.mjs",
  "apps/api/src/finance/accounts-receivable-csv.ts",
  "apps/api/src/finance/finance.integration.spec.ts",
  "apps/api/src/finance/payment.controller.ts",
  "apps/api/src/finance/payment.service.ts",
  "apps/web/src/AdminConsole.tsx",
  "apps/web/src/api/client.ts",
  "apps/web/src/api/documents.ts",
  "apps/web/src/api/finance.ts",
  "apps/web/src/documents/DocumentTargetPanel.tsx",
  "apps/web/src/finance/CustomerReceiptRegister.tsx",
  "apps/web/src/finance/FinanceReportingWorkspace.tsx",
  "apps/web/src/finance/PaymentFinanceWorkspace.tsx",
  "apps/web/src/finance/customer-receipt-register.ts",
  "deploy/uat/finance-payment-run-history-browser-fixture.tsx",
  "deploy/uat/finance-payment-run-history-browser.mjs",
];
assert.deepEqual(git('diff','--no-renames','--name-only',attendanceReadbackIntegrated,customerReceiptRegisterCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),customerReceiptRegisterDelta);
const customerReceiptRegisterIntegrated='503ace9e3b037cf4964223dc32b3896bf89e4d40';
assert.equal(git('diff','--no-renames','--name-only',customerReceiptRegisterCandidate,customerReceiptRegisterIntegrated,'--',...b4Paths),'');
const financeHrSourceCandidate='845fbee708f1db5cd0d26fd2c7f826bf041e84ae';
const financeHrSourceDelta=[
  ".github/workflows/validate.yml",
  "apps/api/src/hr/hr-payroll-day-sources.test.mjs",
  "apps/api/src/hr/hr-payroll-day-sources.ts",
  "apps/api/src/hr/hr-payroll-period-input.test.mjs",
  "apps/api/src/hr/hr-payroll-period-input.ts",
  "apps/api/src/hr/hr-payroll-project-sources.test.mjs",
  "apps/api/src/hr/hr-payroll-project-sources.ts",
  "apps/api/src/hr/hr-payroll-readiness-workflow.ts",
  "apps/web/src/finance/ClientFinanceWorkspace.tsx",
  "apps/web/src/finance/RetentionFinanceWorkspace.tsx",
  "apps/web/src/finance/SupplierEvidencePanel.tsx",
  "apps/web/src/finance/finance-aging.test.mjs",
  "apps/web/src/finance/finance-balance-summary.test.mjs",
  "apps/web/src/finance/finance-balance-summary.ts",
  "apps/web/src/finance/invoice-allocation-subtotals.test.mjs",
  "apps/web/src/finance/invoice-allocation-subtotals.ts",
  "apps/web/src/finance/retention-summary.test.mjs",
  "apps/web/src/finance/retention-summary.ts",
  "apps/web/src/finance/supplier-evidence-response.test.mjs",
  "apps/web/src/hr/HrAttendanceAllocationsPanel.tsx",
  "apps/web/src/hr/HrOfficeAttendancePanel.tsx",
  "apps/web/src/hr/hr-allocation-read.test.mjs",
  "apps/web/src/hr/hr-allocation-read.ts",
  "apps/web/src/hr/hr-attendance-correction-policy.test.mjs",
  "apps/web/src/hr/hr-office-preview-diff.test.mjs",
  "apps/web/src/hr/hr-office-preview-diff.ts",
  "deploy/uat/finance-payment-run-history-browser-fixture.tsx",
  "deploy/uat/finance-payment-run-history-browser.mjs",
  "deploy/uat/hr-period-exact-synthetic-native-ci.sh",
  "deploy/uat/hr06-r16-office-source-browser-fixture.tsx"
];
assert.deepEqual(git('diff','--no-renames','--name-only',customerReceiptRegisterIntegrated,financeHrSourceCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),financeHrSourceDelta);
assert.equal(git('diff','--no-renames','--name-only',financeHrSourceCandidate,'1a00f5eda63511186010a0c4d1b18a86b6ef0f91','--',...b4Paths),'');
const uncachedEvidenceCandidate='1de5b4d2f537dcf6691c6cb104b9ea4f55b700fb';
const uncachedEvidenceDelta=[
  "apps/web/src/api/finance.ts",
  "apps/web/src/hr/HrAttendanceAllocationsPanel.tsx",
  "deploy/uat/finance-payment-run-history-browser-fixture.tsx",
  "deploy/uat/finance-payment-run-history-browser.mjs"
];
assert.deepEqual(git('diff','--no-renames','--name-only','1a00f5eda63511186010a0c4d1b18a86b6ef0f91',uncachedEvidenceCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),uncachedEvidenceDelta);
assert.equal(git('diff','--no-renames','--name-only',uncachedEvidenceCandidate,'b77a9debb42e97b9c1f56a8965bfdd54ffd2f028','--',...b4Paths),'');
const browserCleanupCandidate='3782e8e75ac16de808edce5bd37c6c6ba22f0d62';
assert.deepEqual(git('diff','--no-renames','--name-only','b77a9debb42e97b9c1f56a8965bfdd54ffd2f028',browserCleanupCandidate,'--',...b4Paths).split('\n').filter(Boolean),['deploy/uat/hr1a-employee-browser.mjs']);
const financeHrIntegrated='7c3dfe0cd335371f5c2eeeca909142097e003261';
assert.equal(git('diff','--no-renames','--name-only',browserCleanupCandidate,financeHrIntegrated,'--',...b4Paths),'');
const financeHrOperationalSuccessor='df82b2cbca98fa888a3725a20cd58ee868083877';
const financeHrOperationalDelta=[
  "apps/api/src/accounting/acc02-exact-capacity.test.mjs",
  "apps/api/src/accounting/acc02-exact-capacity.ts",
  "apps/api/src/accounting/acc02-synthetic-exact-match.ts",
  "apps/api/src/finance/finance.integration.spec.ts",
  "apps/api/src/finance/finance.service.ts",
  "apps/api/src/hr/hr-payroll-calendar-sources.test.mjs",
  "apps/api/src/hr/hr-payroll-calendar-sources.ts",
  "apps/api/src/hr/hr-payroll-period-input.test.mjs",
  "apps/api/src/hr/hr-payroll-tcj-calendar.ts",
  "apps/web/src/finance/FinanceReportingWorkspace.tsx",
  "apps/web/src/finance/cash-flow-monthly.test.mjs",
  "apps/web/src/finance/cash-flow-monthly.ts",
  "apps/web/src/finance/counterparty-balances.test.mjs",
  "apps/web/src/finance/counterparty-balances.ts",
  "apps/web/src/finance/finance-balance-summary.test.mjs",
  "deploy/uat/acc02-exact-synthetic-native-ci.sh",
  "deploy/uat/acc02-exact-synthetic-native.test.mjs",
  "deploy/uat/bank-exception-handoff.mjs",
  "deploy/uat/bank-exception-handoff.test.mjs"
];
assert.deepEqual(git('diff','--no-renames','--name-only',financeHrIntegrated,financeHrOperationalSuccessor,'--',...b4Paths).split('\n').filter(Boolean).sort(),financeHrOperationalDelta);
const financeHrOperationalIntegrated='6fecdd29f7c0a4101372b1c402de666a586863af';
assert.equal(git('diff','--no-renames','--name-only',financeHrOperationalSuccessor,financeHrOperationalIntegrated,'--',...b4Paths),'');
const paymentHrCorrectionCandidate='051a78d62f33c8d8abd004f4b9ad29ebbd9410af';
const paymentHrCorrectionDelta=[
  "apps/api/src/equipment/equipment-asset-register-authority.spec.ts",
  "apps/api/src/equipment/equipment-asset-register.service.ts",
  "apps/api/src/finance/finance.integration.spec.ts",
  "apps/api/src/finance/finance.service.ts",
  "apps/api/src/finance/payment.controller.ts",
  "apps/api/src/finance/payment.service.ts",
  "apps/api/src/hr/hr-payroll-census.test.mjs",
  "apps/api/src/hr/hr-payroll-census.ts",
  "apps/api/src/hr/hr-payroll-source-set.test.mjs",
  "apps/api/src/hr/hr-payroll-source-set.ts",
  "apps/web/src/api/finance.ts",
  "apps/web/src/finance/PaymentFinanceWorkspace.tsx",
  "apps/web/src/finance/finance-balance-summary.test.mjs",
  "apps/web/src/finance/payment-command-receipt-r13.test.mjs",
  "apps/web/src/finance/payment-command-receipt.ts",
  "deploy/uat/payment-r15-create-browser-fixture.tsx",
  "deploy/uat/payment-r15-create-browser.mjs"
];
assert.deepEqual(git('diff','--no-renames','--name-only',financeHrOperationalIntegrated,paymentHrCorrectionCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),paymentHrCorrectionDelta);
const paymentDraftReviewCandidate='d9d52cb6e4554dde5eae3c46de287b46bcba7f50';
const paymentDraftReviewDelta=[
  "apps/api/src/finance/finance.integration.spec.ts",
  "apps/api/src/finance/payment.controller.ts",
  "apps/api/src/finance/payment.service.ts",
  "apps/web/src/api/finance.ts",
  "apps/web/src/finance/PaymentFinanceWorkspace.tsx"
];
assert.deepEqual(git('diff','--no-renames','--name-only',paymentHrCorrectionCandidate,paymentDraftReviewCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),paymentDraftReviewDelta);
const paymentHeaderRefreshCandidate='06df8c45c6704210e2b7a8c09cd065014973b0b1';
const paymentHeaderRefreshDelta=[
  "apps/web/src/finance/PaymentFinanceWorkspace.tsx",
  "deploy/uat/payment-r15-create-browser-fixture.tsx",
  "deploy/uat/payment-r15-create-browser.mjs"
];
assert.deepEqual(git('diff','--no-renames','--name-only',paymentDraftReviewCandidate,paymentHeaderRefreshCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),paymentHeaderRefreshDelta);
const paymentAllocationIntegrated='9e7ef2cff971077d3b4a5729fb8eb0c1f8da8854';
assert.equal(git('diff','--no-renames','--name-only',paymentHeaderRefreshCandidate,paymentAllocationIntegrated,'--',...b4Paths),'');
const paymentAllocationRecoveryCandidate='acc093bd6f9c39a461d10959e3884e42dadf4339';
const paymentAllocationRecoveryDelta=[
  "apps/api/src/hr/hr-payroll-source-set.test.mjs",
  "apps/api/src/hr/hr-payroll-source-set.ts",
  "apps/web/src/finance/PaymentFinanceWorkspace.tsx",
  "apps/web/src/finance/finance-balance-summary.test.mjs",
  "apps/web/src/finance/payment-allocation-command.test.mjs",
  "apps/web/src/finance/payment-allocation-command.ts",
  "apps/web/src/finance/payment-draft-header-receipt.test.mjs",
  "apps/web/src/finance/payment-draft-header-receipt.ts"
];
assert.deepEqual(git('diff','--no-renames','--name-only',paymentAllocationIntegrated,paymentAllocationRecoveryCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),paymentAllocationRecoveryDelta);
const paymentAllocationBrowserCandidate='ba466621e4eac5733c48181a70f5e92055da8ed2';
assert.deepEqual(git('diff','--no-renames','--name-only',paymentAllocationRecoveryCandidate,paymentAllocationBrowserCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),["deploy/uat/payment-r15-create-browser-fixture.tsx","deploy/uat/payment-r15-create-browser.mjs"]);
const paymentDecimalCorrectionCandidate='9fd85300670b5b56d93573c5b878ad3a1d091b9e';
assert.deepEqual(git('diff','--no-renames','--name-only',paymentAllocationBrowserCandidate,paymentDecimalCorrectionCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),['apps/web/src/finance/payment-draft-header-receipt.test.mjs','apps/web/src/finance/payment-draft-header-receipt.ts']);
const financeHrCompanySuccessor='9c26ef82b59720fbc237fd8c12074ab85f12ce72';
const financeHrCompanyDelta=[
  "apps/api/src/finance/client-invoice-review-pin.test.mjs",
  "apps/api/src/finance/client-invoice-review-pin.ts",
  "apps/api/src/finance/client-invoice.controller.ts",
  "apps/api/src/finance/client-invoice.service.ts",
  "apps/api/src/finance/finance.integration.spec.ts",
  "apps/api/src/finance/supplier-payment-evidence.test.mjs",
  "apps/api/src/hr/hr-payroll-census.test.mjs",
  "apps/api/src/hr/hr-payroll-census.ts",
  "apps/api/src/hr/hr-payroll-company-pin-reconciliation.test.mjs",
  "apps/api/src/hr/hr-payroll-company-pin-reconciliation.ts",
  "apps/web/src/api/finance.ts",
  "apps/web/src/finance/ClientFinanceWorkspace.tsx",
  "apps/web/src/finance/client-invoice-scope.test.mjs",
  "apps/web/src/finance/client-invoice-scope.ts",
  "apps/web/src/finance/finance-balance-summary.test.mjs"
];
assert.deepEqual(git('diff','--no-renames','--name-only',paymentDecimalCorrectionCandidate,financeHrCompanySuccessor,'--',...b4Paths).split('\n').filter(Boolean).sort(),financeHrCompanyDelta);
const financeScopedBalancesCandidate='429a1bd040d997898843c00cafaaa7d877de50f4';
const financeScopedBalancesDelta=[
  "apps/api/src/finance/client-invoice.service.ts",
  "apps/api/src/finance/finance.service.ts",
  "apps/api/src/finance/invoice-export-integrity.test.mjs",
  "apps/api/src/finance/invoice-export-integrity.ts",
  "apps/api/src/finance/supplier-payment-evidence.test.mjs"
];
assert.deepEqual(git('diff','--no-renames','--name-only',financeHrCompanySuccessor,financeScopedBalancesCandidate,'--',...b4Paths).split('\n').filter(Boolean).sort(),financeScopedBalancesDelta);
assert.equal(git('diff','--no-renames','--name-only',financeScopedBalancesCandidate,'6095c74f7000e627a701fe2d2b11fe689dcc684a','--',...b4Paths),'');
const clientInvoiceReviewCorrection='d267428b254df76c794b4c88f488e1dd8188c0d4';
assert.deepEqual(git('diff','--no-renames','--name-only','6095c74f7000e627a701fe2d2b11fe689dcc684a',clientInvoiceReviewCorrection,'--',...b4Paths).split('\n').filter(Boolean).sort(),["apps/web/src/finance/ClientFinanceWorkspace.tsx","apps/web/src/finance/client-invoice-scope.test.mjs","apps/web/src/finance/client-invoice-scope.ts"]);
const pr500Integrated='53f805e2b87d147f8300c1278176f947941d6461';
assert.equal(git('diff','--no-renames','--name-only',clientInvoiceReviewCorrection,pr500Integrated,'--',...b4Paths),'');
const supplierPayrollSuccessor='80791a0205bc7db8450ecab5c77020a8157ca455';
const supplierPayrollDelta=[
  "apps/api/src/finance/cash-flow.service.ts",
  "apps/api/src/finance/cash-flow.spec.ts",
  "apps/api/src/finance/finance.controller.ts",
  "apps/api/src/finance/finance.integration.spec.ts",
  "apps/api/src/finance/finance.service.ts",
  "apps/api/src/finance/supplier-invoice-review-pin.test.mjs",
  "apps/api/src/finance/supplier-invoice-review-pin.ts",
  "apps/api/src/finance/supplier-payment-evidence.test.mjs",
  "apps/api/src/hr/hr-payroll-period-input.test.mjs",
  "apps/api/src/hr/hr-payroll-period-input.ts",
  "apps/web/src/api/finance.ts",
  "apps/web/src/finance/FinanceWorkspace.tsx",
  "apps/web/src/finance/client-invoice-scope.test.mjs",
  "apps/web/src/finance/supplier-invoice-scope.ts"
];
assert.deepEqual(git('diff','--no-renames','--name-only',pr500Integrated,supplierPayrollSuccessor,'--',...b4Paths).split('\n').filter(Boolean).sort(),supplierPayrollDelta);
const pr501Integrated='bc48b13162e0b9968dd0b0e95797fe348d10cfa6';
assert.equal(git('diff','--no-renames','--name-only',supplierPayrollSuccessor,pr501Integrated,'--',...b4Paths),'');
const settlementDraftSuccessor='65953c4bbca47523819b60ed57b9fb8b16809221';
const settlementDraftDelta=[
  "apps/api/src/accounting/settlement-draft-preview.test.mjs",
  "apps/api/src/accounting/settlement-draft-preview.ts",
  "apps/api/src/accounting/settlement-draft-reader.ts",
  "apps/api/src/finance/finance.integration.spec.ts",
  "apps/api/src/finance/supplier-payment-evidence.test.mjs"
];
assert.deepEqual(git('diff','--no-renames','--name-only',pr501Integrated,settlementDraftSuccessor,'--',...b4Paths).split('\n').filter(Boolean).sort(),settlementDraftDelta);
const pr502Integrated='92e40096f1337582654e301b6bed907954ce4f31';
assert.equal(git('diff','--no-renames','--name-only',settlementDraftSuccessor,pr502Integrated,'--',...b4Paths),'');
const payrollDraftSuccessor='a41dc9a01f6dc8da5889632694ca32b5b7bbe312';
const payrollDraftDelta=[
  "apps/api/src/hr/hr-payroll-draft-inputs.ts",
  "apps/api/src/hr/hr-payroll-period-input.test.mjs",
  "apps/api/src/hr/hr-payroll-period-input.ts",
  "apps/api/src/hr/hr-payroll-readiness-workflow.ts"
];
assert.deepEqual(git('diff','--no-renames','--name-only',pr502Integrated,payrollDraftSuccessor,'--',...b4Paths).split('\n').filter(Boolean).sort(),payrollDraftDelta);
const pr503Integrated='798fd3b3c4e2d8cbb70338106faaee7a6a0b51c1';
assert.equal(git('diff','--no-renames','--name-only',payrollDraftSuccessor,pr503Integrated,'--',...b4Paths),'');
const settlementLedgerSuccessor='201cff01b2f278e5f6df8f45d99892d7c33307f0';
const settlementLedgerDelta=[
  "apps/api/src/accounting/settlement-draft-preview.test.mjs",
  "apps/api/src/accounting/settlement-draft-preview.ts",
  "apps/api/src/accounting/settlement-draft-reader.ts",
  "apps/api/src/accounting/settlement-ledger-boundary.test.mjs",
  "apps/api/src/accounting/settlement-ledger-boundary.ts",
  "apps/api/src/finance/finance.integration.spec.ts",
  "apps/api/src/finance/supplier-payment-evidence.test.mjs"
];
assert.deepEqual(git('diff','--no-renames','--name-only',pr503Integrated,settlementLedgerSuccessor,'--',...b4Paths).split('\n').filter(Boolean).sort(),settlementLedgerDelta);
const settlementLedgerBound='5139ba9787b999ad88448e4083b004d81b19faf0';
assert.equal(git('diff','--no-renames','--name-only',settlementLedgerSuccessor,settlementLedgerBound,'--',...b4Paths),'');
const financeBrowserStartupCorrection='d4491cc335cfdf3e39b89398d0a4f7e5c54e830d';
assert.deepEqual(git('diff','--no-renames','--name-only',settlementLedgerBound,financeBrowserStartupCorrection,'--',...b4Paths).split('\n').filter(Boolean),['deploy/uat/finance-payment-run-history-browser.mjs']);
const settlementLedgerReviewed='cd935da8947aec557bc5d977eaa1a579d088eba8';
assert.equal(git('diff','--no-renames','--name-only',financeBrowserStartupCorrection,settlementLedgerReviewed,'--',...b4Paths),'');
const settlementLedgerIntegrated='39c3ff05f6cdf1fa85385f747850d6dfc605874b';
assert.equal(git('rev-parse',`${settlementLedgerReviewed}^{tree}`),git('rev-parse',`${settlementLedgerIntegrated}^{tree}`));
const financePayrollSuccessor='63aa9467fca192399b57d84b6de9e680222c53b6';
const financePayrollDelta=[
  'apps/api/src/accounting/settlement-draft-preview.test.mjs',
  'apps/api/src/accounting/settlement-draft-preview.ts',
  'apps/api/src/finance/finance.integration.spec.ts',
  'apps/api/src/hr/hr-payroll-draft-inputs.ts',
  'apps/api/src/hr/hr-payroll-period-input.test.mjs',
];
assert.deepEqual(git('diff','--no-renames','--name-only',settlementLedgerIntegrated,financePayrollSuccessor,'--',...b4Paths).split('\n').filter(Boolean).sort(),financePayrollDelta);
const financePayrollReviewed='db71c0785c75da9586ff62e6cfafd25f293cdf9c';
assert.equal(git('diff','--no-renames','--name-only',financePayrollSuccessor,financePayrollReviewed,'--',...b4Paths),'');
const financePayrollIntegrated='4dabddc8a395e4878f529b67a36e794ab627b849';
assert.equal(git('rev-parse',`${financePayrollReviewed}^{tree}`),git('rev-parse',`${financePayrollIntegrated}^{tree}`));
const correctionSuccessor='ca3ed17bdc78b14bea0c8dbdd01d34338add59ca';
const correctionDelta=[
  "apps/api/src/finance/finance.integration.spec.ts",
  "apps/api/src/hr/hr-payroll-period-input.test.mjs",
  "apps/api/src/hr/hr-payroll-period-native-r15.test.mjs",
  "apps/api/src/hr/hr-payroll-readiness-workflow.ts",
  "apps/web/src/finance/PaymentFinanceWorkspace.tsx",
  "apps/web/src/finance/payment-cancellation-command.test.mjs",
  "apps/web/src/finance/payment-cancellation-command.ts",
  "deploy/uat/bank-disposable-handoff.test.mjs",
  "deploy/uat/bank-disposable-native.test.mjs",
  "deploy/uat/bank-disposable-snapshot.mjs",
  "deploy/uat/bank-disposable-snapshot.test.mjs",
  "deploy/uat/bank-snapshot-handoff-binding.mjs",
  "deploy/uat/bank-statement-intake.mjs",
  "deploy/uat/bank-statement-intake.test.mjs",
  "deploy/uat/payment-r15-create-browser-fixture.tsx",
  "deploy/uat/payment-r15-create-browser.mjs"
];
assert.deepEqual(git('diff','--no-renames','--name-only',financePayrollIntegrated,correctionSuccessor,'--',...b4Paths).split('\n').filter(Boolean).sort(),correctionDelta);
const correctionValidationRegistration='f210938de90b512491f22b6f772583c4d03e8812';
assert.deepEqual(git('diff','--no-renames','--name-only',correctionSuccessor,correctionValidationRegistration,'--',...b4Paths).split('\n').filter(Boolean),['.github/workflows/validate.yml']);
const correctionReviewed='36ca3f9583d04032bd0efeeeecab621b9d727eba';
assert.equal(git('diff','--no-renames','--name-only',correctionValidationRegistration,correctionReviewed,'--',...b4Paths),'');
const correctionIntegrated='cea815720bdf8f2814d3bc1ab2e841ce20adf887';
assert.equal(git('rev-parse',`${correctionReviewed}^{tree}`),git('rev-parse',`${correctionIntegrated}^{tree}`));
const mappedBankSuccessor='b5751d67119b1875c5e0459d43126ce363bd7271';
const mappedBankDelta=[
  "deploy/uat/bank-disposition-chain.mjs",
  "deploy/uat/bank-disposition-fixture.mjs",
  "deploy/uat/bank-disposition-readback.mjs",
  "deploy/uat/bank-mapped-correction-review.mjs",
  "deploy/uat/bank-mapped-correction-review.test.mjs",
  "deploy/uat/bank-mapped-disposition-readback.test.mjs"
];
assert.deepEqual(git('diff','--no-renames','--name-only',correctionIntegrated,mappedBankSuccessor,'--',...b4Paths).split('\n').filter(Boolean).sort(),mappedBankDelta);
const mappedBankValidation='66856db363ccb119854dff0a06af1b71cb703e7a';
assert.deepEqual(git('diff','--no-renames','--name-only',mappedBankSuccessor,mappedBankValidation,'--',...b4Paths).split('\n').filter(Boolean),['.github/workflows/validate.yml']);
const mappedBankReviewed='ed41c3943a3c075f335e44e1784aad1e41919f92';
assert.equal(git('diff','--no-renames','--name-only',mappedBankValidation,mappedBankReviewed,'--',...b4Paths),'');
const mappedBankIntegrated='dadbac91358ba42e4bc9fd505d34bee8ca0bc0c3';
assert.equal(git('rev-parse',`${mappedBankReviewed}^{tree}`),git('rev-parse',`${mappedBankIntegrated}^{tree}`));
const invoiceRecoveryStaged='51215040fbbf52a334d260d6d70f06d05bf77edd';
const invoiceRecoveryDelta=[
  "apps/api/src/finance/finance.integration.spec.ts",
  "apps/api/src/finance/finance.service.ts",
  "apps/web/src/api/finance.ts",
  "apps/web/src/finance/ClientFinanceWorkspace.tsx",
  "apps/web/src/finance/FinanceWorkspace.tsx",
  "apps/web/src/finance/invoice-workflow-command.test.mjs",
  "apps/web/src/finance/invoice-workflow-command.ts",
  "deploy/uat/invoice-workflow-recovery-browser-fixture.tsx",
  "deploy/uat/invoice-workflow-recovery-browser.mjs"
];
assert.deepEqual(git('diff','--no-renames','--name-only',mappedBankIntegrated,invoiceRecoveryStaged,'--',...b4Paths).split('\n').filter(Boolean).sort(),invoiceRecoveryDelta);
const invoiceRecoveryReconciled='8e1ed557662906ae46d290d5d51d0f7e034dfcc5';
assert.equal(git('rev-parse',`${invoiceRecoveryStaged}^{tree}`),git('rev-parse',`${invoiceRecoveryReconciled}^{tree}`));
const invoiceRecoveryRegistration='c086ef439f6a720a6f3043148d21ccf2516ce032';
assert.deepEqual(git('diff','--no-renames','--name-only',invoiceRecoveryReconciled,invoiceRecoveryRegistration,'--',...b4Paths).split('\n').filter(Boolean),['.github/workflows/validate.yml']);
const invoiceRecoveryReviewed='8c566d2d670ea17377d6a945c1b96853b3236d98';
assert.equal(git('diff','--no-renames','--name-only',invoiceRecoveryRegistration,invoiceRecoveryReviewed,'--',...b4Paths),'');

const payrollCostSource='73503b7c08eb7c9acf34e7f025091db13b8f62db';
const bankSeriesSource='f77a7e5650304b52e812d4aaaeeb9ffc28841f5a';
const payrollCostPaths=[
  'apps/api/src/hr/hr-payroll-canonical-source.ts',
  'apps/api/src/hr/hr-payroll-cost-conservation.test.mjs',
  'apps/api/src/hr/hr-payroll-cost-conservation.ts',
  'apps/api/src/hr/hr-payroll-cost-lineage.test.mjs',
  'apps/api/src/hr/hr-payroll-cost-lineage.ts',
  'apps/api/src/hr/hr-payroll-cost-rehearsal.ts',
  'apps/api/src/hr/hr-payroll-cost-selection.test.mjs',
  'apps/api/src/hr/hr-payroll-cost-selection.ts',
  'apps/api/src/hr/hr-payroll-cost-source.test.mjs',
  'apps/api/src/hr/hr-payroll-cost-source.ts',
  'apps/api/src/hr/hr-payroll-period-input.test.mjs',
  'apps/api/src/hr/hr-payroll-period-native-r15.test.mjs',
  'apps/api/src/hr/hr-payroll-readiness-workflow.ts',
];
const bankSeriesPaths=[
  'deploy/uat/bank-disposable-native.test.mjs',
  'deploy/uat/bank-disposable-snapshot.mjs',
  'deploy/uat/bank-statement-continuity.mjs',
  'deploy/uat/bank-statement-continuity.test.mjs',
];
const consolidatedSource='e2d5e95fa8f94c5f2a8b655dc4550353fe15fdd2';
assert.deepEqual(
  git('diff','--no-renames','--name-only',invoiceRecoveryReviewed,consolidatedSource,'--',...b4Paths).split('\n').filter(Boolean).sort(),
  [...payrollCostPaths,...bankSeriesPaths].sort(),
);
for(const [source,paths] of [[payrollCostSource,payrollCostPaths],[bankSeriesSource,bankSeriesPaths]]){
  for(const file of paths){
    assert.equal(git('rev-parse',`${consolidatedSource}:${file}`),git('rev-parse',`${source}:${file}`),file);
  }
}
const consolidatedValidation='4a2bdd8e4164a45ee4f3f7c7922cf4be9cfca5aa';
assert.deepEqual(
  git('diff','--no-renames','--name-only',consolidatedSource,consolidatedValidation,'--',...b4Paths).split('\n').filter(Boolean).sort(),
  ['.github/workflows/validate.yml','deploy/uat/hr-period-exact-synthetic-native-ci.sh'],
);
const payrollBankReviewedCandidate='c3e23809b4d87b2fcf8ac87d1995869e0a30af44';
assert.equal(git('diff','--no-renames','--name-only',consolidatedValidation,payrollBankReviewedCandidate,'--',...b4Paths),'');
const payrollBankIntegrated='47c04315361614bebf3cb1d15cf944ccda59a5a1';
assert.equal(git('rev-parse',`${payrollBankReviewedCandidate}^{tree}`),git('rev-parse',`${payrollBankIntegrated}^{tree}`));
// DEC-053 integration receipt remains an external release admission gate.
const assetPeriodSource='95086c0230d1c0d1e7770e546f5df2fffa5882db';
const assetPeriodPaths=[
  'apps/api/src/accounting/acc06-canonical-read-adapter.ts',
  'apps/api/src/equipment/equipment-asset-register.native.integration.spec.ts',
  'deploy/uat/asset-period-reconciliation.mjs',
  'deploy/uat/asset-period-reconciliation.test.mjs',
];
assert.deepEqual(git('diff','--no-renames','--name-only',payrollBankReviewedCandidate,assetPeriodSource,'--',...b4Paths).split('\n').filter(Boolean).sort(),assetPeriodPaths);
const assetPeriodValidation='f08cfa14706356e71bdf203130d3d7f6f6d733dc';
assert.deepEqual(git('diff','--no-renames','--name-only',assetPeriodSource,assetPeriodValidation,'--',...b4Paths).split('\n').filter(Boolean).sort(),['.github/workflows/validate.yml','deploy/uat/acc06-asset-period-native-ci.sh']);
const taxEvidenceSource='ca5212214dd211b314b1c2abe750092ab6154b59';
const taxEvidencePaths=[
  'apps/api/src/accounting/acc05-synthetic-tax-source.ts',
  'deploy/uat/tax-evidence.mjs',
  'deploy/uat/tax-evidence.test.mjs',
];
assert.deepEqual(git('diff','--no-renames','--name-only',payrollBankReviewedCandidate,taxEvidenceSource,'--',...b4Paths).split('\n').filter(Boolean).sort(),taxEvidencePaths);
const accountingConsolidated='3e8848e2ddf34c54eef2c3749ba1aaf6df2c0332';
assert.deepEqual(git('diff','--no-renames','--name-only',payrollBankIntegrated,accountingConsolidated,'--',...b4Paths).split('\n').filter(Boolean).sort(),[...assetPeriodPaths,...taxEvidencePaths,'.github/workflows/validate.yml','deploy/uat/acc06-asset-period-native-ci.sh'].sort());
for(const [source,paths] of [[assetPeriodValidation,[...assetPeriodPaths,'deploy/uat/acc06-asset-period-native-ci.sh']],[taxEvidenceSource,taxEvidencePaths]]){
  for(const file of paths)assert.equal(git('rev-parse',`${accountingConsolidated}:${file}`),git('rev-parse',`${source}:${file}`),file);
}
assert.equal(git('rev-parse',`${accountingConsolidated}:.github/workflows/validate.yml`),git('rev-parse',`${assetPeriodValidation}:.github/workflows/validate.yml`));
// Allow only the exact new focused test invocation in this registered workflow.
const priorWorkflow=git('show',accountingConsolidated+':.github/workflows/validate.yml')+'\n';
const workflowAnchor='          bash deploy/uat/acc06-asset-period-native-ci.sh\n';
assert.equal(priorWorkflow.split(workflowAnchor).length,2);
const accountingRegistration='216b2c72a2db72a66ff40d68dfa1cc3d06e7cd67';
assert.equal(git('show',accountingRegistration+':.github/workflows/validate.yml')+'\n',priorWorkflow.replace(workflowAnchor,workflowAnchor+'          NODE_ENV=test node --test deploy/uat/tax-evidence.test.mjs\n'));
assert.deepEqual(git('diff','--no-renames','--name-only',accountingConsolidated,accountingRegistration,'--',...b4Paths).split('\n').filter(Boolean),['.github/workflows/validate.yml']);
const taxBindingSource='1d2bc660a97bdee8823b6293d48e537d388f6bfb';
const taxBindingPaths=['deploy/uat/tax-source-binding.mjs','deploy/uat/tax-source-binding.test.mjs'];
assert.deepEqual(git('diff','--no-renames','--name-only',accountingRegistration,taxBindingSource,'--',...b4Paths).split('\n').filter(Boolean).sort(),taxBindingPaths);
const taxBindingPriorWorkflow=git('show',taxBindingSource+':.github/workflows/validate.yml')+'\n';
const taxBindingAnchor='          NODE_ENV=test node --test deploy/uat/tax-evidence.test.mjs\n';
assert.equal(taxBindingPriorWorkflow.split(taxBindingAnchor).length,2);
const xp04GuardPredecessor='d7eeed7da503e7e57daaa00f6038ef11656dfeb8';
const xp04PriorWorkflow=git('show',xp04GuardPredecessor+':.github/workflows/validate.yml')+'\n';
const xp04GuardAnchor='          NODE_ENV=test node --test deploy/uat/tax-source-binding.test.mjs\n';
assert.equal(xp04PriorWorkflow,taxBindingPriorWorkflow.replace(taxBindingAnchor,taxBindingAnchor+xp04GuardAnchor));
assert.equal(xp04PriorWorkflow.split(xp04GuardAnchor).length,2);
const xp04MigratedPredecessor='33f86165572416884e1843878e0c4e810206ae53';
const xp04GuardWorkflow=git('show',xp04MigratedPredecessor+':.github/workflows/validate.yml')+'\n';
assert.equal(xp04GuardWorkflow,xp04PriorWorkflow.replace(xp04GuardAnchor,xp04GuardAnchor+'          node --test deploy/uat/xp-budget-writer-guard.test.mjs\n          node deploy/uat/xp-budget-writer-guard-native.mjs --engine docker\n'));
const xp04MigratedAnchor='          node deploy/uat/xp-budget-writer-guard-native.mjs --engine docker\n';
assert.equal(xp04GuardWorkflow.split(xp04MigratedAnchor).length,2);
const xp04RegisteredWorkflow=xp04GuardWorkflow.replace(xp04MigratedAnchor,xp04MigratedAnchor+'          node --test deploy/uat/xp-budget-writer-discovery.test.mjs\n          bash deploy/uat/xp-budget-migrated-native-ci.sh\n');
const pnlRegistrationAnchor="          node --test deploy/uat/acc-expansion-r7-canonical-read.test.mjs\n";
assert.equal(xp04RegisteredWorkflow.split(pnlRegistrationAnchor).length,2);
// #382 moves the eight unchanged rehearsals to their own jobs. Undo exactly that
// move; everything else in the workflow must still match the reviewed text.
const isolatedWorkflow=readFileSync('.github/workflows/validate.yml','utf8');
const cut=(text,from,to)=>{
  assert.equal(text.split(from).length,2,from);
  const start=text.indexOf(from),end=text.indexOf(to,start);
  assert.ok(end>start,to);
  return text.slice(0,start)+text.slice(end);
};
const recoveryDatabaseStep='      - name: Prepare a fresh CI database for authenticated recovery\n';
const singleJobWorkflow=cut(cut(isolatedWorkflow,'  # A changing draft fails here,','  validate:\n'),
  '      - name: Require eight successful isolated historical rehearsals\n','      - name: Inventory and audit Markdown')
  .replace('needs: [integration-plan, integration-check, rehearse]','needs: [integration-plan, integration-check]')
  .replace(recoveryDatabaseStep,`      - name: Rehearse all eight historical predecessors in two isolated lanes
        env:
          RC_NON_PRODUCTION_CONFIRMED: 'YES'
          RC_ENVIRONMENT: ci
          RC_POSTGRES_TOOL_MODE: docker
          RC_BASE_DATABASE_URL: \${{ env.DATABASE_URL }}
          RC_POSTGRES_SERVICE_ID: \${{ job.services.postgres.id }}
        run: node deploy/release-candidate/ci-parallel-rehearsals.mjs
`+recoveryDatabaseStep);
assert.equal(singleJobWorkflow,xp04RegisteredWorkflow.replace(pnlRegistrationAnchor,pnlRegistrationAnchor+"          node --test apps/api/src/accounting/acc08-profit-loss-movements.test.mjs\n          NODE_ENV=test node --test --test-concurrency=1 apps/api/dist/accounting/acc01-http.integration.spec.js\n          node --test apps/web/src/role-ui/acc08-profit-loss-csv.test.mjs\n          node deploy/uat/acc08-movement-browser.mjs\n")
  // Exactly these added lines run the existing smoke and data intake suites (#414).
  .replace('          node deploy/uat/invoice-workflow-recovery-browser.mjs\n','          node deploy/uat/invoice-workflow-recovery-browser.mjs\n          # Existing suites that no workflow ran. The smoke files share a temp-directory census, so run them serially.\n          node --test --test-concurrency=1 deploy/infra/r10-smoke-rehearsal.test.mjs deploy/infra/r11-smoke-integration.test.mjs deploy/infra/r12-production-smoke.test.mjs deploy/infra/r13-backend-smoke.test.mjs\n          node --test deploy/uat/data-master-intake.test.mjs deploy/uat/data-master-staged-plan.test.mjs deploy/uat/data-onboarding-authority-reconcile.test.mjs deploy/uat/data-onboarding-owned-readback.test.mjs deploy/uat/data-onboarding-integrated-readback.test.mjs\n')
  // #469: exactly one added line runs the operational Accounting tests.
  .replace('          node --test apps/api/src/accounting/acc08-profit-loss-movements.test.mjs\n','          node --test apps/api/src/accounting/acc08-profit-loss-movements.test.mjs\n          node --test apps/api/src/accounting/operational-accounting-http-contract.test.mjs apps/api/src/accounting/operational-close-review.test.mjs apps/api/src/accounting/operational-financial-review.test.mjs apps/api/src/accounting/operational-invoice-census.test.mjs apps/api/src/accounting/operational-invoice-vat.test.mjs\n')
  // GHSA-jg5c-8mvg-5wph: exactly the two pnpm setup pins move to the patched release.
  .replaceAll('          version: 12.6.0\n','          version: 12.10.1\n')
  // The same advisory affects the action's bundled bootstrap: v6.1.0 runs pnpm 12.3.4, v6.1.1 runs 12.17.0.
  .replaceAll('ea17c68df8912ef543352723c149a84f56e3d413 # v6.1.0','73e46992e05b19abd31f2f3c20e0e7370d762115 # v6.1.1')
  // #468: exactly one added line runs the HR registration journeys after the HR1-A browser test.
  .replace('          node deploy/uat/hr1a-employee-browser.mjs\n','          node deploy/uat/hr1a-employee-browser.mjs\n          node deploy/uat/hr-round4-registration-browser.mjs\n')
  .replaceAll('ea17c68df8912ef543352723c149a84f56e3d413','73e46992e05b19abd31f2f3c20e0e7370d762115'));
const taxBindingRegistration='d63ba448aedf3a555d286b7f2fe745dbc6a1744f';
assert.deepEqual(git('diff','--no-renames','--name-only',taxBindingSource,taxBindingRegistration,'--',...b4Paths).split('\n').filter(Boolean),['.github/workflows/validate.yml']);
const taxNativeFinanceFixture='c529714163c75c760978600d81d920e9a000640f';
assert.deepEqual(git('diff','--no-renames','--name-only',taxBindingRegistration,taxNativeFinanceFixture,'--',...b4Paths).split('\n').filter(Boolean),['apps/api/src/finance/finance.integration.spec.ts']);
assert.equal(git('rev-parse',taxNativeFinanceFixture+':apps/api/src/finance/finance.integration.spec.ts'),'b05124c45f1dd185f61b1f510bbb4e34fc03e9d1');
const taxAssetCandidate='8ed0cd9c7cf28887cd1450b3cb7af40448d03640';
assert.equal(git('diff','--no-renames','--name-only',taxNativeFinanceFixture,taxAssetCandidate,'--',...b4Paths),'');

const payrollInvoiceSuccessor = '58ebfa22b2fe330d1926e4a7d0ab68423c9d086a';
const successorBlobs = {
  'apps/api/src/accounting/acc05-synthetic-tax-source.ts': 'c05614d041ab64e1a037887790072f5625343f6d',
  'apps/api/src/equipment/equipment-asset-register.native.integration.spec.ts': '72d144111f9548708893977e53c33b03b97218fc',
  'apps/api/src/finance/finance.integration.spec.ts': '47682d47ea376164451a95e6dbf75c12e1f72810',
  'apps/api/src/hr/hr-payroll-cost-lineage.test.mjs': 'b5eec2905134caceaa9de5e3ce6d01f066435a15',
  'apps/api/src/hr/hr-payroll-cost-lineage.ts': 'd092f028c23dd38401f2b323fef385635d4b872b',
  'apps/api/src/hr/hr-payroll-cost-rehearsal.ts': 'f03c6f520bd7b98d564c9969cd9be7a88540eb2a',
  'apps/api/src/hr/hr-payroll-draft-inputs.ts': '1adde913aa16c93e431e469aa3ad95bafd982780',
  'apps/api/src/hr/hr-payroll-period-input.test.mjs': '736b98f9394f5fc0b035db761de6f11fe1d85daf',
  'apps/api/src/inventory/material-plan.integration.spec.ts': 'fff4e0a2b295825d9b71cc4e4e663ddce6a7b4ec',
  'apps/web/src/AdminConsole.tsx': '187058fc2824e93bc605b4cc3b04e9abef86cf01',
  'apps/web/src/api/finance.ts': '18a0e82aaaccb9c5194aedf63f50474d31328078',
  'apps/web/src/finance/ClientFinanceWorkspace.tsx': 'ed43faf0b71cab5aee5f66c233d9a00bc6ea0ec4',
  'apps/web/src/finance/client-invoice-create.ts': '58b5158df99f76bcb584c14e704ade55a032c75f',
  'deploy/uat/asset-period-reconciliation.mjs': 'cfcdd369a6a36f7f4dc89716ad78dcaffae02d18',
  'deploy/uat/asset-period-reconciliation.test.mjs': '4a04cfe8a00f99869c703db1dcb5cd76dab8ac40',
  'deploy/uat/invoice-workflow-recovery-browser-fixture.tsx': 'c875c7936985117e5f7f48fb21dab23bc3a3eb3e',
  'deploy/uat/invoice-workflow-recovery-browser.mjs': '7cedf55d0fd8bf7afbe492aff72613a7fb4d3b92',
};
assert.deepEqual(
  git('diff','--no-renames','--name-only',taxAssetCandidate,payrollInvoiceSuccessor,'--',...b4Paths).split('\n').filter(Boolean).sort(),
  Object.keys(successorBlobs).sort(),
);
for (const [file, blob] of Object.entries(successorBlobs)) {
  assert.equal(git('rev-parse', `${payrollInvoiceSuccessor}:${file}`), blob, file);
}

const successorReviewBlobs = {
  // INF02/04 synthetic encrypted-copy recovery rehearsal (#414).
  'deploy/recovery/synthetic-encrypted-restore-readiness.mjs': '130671f92e66a003d5f05bb867d6029e3db0face',
  'deploy/recovery/synthetic-encrypted-restore-readiness.test.mjs': '2cef10f92297a7125bd2ddd892773b06a4cbbf3f',
  // HR-01 registration/directory usability and role home shortcuts (#414).
  'apps/web/src/hr/HrCreateEmployee.tsx': '0bcd3e913d799062fca351114d397e2d96d7867b',
  'apps/web/src/hr/HrEmploymentRevision.tsx': '9c18e5c4dc9e73dcc57cfdaf110e3973c5555e5e',
  'apps/web/src/hr/HrWorkspace.tsx': '0a862112e3ef3c890fa2f4282fdfdc613815a3da',
  'apps/web/src/hr/hr-registration-lock.test.mjs': 'b08ed3890c8f90553a7252f9bdff940681d9ee40',
  'apps/web/src/hr/hr-registration-lock.ts': '243ee8d5f97da0583b11d107e559fa5e03e5fd89',
  'apps/web/src/hr/hr-employee-registration-validation.test.mjs': '8f3173a03238ee6cc8b990430fb49919cf8a472f',
  'apps/web/src/hr/hr-employee-registration.test.mjs': '9977baad2f76b28508ba089e107366703cfc9639',
  'apps/web/src/hr/hr-employee-registration.ts': 'effb3d9aa3edafba8bd15dc217555baf5cdfb17a',
  'apps/web/src/hr/hr-employment-revision-draft.test.mjs': 'bada64d45fb4d9b6303fee31235f157b73d431c3',
  'apps/web/src/hr/hr-employment-revision-draft.ts': '262aed4488369eb323f8800a79e03d83ac2c01c4',
  'apps/web/src/hr/hr-ui-policy.ts': 'd13592255e78ee38b8080b732442688e6628293b',
  'apps/web/src/role-ui/RoleWorkspaceShell.tsx': '709e15b929be27668a30d279460d0f8a85e64d45',
  'apps/web/src/role-ui/hr-workspace-policy.test.mjs': 'd929e5a0819d752a7ba770730a79c8692fbcf0d2',
  'apps/web/src/role-ui/role-workspace-i18n.ts': '49b1de6e0cb94008a8b98d323e6b21b171d7b2c0',
  'apps/web/src/role-ui/role-workspace-shell.test.mjs': '2bb37ed7a0d4b069e31437f8f2afed471fb824c3',
  'deploy/uat/hr-round4-registration-browser-fixture.tsx': '81bffe6c5a7a0d80a02cce05d074c01a9d03b46e',
  'deploy/uat/hr-round4-registration-browser.mjs': '486152114a9ae9b05e68e3c7b4e34a3126799b65',
  'apps/web/src/role-ui/acc08-close-source-regression.test.mjs': '89b708214bb6dd70546e0a149a14918bd2947832',
  'apps/web/src/accounting/acc08-close-source.ts': '5b869ac8bb9409bfa49b2dcb61b0f2ab6481247b',
  'apps/web/src/accounting/acc08-close-source-r11.test.mjs': '0754bcbb93ba75f37466ad921c89fc73738818cb',
  '.github/workflows/validate.yml': '3da16533ba76ddd5e38975b24059fcc4894bb113',
  'apps/api/package.json': '6f97f2460f13be2a6a449704950bf35a5be84947',
  'apps/api/prisma/migrations/20261217220000_hr_monthly_allowance_source/migration.sql': '35cbec6bcd7e96734ddbd79c8ea8bbb5e6d5e1b7',
  'apps/api/prisma/schema.prisma': 'd92338bb0ed25f522799d782836b59947faa6e77',
  'apps/api/src/accounting/acc01-http.integration.spec.ts': 'f7e4388f6eff1c7f84c57a70344fc6bd4dacfe89',
  'apps/api/src/accounting/acc01-synthetic.controller.ts': '449b0a4df12ef74c58d81358fbe5b8ef2c4484a0',
  'apps/api/src/accounting/acc05-payment-allocation-pin.test.mjs': 'c8ab83b6d22aa4c1a9b33f10c48a3bbc723dde61',
  'apps/api/src/accounting/acc05-payment-allocation-pin.ts': '8dd579141adb6d594e63954aabdb8fdda3f58727',
  'apps/api/src/accounting/acc05-synthetic-tax-source.ts': 'c2c0632865947cd6c33219170219e75808e2d7a1',
  'apps/api/src/accounting/acc06-canonical-read-adapter.ts': '43434f59d9b580d179a8b69f70162352824500ef',
  'apps/api/src/accounting/acc06-fenced-draft.ts': 'e08f3841e949e1513100dffffe00d1e226ab1c10',
  'apps/api/src/accounting/acc08-profit-loss-movements.test.mjs': '3636066b00b01082729a5e097397dc05d384084c',
  'apps/api/src/accounting/ledger-contract.ts': '755b8d874694f67bf13b29c9258d7c1d1261da13',
  'apps/api/src/accounting/reviewed-journal-draft-command.test.mjs': 'a352e20146758fa08232efde7c9201f74d0ff1ff',
  'apps/api/src/accounting/reviewed-journal-draft-command.ts': 'de6fce272c80e293509bdc71f85005ca1c9411a7',
  'apps/api/src/accounting/reviewed-journal-draft-correction.test.mjs': '8ee1125ebe13333a0c20653d55fd521716ec0be9',
  'apps/api/src/accounting/reviewed-journal-draft-correction.ts': 'ba61f248321849c8fcbe2df3df68e883b5379fec',
  'apps/api/src/accounting/reviewed-journal-draft-save.ts': 'ca561d6c44c169ae66f3e0d4f78e03a5bcaa4970',
  'apps/api/src/accounting/settlement-batch-command.ts': 'a0339ca31b21ceb19601bdd7bcdf7dcccf80f6c3',
  'apps/api/src/accounting/settlement-draft-preview.test.mjs': '7f6e46911a42a65b2d0b5a5fe50f9693180d7d57',
  'apps/api/src/accounting/settlement-draft-preview.ts': 'dfb196e65d53886346ab3082e0b56e2d5a692908',
  'apps/api/src/accounting/settlement-draft-reader.ts': '0e25a0d6a63701ad56fe9f985ad0b37d2d7a3bad',
  'apps/api/src/accounting/settlement-ledger-boundary.test.mjs': 'b30d3f0de22fc901be46041774df399d7655a225',
  'apps/api/src/accounting/settlement-ledger-boundary.ts': '33efc0a741c601a87ecb0f3ba851d4e66f6193c5',
  'apps/api/src/accounting/synthetic-ledger.service.ts': '8dde80a1c5f09c6cfaa18ed6dd49cb38e691e9ef',
  'apps/api/src/budget/budget.service.ts': 'ba6e8d2db4860e90336b6629142dc8fa2f6ed4fb',
  'apps/api/src/cost-control/cost-control.service.ts': '9bb097aa604f534b19520d34a9305d6f09ec515f',
  'apps/api/src/equipment/equipment-asset-register.native.integration.spec.ts': 'f83ce52b08743206f53b1229c5d9aec847687f22',
  'apps/api/src/finance/client-invoice.controller.ts': '9e845dc2ee5707925a4ef344de4e8a6f28f15b5c',
  'apps/api/src/finance/client-invoice.service.ts': 'a093dceb05fa6ab07fa1a6ec37f483f6a33ed8ef',
  'apps/api/src/finance/finance.integration.spec.ts': '065547680a5a57ce92f89bd1b090acc380ec982e',
  'apps/api/src/finance/finance.service.ts': 'dc7d1937f0a46f7f36feeea75d775c151344b89d',
  'apps/api/src/finance/payment.service.ts': 'f53ebd73bec0ba6beaf7edfecb6433e869ae1bcb',
  'apps/api/src/hr/hr-payroll-allowance-authoring.ts': '2b0be269e4f13a8de6645db412b800609e8a4a88',
  'apps/api/src/hr/hr-payroll-attendance-input.ts': 'fc854eaf58e823cbbc08d4f6057dd6002b8f88cb',
  'apps/api/src/hr/hr-payroll-canonical-source.ts': '74f2e4fba6e6e354da017af5d48747177ed215b7',
  'apps/api/src/hr/hr-payroll-confirmed-monthly-allowances.test.mjs': 'ad4c845a21a414cf31caeee1091cde54cf414258',
  'apps/api/src/hr/hr-payroll-confirmed-monthly-allowances.ts': '14a3630abdbead0ff22a12a3e48f764d419b993c',
  'apps/api/src/hr/hr-payroll-cost-rehearsal.ts': 'aee675777312bf8a91579b7fbe5a01c7cc19cc8e',
  'apps/api/src/hr/hr-payroll-draft-inputs.ts': 'c10670d8d9b74fa84b6dd615cb7ff8cefa2fa1af',
  'apps/api/src/hr/hr-payroll-ledger-review-source.ts': '40b81532b28ce844635b5aadcf573ef32fdc7ac0',
  'apps/api/src/hr/hr-payroll-monthly-allowance-source.ts': 'af2d3e09c04d4e4cb7ccb890606cef5c7b7d24d3',
  'apps/api/src/hr/hr-payroll-period-input.test.mjs': '9e556e3429916f447718eaf9e7563bd782618a38',
  'apps/api/src/hr/hr-payroll-period-native-r15.test.mjs': '2273c9b409b5f043420bc5e7b60f00d59a9ef887',
  'apps/api/src/hr/hr-payroll-readiness-workflow.ts': 'efb8c345019dddc964ba89a9bbc78b44e143711c',
  'apps/api/src/hr/hr-private-crypto.ts': '345d401bc160f42c751ffd994620d3855c8bb3a9',
  'apps/api/src/procurement/purchase-order-cancellation-case.service.ts': 'addfc5c441f96bbee3e2a1d864698b4893b200eb',
  'apps/api/src/procurement/purchase-order.service.ts': '81fde935d78bf3789a99683a61f08e5ccabedcb0',
  'apps/api/src/procurement/xp-budget-consolidated-scope.test.mjs': '4efcfc77c51fefb9c96a01c368642a9c28fcd717',
  'apps/api/src/procurement/xp-budget-consolidated-scope.ts': '64f350cb00a6419aac7fa1b6e226f9cdb7695efd',
  'apps/api/src/procurement/xp-budget-consumption-lock.ts': '7bf0a3528e8a660e4e9bead3dea300e128f039fd',
  'apps/api/src/procurement/xp-budget-d02-reservation.test.mjs': '677ff63debc0e3f7bad19dbc0bdb8ec7ada5dfae',
  'apps/api/src/procurement/xp-budget-d02-reservation.ts': '770e4e0b0374bfbf121f98a26a13916bbc64b11b',
  'apps/api/src/procurement/xp-budget-decision-transition.test.mjs': 'dc3cfdce5faeae9a157b72d33b61cae81340a152',
  'apps/api/src/procurement/xp-budget-decision-transition.ts': 'ac0ba6683e460c479b5a14a337333c111fe700db',
  'apps/api/src/procurement/xp-budget-held-submission.ts': '25cff22fb6c6037565a3636a89311a18e82516bb',
  'apps/api/src/procurement/xp-budget-project-closure.ts': '4487dcd16520844e21be96c9d11e3438626a341c',
  'apps/api/src/procurement/xp-budget-protected-preflight.test.mjs': 'ea443a099e809cca03ffab93ecb9d4818e312e22',
  'apps/api/src/procurement/xp-budget-protected-preflight.ts': '337b18e970f4a6cd38c1d74170624928fce50981',
  'apps/api/src/procurement/xp-budget-revision-evidence.ts': '0f431301d108eb1cf426329acd08b2d2d125b164',
  'apps/api/src/procurement/xp-budget-subcontract-exposure.ts': '999ba513350a847a6b8c7988c1f8333f7f57cf90',
  'apps/api/src/procurement/xp-budget-terminal-reservation.test.mjs': '50eec24e4d9ae34a17e8cf281e96be5d19e5df2f',
  'apps/api/src/procurement/xp-budget-terminal-reservation.ts': 'e107e9c108f45110ac3fed2c45c7b341d3693468',
  'apps/api/src/procurement/xp-budget-writer-boundary.ts': '8ed7d1edc513224f7b00ff03d0647f630bcf634c',
  'apps/api/src/procurement/xp-budget-writer-cas-drift.test.mjs': '66955cc5ca5dabecdc9ef4c18a6a71e86024a240',
  'apps/api/src/procurement/xp-budget-writer-fence-contract.ts': 'dc0617559482d7d3972bb5423a3c2c54478f2322',
  'apps/api/src/procurement/xp-budget-writer-scope.ts': 'c23a49e45b17f0e9c275b08f769ecc40ca7b2eb9',
  'apps/api/src/procurement/xp-po-lifecycle.ts': 'ec1cc0ca18fc447063c492f48b6f53fefb9fc368',
  'apps/api/src/subcontracts/subcontracts-certification.service.ts': 'ae18b11720394a1962806cdbaf1dca2add707bb3',
  'apps/web/src/api/finance.ts': '06374b5c4620673a90ca67eb42bee7fd2bdafb09',
  'apps/web/src/finance/ClientFinanceWorkspace.tsx': '1e12e259fce939057938708b4e9bf8cc110fb990',
  'deploy/release-candidate/ci-parallel-rehearsals.mjs': '6b97634b7322c145f9a31fbd9c1c01b2156ba30a',
  'deploy/release-candidate/equipment-successor-preflight.test.mjs': '8776d236b78d45fa6fbf4b646e1d369b3ca8ed7a',
  'deploy/release-candidate/fm02-legacy-preflight.test.mjs': 'bf2b3b63c232a90e785f28d6aac3909b1cc552b4',
  'deploy/release-candidate/fm02-workflow-evidence-preflight.test.mjs': '8fd3b7a3f81f60a9d4d46692da9abf2917067a3a',
  'deploy/release-candidate/historical-schema-test-projection.mjs': 'aed91034aa8f625fde0d32396640826540c34103',
  'deploy/release-candidate/historical-snapshot.mjs': 'f09659f2588c3d3a35c46287ee01e6fdc22bee83',
  'deploy/release-candidate/hr-allowance-classification.test.mjs': 'a76f3bb8fd31e3578fec4ea009472bf197cf87f7',
  'deploy/release-candidate/hr-allowance-historical.mjs': '7b8e7923c25ac7e76b3a0baf8170f28729a2761f',
  'deploy/release-candidate/hr-allowance-historical.test.mjs': '21516eb1f94374c86c7ccee9c9165afebeacf351',
  'deploy/release-candidate/hr-allowance-release-contract.mjs': 'a5f0bc7cfd1709e1833adc7d96498c7df7dd399a',
  'deploy/release-candidate/hr-allowance-release-contract.test.mjs': 'df2fe5d50b606017446434d0159a80206e376b91',
  'deploy/release-candidate/hr-upgrade.mjs': 'e5a2e9977b14462cbada80eab6c37c582391c016',
  'deploy/release-candidate/legacy-fixture.mjs': 'a75ef6c34dc731be8f18a7b521c52b13a5ffbbba',
  'deploy/release-candidate/receiving-predecessor.mjs': '4ba9b5d834cede3811669fe8bd2f8123f1d2ccd9',
  'deploy/release-candidate/rehearse-migration.sh': '4109292972c42699dba531de8f3b20b44e9c7e77',
  'deploy/release-candidate/schema-contract.mjs': '8a9d7832946d8afc7ffb583668e618697de1889e',
  'deploy/release-candidate/settlement-batch-command.test.mjs': '97e915b1fbcda539b1c89f5d591de915b10b0174',
  'deploy/release-candidate/site-issue-predecessor.mjs': 'f138fba0f3c45ec6cfe3544a4e7e4bc4468dde48',
  'deploy/release-candidate/ss16-release-contract.mjs': 'dd5d2bae3f99cf84f3131375fa1613322dd5c4f3',
  'deploy/release-candidate/ss16-release-contract.test.mjs': '02c7f57e3af0356e837883662ce8926636fa421b',
  'deploy/release-candidate/successor-release-preflight.mjs': '0c9e4c8cce7b923ea7542a2c21ba3d7f4331f2ba',
  'deploy/release-candidate/verify-evidence.mjs': '7c12d5468adf10031a49d2695c86948657e17d75',
  'deploy/release-candidate/xp-billing-release-contract.mjs': '49e49aa360904e9f1271e80d18545c12ddb49017',
  'deploy/release-candidate/xp-billing-release-contract.test.mjs': '3c94b6187d10174e63c61f8f11c24de003bb9111',
  'deploy/uat/acc03-billing-r15-callsite-native.test.mjs': 'c88cb99fa28a3259d34cd5b20eeb64ded83399b5',
  'deploy/uat/acc06-asset-period-native-ci.sh': 'bece7a01c4c350a0675eeffd4b1aac28dd39a0a9',
  'deploy/uat/asset-period-reconciliation.mjs': 'dc8d8f83fd7da34b236a8fda93025af3936b6479',
  'deploy/uat/asset-period-reconciliation.test.mjs': '9c8f80e675cdde3e7812119ba9046b8ad531caf8',
  'deploy/uat/hr-allowance-upgrade-evidence.mjs': 'c8297893dc23332a8772bf11f0f6ede7b3cf6496',
  'deploy/uat/hr-allowance-upgrade-evidence.test.mjs': '17a66b44a45081c9bd6679ff04a214a8df151b80',
  'deploy/uat/hr-period-exact-synthetic-native-ci.sh': '98aa160e31242506fc1793a3d6cab59c01c359c0',
  'deploy/uat/invoice-workflow-recovery-browser-fixture.tsx': '5e1af412354d7463c77a80b9a626e0e95accb0e5',
  'deploy/uat/invoice-workflow-recovery-browser.mjs': '6beac8be7a6cf4e11e8f447af928f7c9d1a14afe',
  'deploy/uat/tax-evidence.mjs': '272666425697ab3172fc31e824be4155e010b54d',
  'deploy/uat/tax-source-binding.mjs': 'abd8b3e215c8ea69f784c703a289279b5a29c651',
  'deploy/uat/tax-source-binding.test.mjs': '75a0041edc4b621275ec0b2821df1ce739f069cc',
  'deploy/uat/xp-budget-certification-decision-fixture.sql': '62b1c2a2b59f9dc93f8f9cc73f93619fca8c5d49',
  'deploy/uat/xp-budget-certification-fixture.sql': '6a6425badef3b62477fa7bde3857d1e15eea05f4',
  'deploy/uat/xp-budget-consolidated-stage-fixture.sql': '3e2dab64529929f235b8811ecbcf362e03f57422',
  'deploy/uat/xp-budget-consolidated-submit-fixture.sql': '0e3265ef4ed6abdbe1ce62a4f29ff8b4594cf926',
  'deploy/uat/xp-budget-migrated-executor.sql': 'c2522757de4b779d2f9bb5655d572e3a6f47c8c9',
  'deploy/uat/xp-budget-migrated-native-ci.sh': '256f4ece4e8834ab0e500e7e3889816a8787a0ec',
  'deploy/uat/xp-budget-migrated-native.mjs': '29dfcba55bff149a88df3c9785420f51b49c044f',
  'deploy/uat/xp-budget-revision-fixture.sql': '2e11c8b7e9341d6a91b33f4c90c7b5ed48200f49',
  'deploy/uat/xp-budget-targeted-sql-discovery-receipt.json': '2a2ad0d2556d5e86e99d621e9ecb37b4872bfa4b',
  'deploy/uat/xp-budget-writer-discovery-api-receipt.json': 'f1ec8c629660a7c4566092bb09a94c7c77ee90d9',
  'deploy/uat/xp-budget-writer-discovery.mjs': 'b91d9422c2c3692b43b6ed7109a9466e4b719e7a',
  'deploy/uat/xp-budget-writer-discovery.test.mjs': '2cba63e8d84c56cac0d3ba2de3b450c4bd98140c',
  'deploy/uat/xp-budget-writer-guard-candidate.sql': '35715855f88fcfcc78c3cfc3926696bfab441939',
  'deploy/uat/xp-budget-writer-guard-fixtures.mjs': '52d3e3a361782229fe8bac78fc793fb7946db201',
  'deploy/uat/xp-budget-writer-guard-native.mjs': '0841d2007c287310fd05f1ceae7a264e1d32c95c',
  'deploy/uat/xp-budget-writer-guard.test.mjs': '1ae0b8e7f9a78abc39807b8b5c25ce52e2ce53a6',
  'deploy/uat/xp-budget-writer-inventory.json': '00207e2a0ac9d4218810494126e1e25e8779beaf',
  'deploy/uat/xp-budget-writer-inventory.test.mjs': '711e63b0549a6bae58d8903b0298ba405c3f940d',
  'deploy/uat/xp-budget-writer-queue.json': '96e9ed5687825951a25900a4407c1fd2ea087922',
  'deploy/uat/xp-budget-writer-reconcile.mjs': 'cccc2d37791fde299641e118cd68109b50c86515',
  'deploy/uat/xp-budget-writer-reconcile.test.mjs': '1eea83d2f93fd82cac0113c02f25e8e359562f53',
  'apps/api/src/procurement/xp-budget-consolidated-cancellation.ts': '9e44d34593ffd1515da07658f981d14ed5655b43',
  'apps/api/src/procurement/xp-po-cancellation.ts': 'd9730b087b4712a8fc5f3838e214865d7de3e07d',
  'apps/web/src/accounting/Acc01SyntheticPanel.tsx': '459ca48d16d38bee74ac049cd5a33db7de451044',
  'apps/web/src/accounting/acc01-api.ts': 'ca6c354ab520ad181dce5a23d26ca22ce4290fde',
  'apps/web/src/accounting/acc01-i18n.ts': 'eadcb3164c4e9e0938afec0980f99b8cbbdf29b5',
  'apps/web/src/accounting/acc08-profit-loss-csv.d.mts': '896299ce633a1a362f79f43b7771da014ef777e3',
  'apps/web/src/accounting/acc08-profit-loss-csv.mjs': '74b7ae612bcaf9a650814b9c323758169bf11697',
  'apps/web/src/role-ui/acc08-profit-loss-csv.test.mjs': '698703d0abcb017b18a299997864b80aff9c722e',
  'deploy/uat/acc08-movement-browser-fixture.tsx': '7807c1f6c28dc0621b9489a22cfcd55d7e4bce11',
  'deploy/uat/acc08-movement-browser.mjs': '6bf1d4d0763242f285ff632e52c65c7a4ec7ef9d',
  'apps/api/src/procurement/xp-budget-retained-allocation.test.mjs': '8d690fcb38c91e8c469e565a1c8f3ed10d56b7ec',
  'apps/api/src/procurement/xp-budget-retained-allocation.ts': '88635df708122bff911c45783919f80d4c368daa',
  'apps/api/src/finance/allocated-payment-draft.test.mjs': '1dafe8f403b496abb1a31d676bf2339697e34497',
  'apps/api/src/finance/allocated-payment-draft.ts': 'b63b8e5773b1fb826213700b910af83075fc8a3c',
  'apps/api/src/finance/payment.controller.ts': '8b4ee393ef00fdc8a0a34d025a64d48cb7b8d8b7',
  'apps/web/src/finance/PaymentFinanceWorkspace.tsx': 'd5186420d37ff5a7222ae55a2638c449ad7738f2',
  'apps/web/src/finance/payment-create-custody-r14.test.mjs': 'e5916313f4f84d4d345e362e22e4cf18e47a8533',
  'apps/web/src/finance/payment-create-custody.ts': '183f9543fc60b87024b7ef45690ff491034bc046',
  'apps/web/src/finance/payment-split-draft.test.mjs': '6f7f440c04680c78be0077accd9c0646eb3442f9',
  'apps/web/src/finance/payment-split-draft.ts': 'bb789598b5e9e150320d8c5edd45b90df485e5b1',
  'apps/web/src/role-ui/payment-split-draft-regression.test.mjs': 'cce4c8f439a5e28ac500a027ec994b8805d0952a',
  'deploy/uat/payment-r15-create-browser.mjs': '7db5311c869fa2250e87d2ccda778c00e39128d6',
  'deploy/uat/acc-expansion-r15-native.mjs': '015d265d7d5a4f95f8fa258918bec974c43794fd',
  'apps/api/src/accounting/operational-gl-policy.test.mjs': '22498016a125e5de7ee4513a386b969654d154b4',
  'apps/api/src/accounting/operational-gl-policy.ts': '18076aeb7bd40abd66133c6eb0789fb75b17eb4b',
  'apps/api/src/accounting/operational-gl-posting.service.ts': '0730ab1929ef0439c66cd4e4fc3a66576428ec64',
  'apps/web/src/role-ui/operational-gl-regression.test.mjs': 'a78421b7e9b3e150b43ad52dd7428a3742df6019',
  'apps/api/prisma/migrations/20261222090000_gl_operational_rule_writer/migration.sql': 'ebe4ba68422570740a207a4972da7a0d5ae48f6b',
  'apps/api/src/accounting/operational-gl-persistence.ts': '4df8fbb6bf34110f609cc62c92d3474441008904',
  'apps/api/prisma/migrations/20261222091000_gl_operational_trigger_search_path/migration.sql': 'eafc8c926a016d9e6934568c9f6f44ec6d1e4762',
  'apps/api/prisma/migrations/20261222092000_gl_operational_deferred_seal_authority/migration.sql': '7c0a3dfa29a7260c6f16954723671f8b11d468e6',
  'apps/web/src/role-ui/operational-gl-rule-workbench.test.mjs': '89c98ad73fb0f2a5e3840a6e98b041ec97d867e2',
  'apps/web/src/accounting/OperationalGlRuleWorkbench.tsx': '2b440c9f2e768dbb80e863c0d2a6699867d28952',
  'apps/web/src/accounting/operational-gl-rule-workbench.ts': 'df0b890f05edddc2fd873aa4f9e2fb0c173f9286',
  'apps/api/src/accounting/operational-payment-handoff.test.mjs': '4a90025dd8efdcc9f69d2be0d1ccf80c7476a817',
  'apps/api/src/accounting/operational-payment-handoff.service.ts': 'afcc8b9be6570bdcde5b107b335b53da3b61dcad',
  'apps/api/src/accounting/operational-payment-handoff.ts': 'c2d0a14c2862fcb98f6942125bbbd9f5582467cb',
  // Separate pnpm 12.10.1 security upgrade (GHSA-jg5c-8mvg-5wph); toolchain pins only.
  'deploy/release-candidate/ci-main-checks.mjs': 'dfde12bdbb70d8fe1efcb637439d98c811a5bcac',
  'deploy/release-candidate/ci-main-integration.mjs': '7bae43f00415f0be5520f5a13e2f3ef9c1138231',
  'deploy/release-candidate/ci-routing-contract.test.mjs': '843f96d7e273e180b234d1f43f1a72258d05b802',
  'deploy/uat/README.md': '452b6cee322cb58d16e33ac3e2c7eb0f32aba3bf',
  'deploy/uat/acc02-exact-synthetic-native-ci.sh': '40553c142650fbb66e47880f8d181b3f8264c936',
  'deploy/uat/m6-affected-native-validation-mac.sh': 'ae8b1be7d17308e23818575ff8b752bb177bbf4e',
  'deploy/uat/m6-ss16-approval-replacement-native-mac.sh': '9e28cf98461a6439363ab02fedcdf8e349a5b390',
  'deploy/uat/m6-ss16-supplier-native-mac.sh': '328d9caef5cef8efb603edb6a320c0789ff437fd',
  'deploy/uat/prototype-freeze-preflight.mjs': '0a2b39bd1b3c67984c1d2596deb66fbe594965b7',
  'deploy/uat/prototype-freeze-preflight.test.mjs': 'ebe94ae1c4ebc8ff960feb123a34a45ca4a6e75d',
  'pnpm-lock.yaml': 'a357262d0420f2a9ac4431c080820db86503d2a7',
  // Browser menu-animation guard (#382) merged with the split-payment fixture (#469).
  'deploy/uat/payment-r15-create-browser-fixture.tsx': 'c2cb609ac3063e8ff9696b722db5da737ec4be11',
  // One runner per historical predecessor (#382).
  'deploy/release-candidate/ci-parallel-rehearsals.test.mjs': '4d98f141e39622786f82b9c2d0e66f197dfb615c',
  'deploy/release-candidate/ss16-recovery-witness.mjs': '0e142a9a59ba1c76ccce3bd5bcfcaae6793c35ca',
  // Held operational Accounting layer and its release contract (#469).
  'apps/api/prisma/migrations/20261222093000_gl_operational_rule_review_queue/migration.sql': 'c6cfee43b5173352a0fa37f6f7788d4fcc1c1c92',
  'apps/api/prisma/migrations/20261222103000_acc_d01_invoice_rule_custody/migration.sql': '930115b7efe779b85cc1fd5dcc8be5ca48570a86',
  'apps/api/prisma/migrations/20261222104000_acc_d01_invoice_validation_writer/migration.sql': '658d3b4430e9f5da7247e6356f74f09e3b2d58d1',
  'apps/api/prisma/migrations/20261223001000_acc05_invoice_vat_allocation/migration.sql': 'd402a2f83f4022489819eaef39ef30c55392460c',
  'apps/api/src/accounting/bank-exact-candidate-core.ts': 'c53f3f832d28770789730df205fdbe2748425fe1',
  'apps/api/src/accounting/bank-normalized-csv.ts': 'b107a86a4d74f86826dd7b6d1b3066ade75583dd',
  'apps/api/src/accounting/operational-accounting-held.module.ts': 'e5718baca07a859939f0a6221f0206379519c8c8',
  'apps/api/src/accounting/operational-accounting-http-contract.test.mjs': '9e6d40127cb67009486b91222765eb0d3f31cf9b',
  'apps/api/src/accounting/operational-accounting-http-contract.ts': '4fd0ff904c9c7a9926222e755d7157f86df5319d',
  'apps/api/src/accounting/operational-accounting-report.ts': '465883e3d134879469103d43fa963dc6834a1e57',
  'apps/api/src/accounting/operational-accounting.controller.ts': '23f86188868d3a973d0c5b9e5e3fdbbda56ae81e',
  'apps/api/src/accounting/operational-bank-review.service.ts': '98524e0e3f8cf15f80c3be6a8b82772f00b4779f',
  'apps/api/src/accounting/operational-bank-review.ts': '35ac36ccf915bfe7429253d016256bc69d773eba',
  'apps/api/src/accounting/operational-close-review.controller.ts': 'e91bd639a983b58e74b1794964c0c6705cda1339',
  'apps/api/src/accounting/operational-close-review.service.ts': 'a431282ad484ed8f4558128cb3d616154d6352bd',
  'apps/api/src/accounting/operational-close-review.test.mjs': '68ee2e5a2bc2bc7e6e85ac1663f007d483e863e0',
  'apps/api/src/accounting/operational-close-review.ts': '3fd6daac34ad879b5a7d6767c372af21f9f9c13e',
  'apps/api/src/accounting/operational-draft-census.ts': '2ceda1cc5b5886ba328313864be3db0acdccf951',
  'apps/api/src/accounting/operational-financial-review.controller.ts': '2f700ecc8e4b7634f85c350f77dd597307a131ee',
  'apps/api/src/accounting/operational-financial-review.service.ts': 'cd70966919b3cd22f144ce54f42f14371de53bb5',
  'apps/api/src/accounting/operational-financial-review.test.mjs': '391f048c3deacfe429a1efea73d85f67db94f85b',
  'apps/api/src/accounting/operational-financial-review.ts': 'd4ce830fe56239d3cef2cb927f04e0aef63cbc89',
  'apps/api/src/accounting/operational-invoice-accrual.service.ts': '5a84a02c7551378582b676e5fa12d33d905873cd',
  'apps/api/src/accounting/operational-invoice-accrual.test.mjs': '6c1bff2b5a6dbcf26de691a4647465418022ea8d',
  'apps/api/src/accounting/operational-invoice-accrual.ts': '27c1e343bb98a0db77de440bb7569fd6a83312ad',
  'apps/api/src/accounting/operational-invoice-census.service.ts': 'aec1a70982d0e9e89353422dabd83d60db838ea7',
  'apps/api/src/accounting/operational-invoice-census.test.mjs': '0ed97ee56578a18ed1c516985c92433373b2eee6',
  'apps/api/src/accounting/operational-invoice-census.ts': 'db1ea3153eb52af3e14dc5e4de5581d9af7f357f',
  'apps/api/src/accounting/operational-invoice-close.test.mjs': '4c363ab661d23c6ed44276241ed172a39a241517',
  'apps/api/src/accounting/operational-invoice-close.ts': '16cab0806157ca42b355c24395916e04d9a03a58',
  'apps/api/src/accounting/operational-invoice-rule.service.ts': '0e0410b575af0430831492cd018ccab36f51df9a',
  'apps/api/src/accounting/operational-invoice-rule.test.mjs': '38bb36b47c379d1bb179567168a822a0f799a0e1',
  'apps/api/src/accounting/operational-invoice-rule.ts': '0d84ce99f6a4b0f1b64190512b87257bb2d043f0',
  'apps/api/src/accounting/operational-invoice-vat.test.mjs': '13a57a8f09649641a0447e584b61172f4eb95678',
  'apps/api/src/accounting/operational-invoice-vat.ts': 'bff8bd02d6166404d7e8c02509712d836725a9fe',
  'apps/api/src/accounting/operational-ledger-census.test.mjs': '185dbdd1812787ac3550c162a928b0ae18bc2919',
  'apps/api/src/accounting/operational-ledger-census.ts': '8581bd46b2654096f8180ce66d89ec5cb4e32700',
  'apps/api/src/accounting/operational-opening-reconciliation.test.mjs': '5eb062c24e49cef6c051305217b48f241392de94',
  'apps/api/src/accounting/operational-opening-reconciliation.ts': 'c7d6ca5c1fc98fd189bc2168fa9c7027fad4e794',
  'apps/api/src/accounting/operational-payment-period-coverage.ts': 'f609eb56522092c0cd0894b92ae0173697c770c6',
  'apps/api/src/accounting/operational-settlement-review.service.ts': '7c22fd21cc18c2852e6a537f29d5fb8c22340a40',
  'apps/api/src/accounting/operational-settlement-review.ts': '215be5fc4d50c36062f206178bd167da8d4692b1',
  'apps/web/src/accounting/OperationalBankWorkbench.tsx': 'a41c00b4f6d2d78ff19ea1939418e557c02dcd50',
  'apps/web/src/accounting/OperationalCloseWorkbench.tsx': '05ff5c460fa08b322fbda7c13e1d81c7621c6cc3',
  'apps/web/src/accounting/OperationalFinancialEvidenceWorkbench.tsx': '8bf433f2098788586ab44a14f30f0d4a39506812',
  'apps/web/src/accounting/OperationalInvoiceWorkbench.tsx': '9fd17f909a526b92db9be72a6ada1b39aa22473a',
  'apps/web/src/accounting/OperationalPaymentWorkbench.tsx': 'd4b3a8c02a5c448df9ffc89c52b1d357f080d1ef',
  'apps/web/src/accounting/OperationalSettlementWorkbench.tsx': '8074256d10a5af2ba484ebd186ceab5a3145c729',
  'apps/web/src/accounting/OperationalVatWorkbench.tsx': '7186f1f824db49b5f2fcd71d0d7182a3270f6cc5',
  'apps/web/src/accounting/operational-accounting-report.ts': 'c138c7db5a7ea4bdb3f01ccb3227deeb222e07a3',
  'apps/web/src/accounting/operational-bank-workbench.ts': 'dcc7668575c3b7b9d1ea95622352be606ef34de8',
  'apps/web/src/accounting/operational-close-workbench.ts': '371493f5e0c9f18078bf955b84bd0cd616bb6027',
  'apps/web/src/accounting/operational-financial-workbench.ts': '59eb98d1a11c99093bbb4ce2355c23d8a6d650fb',
  'apps/web/src/accounting/operational-gl-rule-api.ts': '70be65e025b2e078ce4ff436f750659018288472',
  'apps/web/src/accounting/operational-gl-rule-http.ts': 'ac6d17b08e8950de2706f6f018174c7e59621b99',
  'apps/web/src/accounting/operational-invoice-workbench.ts': '7319c695cfb463972f3c6550359bd2cba98c1856',
  'apps/web/src/accounting/operational-opening-reconciliation.ts': '01717352d8a1b0db7c4c57bc9c317e90ec4ec258',
  'apps/web/src/accounting/operational-payment-workbench.ts': '1202e52a66651422bb4f3ef2b4c345e5ea1b3d4c',
  'apps/web/src/accounting/operational-review-api.ts': '48d329ea92b6dc1e5c42361391c3e1fe39434aa4',
  'apps/web/src/accounting/operational-settlement-workbench.ts': '1b6259a9a6fbc4b5861fcff7e4864a9bd4b9a161',
  'apps/web/src/accounting/operational-vat-workbench.ts': 'a5ede3a096edc7191219005f9e6135d41a925780',
  'apps/web/src/role-ui/operational-bank-workbench.test.mjs': '35fe7dc083c82b8b537eac34b891945962ff624e',
  'apps/web/src/role-ui/operational-close-workbench.test.mjs': '8d8541e24ea6ab9c4f6fd1834b257eaa657757bf',
  'apps/web/src/role-ui/operational-financial-workbench.test.mjs': '53c2df2fa96b4fb09997aacde3b89f11780ba146',
  'apps/web/src/role-ui/operational-gl-rule-http.test.mjs': '5616e2cbdf27114a9215dc9362e8b93dc8ded1d0',
  'apps/web/src/role-ui/operational-invoice-workbench.test.mjs': '8adc686cb922f491cb6a19ca5afde9de65a94672',
  'apps/web/src/role-ui/operational-payment-workbench.test.mjs': 'b02173e6b232fea92c1c956cdda36b0372b9168a',
  'apps/web/src/role-ui/operational-settlement-workbench.test.mjs': '3ebfdc770650c88abc86725810beb6f5e10d81e2',
  'apps/web/src/role-ui/operational-vat-workbench.test.mjs': 'b0e728efdf24f37f3323190f8e8e8b8273ae90b7',
  'deploy/release-candidate/gl-operational-release-contract.mjs': '13ef6998f07d4167588e6268b8d28e99e9c2a887',
  'deploy/release-candidate/gl-operational-release-contract.test.mjs': '7050edc0b963f22fcce1c7baad97dfb3fc92bb69',
  'deploy/uat/bank-reconciliation.mjs': 'e855395700f222548fc46bb211a03dac67b1f353',
  'deploy/uat/bank-statement-intake.mjs': 'b789ffc4057ba8900f01438103b590fd3185efad',
  'deploy/uat/operational-gl-rule-browser-fixture.tsx': 'dbeb478fe4bbde2ad163a780af456255ec01b3bb',
  'deploy/uat/operational-gl-rule-browser.mjs': '5af3b489449c325ab36ab33c775d8e982ebff0fe',
  'apps/api/src/app.module.ts': '7ccd8063854cda10a37db610ac8012e6015d138e',
  'apps/api/src/site-changes/site-change-contract.spec.ts': 'b52978aff9a24029f541ad4c9e1f77e6ae2928db',
  'apps/api/src/site-changes/site-change-contract.ts': '5619a7111512d6a71c40f2dd72ae6747c858350d',
  'apps/api/src/site-changes/site-change.controller.ts': '2a471ad2704f90e40bd1d63b8f44d60d904308ee',
  'apps/api/src/site-changes/site-change.integration.spec.ts': 'fc92ba1b8b55fc898746a47a3cb3ce761dbbcb13',
  'apps/api/src/site-changes/site-change.service.ts': '5ff38b316f6cb5beacfcc6e651c823d1cce2f166',
  'apps/api/src/site-changes/site-changes.module.ts': 'bb74ee11fb91eeec571e571864f9b06e6f8b23b5',
  'apps/web/src/api/site-changes.ts': '91e991f7c1c50e757c3605383545d258df408e8e',
  'apps/web/src/projects/ProjectsPanel.tsx': '2e4d3cedfb0d74dfd3651d0eda77d4a38e696505',
  'apps/web/src/projects/SiteChangesPanel.tsx': 'f3349c6d1e4548424bb357e61636d1db725508e6',
  'apps/web/src/projects/site-change-policy.ts': 'cbeafb573af40c05c280910bc4d8a0aba172caf2',
  'apps/web/src/role-ui/site-change-policy.test.mjs': 'edc200a796498dcb9952dfaf83d69ce1184cc2ee',
  // GL09 exact scalar Company and release provenance binding (#559).
  'deploy/release-candidate/gl09-onboarding-reconcile.test.mjs': '60213cfe9cdfe79d4b4fb5e8c9f57fe03983f517',
  'deploy/uat/gl09-onboarding-reconcile.mjs': '55281eb3c896ac12a6b6214006b9ac4595624bba',
  // DATA03/04 exact authority cardinality and canonical capacity (#560).
  'deploy/uat/data-onboarding-authority-reconcile.mjs': '8e322f2cb4aa023fa77b478e3951fc0baba6e9d7',
  'deploy/uat/data-onboarding-authority-reconcile.test.mjs': '1c8c569f203136ff0cf1563c0106db291e4fadf5',
  'deploy/uat/data-onboarding-owned-readback.test.mjs': '940e57b0c7c405a530a4a7ab89219fdef2027d54',
  // LAUNCH-01 exact no-write HTTPS web bundle smoke and regression (#414).
  'deploy/production/smoke.sh': 'af295ae066ff74a75666868905ef5753cc1a46c6',
  'deploy/infra/r12-production-smoke.test.mjs': '8adb2f4865a9ae9a0a95c84d754a0d4cb07f4061',
  'deploy/release-candidate/ci-production-smoke-fixture.sh': '52e2017c14e2b648023b9d589ba63286dcc52e4f',
  // LAUNCH-01 existing smoke fixtures and operator guide aligned with the bundle check (#562).
  'deploy/infra/r10-smoke-rehearsal.mjs': 'f30770fadd29d9d45237538271ba48e2d7762e62',
  'deploy/infra/r10-smoke-rehearsal.test.mjs': '12e0ac33816669661dc3e2d582cb0005c9dc2627',
  'deploy/infra/r11-smoke-integration.test.mjs': '2d6e0ff13a404a0cf1364d546ca10ca561a0acf8',
  'deploy/infra/r13-backend-smoke.test.mjs': 'f1cf2cf982f3a6cb15aecbcd6ab28db9cc61d51b',
  'deploy/infra/r15-stamped-health-native.mjs': 'd907fc6c70ac462974a661595b0e93381c0ef5aa',
  'deploy/production/README.md': 'dd2a34298e653d7a0da11e4d0743bf25bb4f2e4f',
  // FM01 exact prospective report deadline and regression sources (#558).
  'apps/api/src/site-execution/site-execution.integration.spec.ts': 'c489e198fe6a27d6e736c65644b1071c14fc7efb',
  'apps/api/src/site-execution/site-execution.service.ts': '9ea112e03404b8385aa1200450e37b86af42d47c',
  'apps/api/src/site-execution/site-report-deadline.ts': '115673a37e9c202dac97e7d3bc6ec28ea610ede3',
  'apps/api/src/site-execution/site-weekly-operational.ts': '7ccb4480148a07d0c0c7f1e5b56fbff8279b1cdd',
  'apps/api/src/site-execution/site-weekly-summary.spec.ts': '1ed50416f64e136a539ad7d86857d4eab8ba995f',
  'apps/web/src/api/site-execution.ts': '7b499d2bb35e69c5e10ffae14be12cb161331d27',
  'apps/web/src/site-execution/WeeklySiteSummaryPanel.tsx': '330a8eb49d7771d9dbc888edc10ff3ec1c8ccaa7',
  // INF05 pinned release and encrypted-copy loopback monitoring (#414).
  'deploy/monitoring/local-health-probe.mjs': '71103e1cbb0a42d1693e6257e9d59130c2d166ba',
  'deploy/monitoring/local-health-probe.test.mjs': '27fe3d025e105ab6e766264bd1a60047e1745bb5',
  'apps/api/src/auth/session.service.ts': '08b913893eb5f96cb6c53ae222c74bab92348a95',
  'apps/api/src/authorization/store-cover.ts': '397dde63ec31382f2ee9452571ba2002b004d3ff',
  'apps/api/src/projects/projects.module.ts': 'b2ad470f89ecacd8be684ae00d71344057efc0e0',
  'apps/api/src/projects/projects.service.ts': '57284acc6c9ed53c66301d9dd3f76ea08a3bb68f',
  'apps/api/src/projects/store-cover.controller.ts': '46016d67a61dbf9c151832820360aed5697c2627',
  'apps/api/src/projects/store-cover.integration.spec.ts': 'acc4f71122a6bae6441ce02e703aa973f06d1995',
  'apps/api/src/projects/store-cover.service.ts': '03ec51c4f18811fffe846d98167d77a8a9abb6e4',
  'apps/web/src/api/projects.ts': '1dde4da0a8680b8b86fe0b2780935fb2c20c525d',
  'apps/web/src/projects/StoreCoverPanel.tsx': 'bc7dadc6e2d7705116ff285fadeb7f0cd6008038',
  'apps/web/src/projects/store-cover-policy.ts': 'fb6c9068066706d591137b4b3bf2674a2ff10664',
  'apps/web/src/role-ui/store-cover-policy.test.mjs': 'f2c8661ed3750f63f260b522a593bfef24315c15',
  'apps/api/src/projects/store-cover-duties.integration.spec.ts': '57a29644856208686294e0288fe611ba336cbe7d',
  'apps/api/src/authorization/project-membership.ts': '25a6ef0d98f158e12dce22574725a3942a290a55',
  'apps/api/src/inventory/material-request.service.ts': 'c25821ee7a6e04b08699f447c61e214b4088e4e6',
  'apps/api/src/inventory/movement-correction.service.ts': 'fc33607108eec22a105132172fbca8f25d63f261',
  'apps/api/src/inventory/transfer-custody.integration.spec.ts': '8ff081b246636f52e039edac34db7123cdb8312e',
  'apps/api/src/inventory/transfer-custody.service.ts': '2716c65d33d8e191fa514122cf7252cb2534ee7e',
  'apps/api/src/projects/project-access.service.ts': '890f94a973b49b4646a893fb24ec8d634fc65f6c',
  'apps/api/src/projects/team-end-date.integration.spec.ts': '6df7e6f24f63126704ee8a42c9002c7fa746ea07',
  'apps/web/src/projects/TeamMemberCard.tsx': '0e28d4a589f4c809766fe4b865f26a28237f500e',
  'apps/web/src/projects/team-end-date-policy.ts': 'de7704fd10483b012086146df812a6e68e5fc6a7',
  'apps/web/src/role-ui/team-end-date-policy.test.mjs': '3242d8590dc402c2b827460e7d5fd7b816d42275',
  'deploy/uat/acc-expansion-r12-service.test.mjs': 'e6ad4b014729d8701ddd8326d72d3205db64dd73',
  'deploy/uat/acc-expansion-r13-audited-service.test.mjs': 'b39ab0d1194920c1ca897a6a48649b7e8e00f6c9',
  'deploy/uat/acc-expansion-r14-approval-action-service.test.mjs': 'c0236b34828fa6e549e3fbc6f8fbe497f25ca0bf',
  'deploy/uat/role-r11-count-schedule-service.test.mjs': '77ea94f6707c2cc180c6fa7f4aee014e8b7c6051',
  'apps/api/src/administration/identity-admin.service.ts': 'f6048745964c868e100f3a54302776823d4579c5',
  'apps/api/prisma/migrations/20261226130000_project_access_last_day/migration.sql': '2dd61805cdd520d0fe57c4e2ebd106946b129dd4',
  'apps/api/src/projects/project-membership-guards.integration.spec.ts': '9ba8546e6223ad1a5b2e2869da58c50df2e70790',
  'deploy/release-candidate/project-access-release-contract.mjs': 'c218c31dd9be1be10f337ae4289a1ff471720884',
  'deploy/release-candidate/project-access-release-contract.test.mjs': '872f0bf546a220fb0ba1133cb823ea8bcf55fae6',
  'apps/api/src/hr/hr.service.ts': 'b0f191c1e5cc6013b74d49026b5d26303c7daa9d',
  'apps/api/src/equipment/equipment-custody.controller.ts': 'bbb122e3fde28f3558dbe64c5a1fc2eb30ae10e8',
  'apps/api/src/equipment/equipment-custody.service.ts': '2d7f8b33391087422bc3eef60feeb1a3a20dc1ea',
  'apps/web/src/api/equipment.ts': 'b6b6f5dc277436bb9c32351b6169af177f053116',
  'apps/web/src/equipment/EquipmentCustodyPanel.tsx': 'f6ca737ec507becec418a4d9ab6bcfe3f7eb0cfb',
  'apps/web/src/equipment/EquipmentPanel.tsx': '6eff5fea91dbe1f08bde3cc3733f30b65dff4fda',
  'apps/api/src/equipment/equipment-custody-open.integration.spec.ts': '304f821b6008bf4b819412c9250ca340fb31dfb7',
  'apps/web/src/equipment/ToolsOutPanel.tsx': 'f11ad120442793839c5ead0bdc443984a87df2df',
  'apps/web/src/equipment/tools-out.ts': 'c548304fb37898af150fc9f2512935f421d9f05a',
  'apps/web/src/role-ui/tools-out.test.mjs': '32729fe1298a6aa7617531f0b90bf5a4f260e543',
  // Stock balance and count screens in Thai and Traditional Chinese.
  'apps/web/src/inventory/StockBalancePanel.tsx': 'b08be393c7d289caec407916d5fa66fddfbb9f85',
  'apps/web/src/inventory/StockCountsPanel.tsx': '503106ee432ece450b673fd331462badcd020d59',
  'apps/web/src/inventory/stock-screen-labels.ts': 'fb2aca132940e0e461c3877f6e0da042f025fc30',
  'apps/web/src/role-ui/stock-screen-labels.test.mjs': 'eb0bd5f53327418880967e5a6b01e0c5f597f5e9',
  'deploy/release-candidate/stock-count-contract.test.mjs': 'bc87396e7d6418ddfbe189134ee0bbe0a118af4c',
  // DATA-02 exact BOQ intake and staged-plan corrections (#556).
  'deploy/uat/data-master-intake.mjs': '4d880a4ace2dc2f4ec373914541285e1392a6911',
  'deploy/uat/data-master-intake.test.mjs': '0e8ee0dd813a766578fd0817e39a6cc2c097d2e7',
  'deploy/uat/data-master-staged-plan.test.mjs': '56ad7c4fa2587cb8cf625d6ff76263c0e32e92fc',
  // FM01 exact prospective report deadline and regression sources (#558).
  'deploy/release-candidate/fm01-operational-focused.test.mjs': '3bc41d0a5e47f15bb2fa860aa4fb30d1f2dc9dca',
  'deploy/infra/r13-rollback-compatibility.mjs': 'b947e71b3d156fb8e247b05ce4ab2f0d884c6578',
  'deploy/infra/r13-rollback-compatibility.test.mjs': '9f4026fb0973132f1951f1ed165c46a933ebccc4',
  'deploy/recovery/verify-application-rollback.sh': '4c6f20914130a901fb3dd0d2b203da186703b6e0',
  'deploy/recovery/README.md': '81b288315acdb602cb6e59537f349969deea5a2a',
  'deploy/release-candidate/rollback-compatibility-regression.test.mjs': '53198f6f463815b6d9d45bbec63cc8f0307666d2',
  'deploy/recovery/create-recovery-set.sh': '53bce4c9fda51c83268640d9f0bba7a10e6d10dd',
  'deploy/recovery/manifest.mjs': 'c99593ac1d2eba62315ef454094d8b1f6193f11c',
  'deploy/recovery/recovery-capture-integrity.test.mjs': 'bc28b935fbdcbbee3036fff436af38f2884bd339',
  'deploy/recovery/recovery-capture-lifecycle.test.mjs': '0eb42acfacbb0cd3e8661b785fb32bf2d6376d2b',
  'deploy/recovery/recovery-schedule-preflight.test.mjs': '939b6bc7929d614987b52cec2977231774b09368',
  'deploy/infra/r14-restore-clock.test.mjs': 'd8f3e92ee0f95f13fbb639ed807b6f18cca4f4e5',
  'deploy/recovery/ci-safety-regressions.sh': '55ace45adc9aa763e0b3189ef31d67a17c127350',
  'deploy/recovery/restore-drill-isolation.test.mjs': '7784151900467884cb55c426f7e0b9a220a7951a',
  'deploy/recovery/restore-drill.sh': 'c9dc896f2bf17cf8e2b83d4b6b5edfd08ae85e21',
  'deploy/recovery/postcapture-encrypted-publication.mjs': '19f7e357dccf12b832396b9a766b4c4e4a69b4f1',
  'deploy/recovery/postcapture-encrypted-publication.test.mjs': '2ed05c3b700d3dbc9b3cfb83715f2dd10657fcc1',
  'deploy/release-candidate/postcapture-publication-regression.test.mjs': '07743d079700a603c8ae68237ef1061213f63497',
  'apps/api/src/administration/administration.service.ts': 'da12b187b1ab8cb628efa16e2eb444fd5e504d31',
  'apps/api/src/administration/number-sequence.integration.spec.ts': '665684cbaafd9cdb5cc9aa62768ec3bbf405e341',
  'apps/web/src/admin/NumberingPanel.tsx': '2d955fd0d8340d967a9a28b32bf5ff72924fb2ce',
  'apps/web/src/admin/numbering-policy.ts': 'b51816ae075431091b39a3db814672a08f1754bc',
  'apps/web/src/api/admin.ts': '450ffa7b1cd468ba2cfb267fd190d0e8b3ce84c0',
  'apps/web/src/role-ui/numbering-policy.test.mjs': 'e266042b13751c8b6b84b04d2c7f90985cd7ca0a',
  'apps/web/src/api/documents.ts': '2593beaec33f48ed6cb9702c1b2ebaa66f7120d6',
  'apps/web/src/documents/DocumentsPanel.tsx': '2ca9299c0ba565b109dcbce5db642e67b0a156ed',
  'apps/web/src/documents/project-document-policy.ts': 'c1e316df5ecbb811c52b9303f68a759401e3672f',
  'apps/web/src/role-ui/project-document-policy.test.mjs': '928662652ea0c0c98b4494f7d89f224f678fdc66',
  'apps/web/src/admin/StatusesPanel.tsx': '321629716846022d2861ab6bb9bf8f91ecc1dfe8',
  'apps/web/src/admin/SystemSettingsPanel.tsx': '2d0958a5990856f6fbed49cb5533c2721196e3d2',
  'apps/web/src/admin/configuration-maintenance-policy.ts': 'e5a00a1fba29e13f2daef0fc1d829e6fd254ad23',
  'apps/web/src/role-ui/configuration-maintenance-policy.test.mjs': '3a8d8a455f3618648154caeb6fa2f561d9cf73b3',
  'apps/web/src/documents/DocumentTargetPanel.tsx': '6a6b4debc98f22dd38921438a2c520466d40cc4c',
  'apps/web/src/documents/WbsActivityDocumentWorkspace.tsx': '94efd9a2405d5c8056e17808ff2971f4f77d8be5',
  'apps/web/src/documents/wbs-activity-document-policy.ts': '248b1873c64dbe70f5d16bf8d6f0ce6b7e215cdc',
  'apps/web/src/role-ui/wbs-activity-document-policy.test.mjs': 'ad8500d20f6734244bbbff730d1001bad4e372a5',
  'apps/api/src/documents/local-document-storage.service.spec.ts': '70f3e33a505ed3186d8194dd0340785a5be13c8a',
  'apps/api/src/documents/local-document-storage.service.ts': 'c93fa3f5b8c20eb3141d64e083105ba766bef02c',
  'apps/api/src/documents/private-document-io.test.mjs': 'e20fbf576fda5a7c723550bd6f2fa57875ac67d4',
  'apps/api/src/documents/private-document-io.ts': '61d905b228cd2e4d13b6dc87c2d440c7647fd768',
  'apps/web/src/admin/CompanyPanel.tsx': '657ed6ed3818af062337a152afb226544a04fc6a',
  'apps/web/src/admin/company-settings-policy.ts': '081d04680076917067aae7e590f87a28b66f2047',
  'apps/web/src/role-ui/company-settings-policy.test.mjs': '5feacd988eadc11a7c0eb0a06741d240190220f5',
  // #414: recovery key-archive guard runs through symlinked paths
  'deploy/recovery/xp-check-keyless-archive.mjs': '341cf783c0a7a6009d58a4969a688fdb98d9729d',
  'deploy/recovery/xp-check-keyless-archive.test.mjs': 'a1f5423c452ee41fde51af26606befd6f596abe1',
  'deploy/release-candidate/keyless-archive-regression.test.mjs': '347bb74a6b44650260b7f1557095029943f894d8',
  // Store cover review corrections.
  'apps/api/src/projects/projects.controller.ts': '15bd46cbe9ccd91920e2e51d2355fc9cf8ad533c',
  // Project Team last-day review corrections.
  'apps/api/src/inventory/material-issue.service.ts': '38c36b2ef5fa10c291598dec50fd3d1236a90ac5',
  // Site change register review corrections.
  'apps/api/prisma/migrations/20261227040000_site_change_permissions/migration.sql': 'e813971eae1e73a031d60125f2bc6844a4875051',
  'deploy/release-candidate/site-change-release-contract.mjs': '348ca4296b649dfcf56ea74dcc09e633a6f1f00b',
  'deploy/release-candidate/site-change-release-contract.test.mjs': '179b08bdd4052d01a8278973bacb7762dfd57ab0',
  // Stock screen review corrections.
  'apps/web/src/inventory/InventoryWorkspace.tsx': 'f21f46c73110ea7d250ece2cf9bcb16655eb0776',
};
assert.deepEqual(
  git('diff','--no-renames','--name-only',payrollInvoiceSuccessor,'HEAD','--',...b4Paths).split('\n').filter(Boolean).sort(),
  Object.keys(successorReviewBlobs).sort(),
);
for (const [file, blob] of Object.entries(successorReviewBlobs)) {
  assert.equal(git('rev-parse', `HEAD:${file}`), blob, file);
  assert.equal(git('hash-object', file), blob, file);
}
// This is a source binding only. The full exact-head PR workflow, including
// its mandatory affected Finance/HR/recovery/launch checks, must still pass.
console.log('SUCCESSOR_RELEASE_BINDING_PASS');
