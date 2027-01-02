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
const f9Workflow=readFileSync('.github/workflows/validate.yml','utf8');
const f9RehearsalStep='      - name: Rehearse populated current-main business upgrade and backup restore\n        run: node deploy/release-candidate/main-business-upgrade-rehearsal.mjs\n';
assert.equal(f9Workflow.split(f9RehearsalStep).length,2,'Exactly one F9 rehearsal step required');
assert.ok(f9Workflow.includes(f9RehearsalStep+'      - name: Verify bounded Finance HR recovery and launch delta\n'),'F9 rehearsal must precede the bounded validation');
const isolatedWorkflow=f9Workflow.replace(f9RehearsalStep,'');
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
  'apps/api/src/accounting/ledger-book-close-review.test.mjs': '85f285d3e7c5d0a4a918e6bf535d11634dbd0459',
  'apps/api/src/accounting/ledger-book-close-review.ts': '9a1b0745c5147588fff28fcd463e91792c85e0ae',
  // HR-01 registration/directory usability and role home shortcuts (#414).
  'apps/web/src/hr/HrCreateEmployee.tsx': '0bcd3e913d799062fca351114d397e2d96d7867b',
  'apps/web/src/hr/HrEmploymentRevision.tsx': '9c18e5c4dc9e73dcc57cfdaf110e3973c5555e5e',
  'apps/web/src/hr/HrWorkspace.tsx': '617bc2dcfeab2530a6e0a7f8d8ff3792b18eba81',
  'apps/web/src/hr/hr-registration-lock.test.mjs': 'b08ed3890c8f90553a7252f9bdff940681d9ee40',
  'apps/web/src/hr/hr-registration-lock.ts': '243ee8d5f97da0583b11d107e559fa5e03e5fd89',
  'apps/web/src/hr/hr-employee-registration-validation.test.mjs': '8f3173a03238ee6cc8b990430fb49919cf8a472f',
  'apps/web/src/hr/hr-employee-registration.test.mjs': '9977baad2f76b28508ba089e107366703cfc9639',
  'apps/web/src/hr/hr-employee-registration.ts': 'effb3d9aa3edafba8bd15dc217555baf5cdfb17a',
  'apps/web/src/hr/hr-employment-revision-draft.test.mjs': 'bada64d45fb4d9b6303fee31235f157b73d431c3',
  'apps/web/src/hr/hr-employment-revision-draft.ts': '262aed4488369eb323f8800a79e03d83ac2c01c4',
  'apps/web/src/hr/hr-ui-policy.ts': 'd13592255e78ee38b8080b732442688e6628293b',
  'apps/web/src/role-ui/RoleWorkspaceShell.tsx': 'ad0a5dc5ca2a38005ab90cde271744c78e198172',
  'apps/web/src/role-ui/hr-workspace-policy.test.mjs': 'd929e5a0819d752a7ba770730a79c8692fbcf0d2',
  'apps/web/src/role-ui/role-workspace-i18n.ts': 'd3f03aaabd6c91c47207334545aeb8f7049bb4d1',
  'apps/web/src/role-ui/role-workspace-shell.test.mjs': '2bb37ed7a0d4b069e31437f8f2afed471fb824c3',
  'deploy/uat/hr-round4-registration-browser-fixture.tsx': '8c77af49398a7191d0586e3f4c4f2383f4c9b3ee',
  'deploy/uat/hr-round4-registration-browser.mjs': '486152114a9ae9b05e68e3c7b4e34a3126799b65',
  'apps/web/src/role-ui/acc08-close-source-regression.test.mjs': '89b708214bb6dd70546e0a149a14918bd2947832',
  'apps/web/src/accounting/acc08-close-source.ts': '5b869ac8bb9409bfa49b2dcb61b0f2ab6481247b',
  'apps/web/src/accounting/acc08-close-source-r11.test.mjs': '0754bcbb93ba75f37466ad921c89fc73738818cb',
  '.github/workflows/validate.yml': '0d7d53f9af2bf5e1b632c744308872f434ffd394',
  'apps/api/package.json': '5eabb1328ec1c683bcb295209c90e1d44bbf0aed',
  'apps/api/prisma/migrations/20261217220000_hr_monthly_allowance_source/migration.sql': '35cbec6bcd7e96734ddbd79c8ea8bbb5e6d5e1b7',
  'apps/api/prisma/schema.prisma': '75ab1b575a8926dfa3199afa783b663e78ce5bef',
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
  'apps/api/src/finance/client-invoice.service.ts': 'd17be08bc75facc83f9d6f27fc6f0f26e172e1af',
  'apps/api/src/finance/finance.integration.spec.ts': 'a39739c954d708159999299b1f1cc1a59c83053c',
  'apps/api/src/finance/finance.service.ts': 'e14d727ac45de7ca909e11ab5874280de02fc1a7',
  'apps/api/src/finance/payment.service.ts': 'bf54f4b05fb186becba1e264ec4d0c62dd903561',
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
  'apps/api/src/hr/hr-payroll-period-native-r15.test.mjs': '2c575c836d55d5b9beb7080fd90a5a2fa60635ea',
  'apps/api/src/hr/hr-payroll-readiness-workflow.ts': 'efb8c345019dddc964ba89a9bbc78b44e143711c',
  'apps/api/src/hr/hr-private-crypto.ts': 'fa5c1adfd45b5885854b8a2abc8537d642959db8',
  'apps/api/src/procurement/purchase-order-cancellation-case.service.ts': 'addfc5c441f96bbee3e2a1d864698b4893b200eb',
  'apps/api/src/procurement/purchase-order.service.ts': 'bf2d0d0aa1b8657bd64d1de9d2b955b12109c911',
  'apps/api/src/procurement/xp-budget-consolidated-scope.test.mjs': '4efcfc77c51fefb9c96a01c368642a9c28fcd717',
  'apps/api/src/procurement/xp-budget-consolidated-scope.ts': '64f350cb00a6419aac7fa1b6e226f9cdb7695efd',
  'apps/api/src/procurement/xp-budget-consumption-lock.ts': '7bf0a3528e8a660e4e9bead3dea300e128f039fd',
  'apps/api/src/procurement/xp-budget-d02-reservation.test.mjs': '7ca863d9fe1c55c846e3eff229dbbf94a1b6a67f',
  'apps/api/src/procurement/xp-budget-d02-reservation.ts': '6ebda17adcb96dc654dd2fe58cf61d27878dc490',
  'apps/api/src/procurement/xp-budget-decision-transition.test.mjs': '50921bb11cca597395f4dd431aae9d69760be5d5',
  'apps/api/src/procurement/xp-budget-decision-transition.ts': 'ee8b9f3260d36a7893e14a5ad9ebd550f5e7cc07',
  'apps/api/src/procurement/xp-budget-held-submission.ts': '12f94a2b6bf27708fff091728403c2143995a31e',
  'apps/api/src/procurement/xp-budget-project-closure.ts': '4487dcd16520844e21be96c9d11e3438626a341c',
  'apps/api/src/procurement/xp-budget-protected-preflight.test.mjs': 'ea443a099e809cca03ffab93ecb9d4818e312e22',
  'apps/api/src/procurement/xp-budget-protected-preflight.ts': '337b18e970f4a6cd38c1d74170624928fce50981',
  'apps/api/src/procurement/xp-budget-revision-evidence.ts': '0f431301d108eb1cf426329acd08b2d2d125b164',
  'apps/api/src/procurement/xp-budget-subcontract-exposure.ts': '99026527035acfec69782e93042ff6a85e389d07',
  // XP-04 proven subcontract releases (#471).
  'apps/api/src/procurement/xp-budget-subcontract-reversal.ts': '7f05946ac7b389bafe0a6e2adbe33f1923028e66',
  'apps/api/src/procurement/xp-budget-terminal-reservation.test.mjs': '50eec24e4d9ae34a17e8cf281e96be5d19e5df2f',
  'apps/api/src/procurement/xp-budget-terminal-reservation.ts': 'e107e9c108f45110ac3fed2c45c7b341d3693468',
  'apps/api/src/procurement/xp-budget-writer-boundary.ts': '8ed7d1edc513224f7b00ff03d0647f630bcf634c',
  'apps/api/src/procurement/xp-budget-writer-cas-drift.test.mjs': '66955cc5ca5dabecdc9ef4c18a6a71e86024a240',
  'apps/api/src/procurement/xp-budget-writer-fence-contract.ts': 'dc0617559482d7d3972bb5423a3c2c54478f2322',
  'apps/api/src/procurement/xp-budget-writer-scope.ts': 'c23a49e45b17f0e9c275b08f769ecc40ca7b2eb9',
  'apps/api/src/procurement/xp-po-lifecycle.ts': 'ec1cc0ca18fc447063c492f48b6f53fefb9fc368',
  'apps/api/src/subcontracts/subcontracts-certification.service.ts': 'f29cb7c997d82bbe3d59caa625b491ae236057c8',
  'apps/web/src/api/finance.ts': '06374b5c4620673a90ca67eb42bee7fd2bdafb09',
  'apps/web/src/finance/ClientFinanceWorkspace.tsx': '1e12e259fce939057938708b4e9bf8cc110fb990',
  'deploy/release-candidate/ci-parallel-rehearsals.mjs': '7cdf9a201b37f0ee9013812e41f6b51419bcf43f',
  'deploy/release-candidate/equipment-successor-preflight.test.mjs': 'e9330aa99ad33074defc105cfe38c4af5aa8e86b',
  'deploy/release-candidate/fm02-legacy-preflight.test.mjs': 'b1c0cbec1242fc064c0e8dbb555a757b10f43181',
  'deploy/release-candidate/fm02-workflow-evidence-preflight.test.mjs': '79db889effd6a669f413fcf665a8e7d72e1eeb55',
  'deploy/release-candidate/historical-schema-test-projection.mjs': 'aed91034aa8f625fde0d32396640826540c34103',
  'deploy/release-candidate/historical-snapshot.mjs': 'cadab8e4acfe88cc28f9deb6f5a364b61b68a91d',
  'deploy/release-candidate/hr-allowance-classification.test.mjs': '9ac215ace1e937132f860bd9163143bfb1fc70a1',
  'deploy/release-candidate/hr-allowance-historical.mjs': '7b8e7923c25ac7e76b3a0baf8170f28729a2761f',
  'deploy/release-candidate/hr-allowance-historical.test.mjs': 'fc02e374b9a7615f4318008e71895c6e8b94dc1b',
  'deploy/release-candidate/hr-allowance-release-contract.mjs': '50547848c7a0348bbe465aca6652c9ed06ba90e9',
  'deploy/release-candidate/hr-allowance-release-contract.test.mjs': 'df2fe5d50b606017446434d0159a80206e376b91',
  'deploy/release-candidate/hr-upgrade.mjs': '3e231364c70d25bcc47b3197e70c9d3c55b0e739',
  'deploy/release-candidate/legacy-fixture.mjs': '8fdabb7e2a0e729ca3413735dfea438f259ee1fc',
  'deploy/release-candidate/receiving-predecessor.mjs': 'e7051557a4e00ca1dd0f3027cfb42e497fd6e13c',
  'deploy/release-candidate/rehearse-migration.sh': '55f69b241966f8561b7098234e2f94dd75840eeb',
  'deploy/release-candidate/schema-contract.mjs': 'bb1a703b11eec5e2e6e2ad455225ef15c6b1595c',
  'deploy/release-candidate/settlement-batch-command.test.mjs': '97e915b1fbcda539b1c89f5d591de915b10b0174',
  'deploy/release-candidate/site-issue-predecessor.mjs': '1f5a06d6ce07009db40865a9eceebf65ced6773f',
  'deploy/release-candidate/ss16-release-contract.mjs': 'ae552247fc4f0fa5429bff7a56e77f9cee33a578',
  'deploy/release-candidate/ss16-release-contract.test.mjs': '878fa696ecb789ced7b4051e0b9b7d6740e04413',
  'deploy/release-candidate/successor-release-preflight.mjs': '0c9e4c8cce7b923ea7542a2c21ba3d7f4331f2ba',
  'deploy/release-candidate/verify-evidence.mjs': '58b48a65db2b8f4a56bef6aaad4cda4554339eda',
  'deploy/release-candidate/xp-billing-release-contract.mjs': 'c847fec1207b09158e706b037aa147a96014ffba',
  'deploy/release-candidate/xp-billing-release-contract.test.mjs': '3c94b6187d10174e63c61f8f11c24de003bb9111',
  'deploy/uat/acc03-billing-r15-callsite-native.test.mjs': 'c88cb99fa28a3259d34cd5b20eeb64ded83399b5',
  'deploy/uat/acc06-asset-period-native-ci.sh': 'bece7a01c4c350a0675eeffd4b1aac28dd39a0a9',
  'deploy/uat/asset-period-reconciliation.mjs': 'dc8d8f83fd7da34b236a8fda93025af3936b6479',
  'deploy/uat/asset-period-reconciliation.test.mjs': '9c8f80e675cdde3e7812119ba9046b8ad531caf8',
  'deploy/uat/hr-allowance-upgrade-evidence.mjs': '2facc9fd1a11d3e0d5acaf1979c864aeda06d0fc',
  'deploy/uat/hr-allowance-upgrade-evidence.test.mjs': '37eb13a0a5eb230214840b0574eb7e4882b12da1',
  'deploy/uat/hr-period-exact-synthetic-native-ci.sh': '98aa160e31242506fc1793a3d6cab59c01c359c0',
  'deploy/uat/invoice-workflow-recovery-browser-fixture.tsx': '5e1af412354d7463c77a80b9a626e0e95accb0e5',
  'deploy/uat/invoice-workflow-recovery-browser.mjs': '6beac8be7a6cf4e11e8f447af928f7c9d1a14afe',
  'deploy/uat/tax-evidence.mjs': '272666425697ab3172fc31e824be4155e010b54d',
  'deploy/uat/tax-source-binding.mjs': 'abd8b3e215c8ea69f784c703a289279b5a29c651',
  'deploy/uat/tax-source-binding.test.mjs': '75a0041edc4b621275ec0b2821df1ce739f069cc',
  'deploy/uat/xp-budget-certification-decision-fixture.sql': '2bc2daa657da806c59a538d37ea7d47dff8e992e',
  'apps/api/src/subcontracts/subcontracts-variation.service.ts': '37e5f1d835ff9aabbe94632bf876247128f8263a',
  'apps/api/src/subcontracts/subcontracts-workflow.service.ts': '48f4c94da40a0c3acb25e0d3e3668ac46266b25c',
  'deploy/uat/xp-budget-subcontract-release-fixture.sql': 'dd6ad36de81da7a5b7a2d22e0c93eb8f23023512',
  'deploy/uat/xp-budget-certification-fixture.sql': '8ebab2e22942f5b346807b1e6c5f17aca9360a09',
  'deploy/uat/xp-budget-consolidated-stage-fixture.sql': '3e2dab64529929f235b8811ecbcf362e03f57422',
  'deploy/uat/xp-budget-consolidated-submit-fixture.sql': '9c1c448ab1c866ccfa1fcc8e98f6e6a011916b69',
  'deploy/uat/xp-budget-migrated-executor.sql': '8eea8f12c2c7cd6eacb605ce5ccddd70be8a75f4',
  'deploy/uat/xp-budget-migrated-native-ci.sh': '4e480503484889495d0dc4502f1ffa77aecefa6d',
  'deploy/uat/xp-budget-migrated-native.mjs': '1cfefa2e395414fb588c869ee8fc72ff9153f2a5',
  'deploy/uat/xp-budget-revision-fixture.sql': 'ff938868c83bad65f9d4e0400dcdd110b0012730',
  'deploy/uat/xp-budget-targeted-sql-discovery-receipt.json': '2a2ad0d2556d5e86e99d621e9ecb37b4872bfa4b',
  'deploy/uat/xp-budget-writer-discovery-api-receipt.json': 'f1ec8c629660a7c4566092bb09a94c7c77ee90d9',
  'deploy/uat/xp-budget-writer-discovery.mjs': 'b91d9422c2c3692b43b6ed7109a9466e4b719e7a',
  'deploy/uat/xp-budget-writer-discovery.test.mjs': '2cba63e8d84c56cac0d3ba2de3b450c4bd98140c',
  'deploy/uat/xp-budget-writer-guard-candidate.sql': '35715855f88fcfcc78c3cfc3926696bfab441939',
  'deploy/uat/xp-budget-writer-guard-fixtures.mjs': '52d3e3a361782229fe8bac78fc793fb7946db201',
  'deploy/uat/xp-budget-writer-guard-native.mjs': '0841d2007c287310fd05f1ceae7a264e1d32c95c',
  'deploy/uat/xp-budget-writer-guard.test.mjs': '1dcdfe48dab4a90b1547f1f8d17076574c9e5e3d',
  'deploy/uat/xp-budget-writer-inventory.json': '00207e2a0ac9d4218810494126e1e25e8779beaf',
  'deploy/uat/xp-budget-writer-inventory.test.mjs': '711e63b0549a6bae58d8903b0298ba405c3f940d',
  // HR-03 held leave entitlement review (#468).
  'apps/api/src/hr/requests/hr03-synthetic-request.controller.ts': '53385d78b043f2b64f0372a6b516fa02dbc880f7',
  'apps/api/src/hr/requests/leave-entitlement.test.mjs': 'f5bd342fe857828ad67ae8c40ac822850f6e1ff4',
  'apps/api/src/hr/requests/leave-entitlement.ts': 'ab072104fbe157aeb4257d322b94456334731ba8',
  'apps/api/src/hr/requests/request-persistence.integration.spec.ts': '60d64ddbd0198956238e780890ce1eb25178325e',
  'apps/api/src/hr/requests/synthetic-site-leave.service.ts': '0ac721d030749287aeede9ec0a4f51f7e6247ca0',
  'apps/web/src/role-ui/hr-leave-entitlement-regression.test.mjs': '640c082b315d6ee29f843f3ebf282a61dcae3a2c',
  'apps/web/src/hr/Hr03RequestPanel.tsx': '4059ac49005b9a0196014746c66c33f382cffbcb',
  'apps/web/src/hr/HrLeaveYearPanel.tsx': 'e94af705237e4e125fe21f5a66568591c59f2154',
  'apps/web/src/hr/hr-leave-year-policy.ts': 'da2dac996cffbbbe9f5be3524261a982a9dfd275',
  'apps/web/src/hr/hr03-request-api.ts': '62a4cf16cb1b6fcf5810fc269c268787bf4cfe03',
  'apps/web/src/role-ui/hr-leave-year-policy.test.mjs': '6285dd5b9540f8670b5ec171a5dbdd3259c3c694',
  'deploy/uat/hr03-leave-year-browser-fixture.tsx': 'ea7f152902eae53da5b0e0f0e6fed49f5b2bc842',
  'deploy/uat/hr03-leave-year-browser.mjs': '3b4e98264f83092dd7545b16a9d292f51cf3dee0',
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
  'apps/web/src/finance/PaymentFinanceWorkspace.tsx': 'd4dd872a1481ef6ca47c767f1bf0ed28bcd1d65a',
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
  'pnpm-lock.yaml': '9ccffaa649355d127a09d310896d3415bd73971e',
  // Browser menu-animation guard (#382) merged with the split-payment fixture (#469).
  'deploy/uat/payment-r15-create-browser-fixture.tsx': 'c2cb609ac3063e8ff9696b722db5da737ec4be11',
  // One runner per historical predecessor (#382).
  'deploy/release-candidate/ci-parallel-rehearsals.test.mjs': '3f361db3565a071ef2cd5f37391d0853074e8b6b',
  'deploy/release-candidate/ss16-recovery-witness.mjs': '0e142a9a59ba1c76ccce3bd5bcfcaae6793c35ca',
  // Held operational Accounting layer and its release contract (#469).
  'apps/api/prisma/migrations/20261222093000_gl_operational_rule_review_queue/migration.sql': 'c6cfee43b5173352a0fa37f6f7788d4fcc1c1c92',
  'apps/api/prisma/migrations/20261222103000_acc_d01_invoice_rule_custody/migration.sql': '930115b7efe779b85cc1fd5dcc8be5ca48570a86',
  'apps/api/prisma/migrations/20261222104000_acc_d01_invoice_validation_writer/migration.sql': '658d3b4430e9f5da7247e6356f74f09e3b2d58d1',
  'apps/api/prisma/migrations/20261223001000_acc05_invoice_vat_allocation/migration.sql': 'd402a2f83f4022489819eaef39ef30c55392460c',
  'apps/api/src/accounting/bank-exact-candidate-core.ts': 'c53f3f832d28770789730df205fdbe2748425fe1',
  'apps/api/src/accounting/bank-normalized-csv.ts': 'b107a86a4d74f86826dd7b6d1b3066ade75583dd',
  'apps/api/src/accounting/operational-accounting-held.module.ts': 'f99031747652cfa827ece5ac742a5705cdcfd75d',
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
  'apps/api/src/accounting/operational-financial-review.test.mjs': 'c579b02769e8cc430c065b06b43a4c54fc62af4e',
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
  'apps/api/src/app.module.ts': '25ea2b6bd517c7325580f5ae0fd4871ff9b1a02b',
  'apps/api/src/site-changes/site-change-contract.spec.ts': 'b52978aff9a24029f541ad4c9e1f77e6ae2928db',
  'apps/api/src/site-changes/site-change-contract.ts': '5619a7111512d6a71c40f2dd72ae6747c858350d',
  'apps/api/src/site-changes/site-change.controller.ts': '2a471ad2704f90e40bd1d63b8f44d60d904308ee',
  'apps/api/src/site-changes/site-change.integration.spec.ts': 'fc92ba1b8b55fc898746a47a3cb3ce761dbbcb13',
  'apps/api/src/site-changes/site-change.service.ts': '99e8eff0c0c282c1619ba840c9be329d09fbe223',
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
  'deploy/production/README.md': '4f53585c4181f8ffcbf3e2b7f674e3bbbc8cbbbd',
  // FM01 exact prospective report deadline and regression sources (#558).
  'apps/api/src/site-execution/site-execution.integration.spec.ts': '33f2e987a656712be8aa148cc89669ef0bbee722',
  'apps/api/src/site-execution/site-execution.service.ts': 'f11a4e3305045f5d602ad8f02f3880c0780140d6',
  'apps/api/src/site-execution/site-report-deadline.ts': 'dd63bd4b6eb1b67f1091e60675cc86cd972a92ca',
  'apps/api/src/site-execution/site-weekly-operational.ts': '7ccb4480148a07d0c0c7f1e5b56fbff8279b1cdd',
  'apps/api/src/site-execution/site-weekly-summary.spec.ts': '071c71d113676ab2528ad274642810e76e1fecdf',
  'apps/web/src/api/site-execution.ts': '7b499d2bb35e69c5e10ffae14be12cb161331d27',
  'apps/web/src/site-execution/WeeklySiteSummaryPanel.tsx': '330a8eb49d7771d9dbc888edc10ff3ec1c8ccaa7',
  // INF05 pinned release and encrypted-copy loopback monitoring (#414).
  'deploy/monitoring/local-health-probe.mjs': 'e8b3f4e5e0e86ef5165d5a8cffaf803187be1b33',
  'deploy/monitoring/local-health-probe.test.mjs': '27fe3d025e105ab6e766264bd1a60047e1745bb5',
  'deploy/monitoring/local-health-incident.mjs': '03068d9781cb2ceb757b3542b9540ce808933f2b',
  'deploy/monitoring/local-health-incident.test.mjs': '8dbe9d92a1a0303b088cb4019c2b3419403cf490',
  'deploy/monitoring/local-health-monitor-runner.mjs': '7dcbfad7548dfee1ec46b151766a64fd1e92fb0d',
  'deploy/monitoring/local-health-monitor-runner.test.mjs': '2c26331cdd1c74b7ace268a0b5009a6057d3a37f',
  'apps/api/src/auth/session.service.ts': 'c6cca950e48ac2d213bccbee1d6edb7e8d2c5a0c',
  'apps/api/src/authorization/store-cover.ts': '6fbf3b075f3dcde317cd4b9142d57db72b2a4407',
  'apps/api/src/projects/projects.module.ts': 'b2ad470f89ecacd8be684ae00d71344057efc0e0',
  'apps/api/src/projects/projects.service.ts': '57284acc6c9ed53c66301d9dd3f76ea08a3bb68f',
  'apps/api/src/projects/store-cover.controller.ts': '7d7d35e19739485871a8f0b6aad9cc70bb6dd791',
  'apps/api/src/projects/store-cover.integration.spec.ts': 'c7039852dd6ff5347c1b77ed5ee4fae51194b2d9',
  'apps/api/src/projects/store-cover.service.ts': '44106ac474ecfd01edecc9dd2894a70c0b6f692f',
  'apps/web/src/api/projects.ts': '1dde4da0a8680b8b86fe0b2780935fb2c20c525d',
  'apps/web/src/projects/StoreCoverPanel.tsx': 'bc7dadc6e2d7705116ff285fadeb7f0cd6008038',
  'apps/web/src/projects/store-cover-policy.ts': 'fb6c9068066706d591137b4b3bf2674a2ff10664',
  'apps/web/src/role-ui/store-cover-policy.test.mjs': 'f2c8661ed3750f63f260b522a593bfef24315c15',
  'apps/api/src/projects/store-cover-duties.integration.spec.ts': 'beb69aa99c595b47436a75344e33254ef0636194',
  'apps/api/src/authorization/project-membership.ts': '25a6ef0d98f158e12dce22574725a3942a290a55',
  'apps/api/src/inventory/material-request.service.ts': '2e95a5e6834a58e5ce01f260e003d139aacd2cc2',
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
  'apps/api/src/administration/identity-admin.service.ts': '59514cc411e151c59f8dce55e2614b9e4e49bdb1',
  'apps/api/prisma/migrations/20261226130000_project_access_last_day/migration.sql': '2dd61805cdd520d0fe57c4e2ebd106946b129dd4',
  'apps/api/src/projects/project-membership-guards.integration.spec.ts': '9ba8546e6223ad1a5b2e2869da58c50df2e70790',
  'deploy/release-candidate/project-access-release-contract.mjs': 'c218c31dd9be1be10f337ae4289a1ff471720884',
  'deploy/release-candidate/project-access-release-contract.test.mjs': '872f0bf546a220fb0ba1133cb823ea8bcf55fae6',
  'apps/api/src/hr/hr.service.ts': 'b68433dcfd8c89d383e2ede816f00f38a4947500',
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
  'deploy/uat/data-master-intake.mjs': '6a35e7c54a61885d29fa89199ef52b6e4b30945d',
  'deploy/uat/data-master-intake.test.mjs': '9614997823d85014223556036ed79a9dbec64fc1',
  'deploy/uat/data-master-staged-plan.test.mjs': 'f67c57aa3d2f4daf807abdaf44e86d685dd9576e',
  // FM01 exact prospective report deadline and regression sources (#558).
  'deploy/release-candidate/fm01-operational-focused.test.mjs': '3bc41d0a5e47f15bb2fa860aa4fb30d1f2dc9dca',
  'deploy/infra/r13-rollback-compatibility.mjs': 'b947e71b3d156fb8e247b05ce4ab2f0d884c6578',
  'deploy/infra/r13-rollback-compatibility.test.mjs': '9f4026fb0973132f1951f1ed165c46a933ebccc4',
  'deploy/recovery/verify-application-rollback.sh': '4c6f20914130a901fb3dd0d2b203da186703b6e0',
  'deploy/recovery/README.md': 'ca49d9a104f5bf46d7af98ba9007f3df7101dd8c',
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
  'deploy/recovery/postcapture-encrypted-publication.mjs': 'ac28aa86903450947120349fe0bbfdb58a8c6323',
  'deploy/recovery/postcapture-encrypted-publication.test.mjs': '2ed05c3b700d3dbc9b3cfb83715f2dd10657fcc1',
  'deploy/release-candidate/postcapture-publication-regression.test.mjs': '07743d079700a603c8ae68237ef1061213f63497',
  'apps/api/src/administration/administration.service.ts': 'da12b187b1ab8cb628efa16e2eb444fd5e504d31',
  'apps/api/src/administration/number-sequence.integration.spec.ts': '665684cbaafd9cdb5cc9aa62768ec3bbf405e341',
  'apps/web/src/admin/NumberingPanel.tsx': '2d955fd0d8340d967a9a28b32bf5ff72924fb2ce',
  'apps/web/src/admin/numbering-policy.ts': 'b51816ae075431091b39a3db814672a08f1754bc',
  'apps/web/src/api/admin.ts': '450ffa7b1cd468ba2cfb267fd190d0e8b3ce84c0',
  'apps/web/src/role-ui/numbering-policy.test.mjs': 'e266042b13751c8b6b84b04d2c7f90985cd7ca0a',
  'apps/web/src/api/documents.ts': '2593beaec33f48ed6cb9702c1b2ebaa66f7120d6',
  'apps/web/src/documents/DocumentsPanel.tsx': '3cecf021db239e7cd808603648731488229dcab2',
  'apps/web/src/documents/project-document-policy.ts': 'c913522184b63eb37a8793b3309270aa15bfcdba',
  'apps/web/src/role-ui/project-document-policy.test.mjs': 'f9f2a94877b565781e2c76496f3cf793baafa1c4',
  // #590 review part R2: upload batch through a reconnect, in a real browser.
  'apps/web/src/role-ui/documents-reconnect.test.mjs': '578c30978fd91e8a5c75a65ee48c8299a6bc6fb9',
  'apps/web/src/role-ui/mounted-page.mjs': '9f31a280f1c191814584d9a944a61bdc9f1a8c27',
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
  // Browser menu-animation guard; test fixture only (#382).
  // Dependency advisories and whole-API route protection (#472).
  'apps/web/package.json': '07c7b25f54e78e03b3b95b78aff17b454b07e80d',
  'deploy/uat/gl04-gl07-source-assurance.mjs': '948609f9a2dd03bcc5c708b9dfab67e92fdad550',
  'deploy/uat/gl04-gl07-source-assurance.test.mjs': 'dbad7ff1a11b209a07b4c7d83fb62f0c1dfff0ee',
  // XP-04 full order cost allocation (#471).
  'apps/api/src/procurement/xp-budget-charge-allocation.test.mjs': 'e79436d3a2cef7cefdc21c414b98ad98aaa1da24',
  'apps/api/src/procurement/xp-budget-charge-allocation.ts': 'a69fb69c4ff9a79d78b334ad1807e73ed26cd982',
  // Finance, payroll and leave functions with their release contract (#469).
  'apps/api/prisma/migrations/20261226010000_payment_cheque_lifecycle/migration.sql': 'be0e18491896a1f22fc0391a162b5858981e43fa',
  'apps/api/prisma/migrations/20261226020000_petty_cash_funds/migration.sql': '19474c47b2558d920ba8a5e447e4e10c2b925e72',
  'apps/api/prisma/migrations/20261226030000_supplier_advances/migration.sql': 'db7bb45647a5c4b16eb58381ba178d644239c011',
  'apps/api/prisma/migrations/20261226040000_bank_reconciliation/migration.sql': 'f1bcb89fb97987b5c0294ae0224cab18b3acf9b5',
  'apps/api/prisma/migrations/20261226050000_hr_payroll/migration.sql': '31652e70f942cbe629a732125e526bad3be43462',
  'apps/api/prisma/migrations/20261226060000_reimbursements_and_payment_plans/migration.sql': 'b4f59c79c286b55549a4491d404233b16e943536',
  'apps/api/prisma/migrations/20261226070000_hr_request_permissions/migration.sql': 'ab54e399e70e17b4bcbde94e0c45d84c3b91cc40',
  'apps/api/prisma/migrations/20261226080000_bank_reimbursement_matches/migration.sql': 'ae19778c41e20bb0bad72da6eea7e343474091e2',
  'apps/api/prisma/migrations/20261226090000_petty_cash_returns_and_handover/migration.sql': '222ab3278917394107ea8ac46a49b8143208fa83',
  'apps/api/prisma/migrations/20261226100000_certificate_plans_and_manager_leave/migration.sql': '9de0f726c999e8bcb751e24a0f70006aa39dcce3',
  'apps/api/prisma/migrations/20261226110000_bank_matches_and_payroll_lock/migration.sql': 'dc2355b8d19f5e8cd7ab3e3d96e9db2ace3d5284',
  'apps/api/src/finance/bank-reconciliation-contract.test.mjs': '9098218ded43469b10a6def48cfedf21ae0c8a1f',
  'apps/api/src/finance/bank-reconciliation-contract.ts': '0f2a377c34d93fc6272bec2710adc044539c3043',
  'apps/api/src/finance/bank-reconciliation.controller.ts': 'd5d7e9375960f5ea1190f89b1407b9151b136399',
  'apps/api/src/finance/bank-reconciliation.integration.spec.ts': '8194c845746cb710e6faaa6ad37ab5bef366bd49',
  'apps/api/src/finance/bank-reconciliation.service.ts': '9838a26691cbbb199469385d0269cad3ecb8998b',
  'apps/api/src/finance/finance-step.ts': '2ac4802399389dd7955ebbdf43c747f43279c74d',
  'apps/api/src/finance/finance.module.ts': '6e527f9c66adbed7b78f5159c6f3e38968a8cc2e',
  'apps/api/src/finance/payment-calendar.controller.ts': '9f547a1a42c9e9889399d3161c6c9200efa0c0c9',
  'apps/api/src/finance/payment-calendar.service.ts': '5837ece42f55e9d31b82bf46356fe412ec78923c',
  'apps/api/src/finance/payment-calendar.test.mjs': '22676453f1c92269161572e74befd8653aacd0da',
  'apps/api/src/finance/payment-calendar.ts': 'fdef8465632a36b8cafc92e6ff615b0b468c722d',
  'apps/api/src/finance/payment-cheque-contract.test.mjs': '3143bd05ed41073c441adafb4e68267d1e80c188',
  'apps/api/src/finance/payment-cheque-contract.ts': 'ce1a60008ca6efdff6faf60a87c223a3cf096687',
  'apps/api/src/finance/payment-cheque.controller.ts': 'a6a9af30e20aeaa5056f184a526bb85d1d4c6841',
  'apps/api/src/finance/payment-cheque.integration.spec.ts': '3fdd6fafef918f572078035586bd5df94f42691e',
  'apps/api/src/finance/payment-cheque.service.ts': 'e1a9478279059484601c86a8654fd1f398098ab2',
  'apps/api/src/finance/payment-plan-certificate.integration.spec.ts': '9d5ca1e4b816714f6a80b0c9de69aae3e7b5e421',
  'apps/api/src/finance/payment-plan-contract.ts': '58316b06fdefa979995e56f5d843a2b1374a88b8',
  'apps/api/src/finance/payment-plan.controller.ts': 'c910c8d1abd3c8c1e3e87142373a816f90ce1e18',
  'apps/api/src/finance/payment-plan.integration.spec.ts': '510ea681f14a0fbc49ea294850fbb99022e68f1c',
  'apps/api/src/finance/payment-plan.service.ts': 'd7fdcd50f3ddc442d0ec31f215373ef17f26d74e',
  'apps/api/src/finance/petty-cash-contract.test.mjs': '87e8652faf7b4a325f9fab7ac4190e69f168c3d5',
  'apps/api/src/finance/petty-cash-contract.ts': '42c062dca0f8d2d46ff8603bd85355f358c5c60a',
  'apps/api/src/finance/petty-cash.controller.ts': '16849da47c0a198005802e54a0d100b5c023eb5e',
  'apps/api/src/finance/petty-cash.integration.spec.ts': '8359df7dcac076cb837cf534d4810d69f900f42f',
  'apps/api/src/finance/petty-cash.service.ts': 'b98992d5d84159494b4c4426338679d46c41ba21',
  'apps/api/src/finance/reimbursement-contract.ts': 'd8cccda4f0178dcc195b10dfec768ef8305dd6f7',
  'apps/api/src/finance/reimbursement-plan-contract.test.mjs': '04255afca83d0aee5e040c9648e49fa813cf85fd',
  'apps/api/src/finance/reimbursement.controller.ts': '461db16bc76667bd179ab54fd744af3c99b4512a',
  'apps/api/src/finance/reimbursement.integration.spec.ts': '3970e86c4a7a7268b48e4ffcbc4bfdc025b27bf0',
  'apps/api/src/finance/reimbursement.service.ts': '42f4871c7ed03bc32128ea409c4b3140d95249a0',
  'apps/api/src/finance/supplier-advance-contract.test.mjs': 'd20ead1a4fbddbd1ea822b8d9e244067fcfff722',
  'apps/api/src/finance/supplier-advance-contract.ts': 'af068af1257237d5f8668c33a21daa9600962bb0',
  'apps/api/src/finance/supplier-advance.controller.ts': 'a2f7462ed917cdbf52a0955b9f0da7fe3c8a5be9',
  'apps/api/src/finance/supplier-advance.integration.spec.ts': '496012a5aa1ae8124516542d0e921b51876497e8',
  'apps/api/src/finance/supplier-advance.service.ts': '90cb87fb20ff03ab3c99b1fa281ee03d26389bdf',
  'apps/api/src/hr-requests/hr-request-contract.test.mjs': 'fc60bc5f72d70b6868aeb4e107209f30aabba7f8',
  'apps/api/src/hr-requests/hr-request-contract.ts': '1f556c3c5a55a143e8f159799b0c71db384d4343',
  'apps/api/src/hr-requests/hr-request.controller.ts': 'aa31f88597310faad4866684abd21631702f0362',
  'apps/api/src/hr-requests/hr-request.integration.spec.ts': '20e737d7dad05d2a051cc3573e09ffdab6108519',
  'apps/api/src/hr-requests/hr-request.module.ts': '9319a7ae136b18e734533941952b0c7973f4a037',
  'apps/api/src/hr-requests/hr-request.service.ts': 'b3fdf69b8e54978d0b0c9fb1a73f2b94dce1ba51',
  'apps/api/src/hr/hr-input.ts': '8c4545121058c5dae6226d1c4ddf11c932b77e4d',
  'apps/api/src/payroll/payroll-approved-time.test.mjs': '7bd650612666c73db81b8f8b8abcd24ef050f073',
  'apps/api/src/payroll/payroll-approved-time.ts': 'e8d25939a846c0d7d07f920881d3d634cba70038',
  'apps/api/src/payroll/payroll-bank-transfers.ts': '1019fcf3aa79d6cfcea681fc89312f4c4248d362',
  'apps/api/src/payroll/payroll-calculation.test.mjs': '5340554f78393c9a77c3356340d4a302bef1f36f',
  'apps/api/src/payroll/payroll-calculation.ts': '67dc9e176870a8bc929bbef4f59a106c042a05ad',
  'apps/api/src/payroll/payroll-contract.ts': '249bdbe450e3f67f10ef63d30c24a61f1d1a6f88',
  'apps/api/src/payroll/payroll-corrections.ts': 'c21755dea133ab70fca568467214849ae109a2c2',
  'apps/api/src/payroll/payroll-labour-cost.test.mjs': '3b19f846cddf1fa59ae82f7074ede634a71496e5',
  'apps/api/src/payroll/payroll-labour-cost.ts': 'b332db35df5f341a024aed0eb43e477d9913090c',
  'apps/api/src/payroll/payroll.controller.ts': 'bd7c6084f16a0bde3c95dcd30d6cf76b6b0185a4',
  'apps/api/src/payroll/payroll.integration.spec.ts': 'b5503e8af4abb836fb71d6957fab83f1fb6d8b8b',
  'apps/api/src/payroll/payroll.module.ts': '2a71163b2f71e62209eda7c7d19e4ce73cd7105a',
  'apps/api/src/payroll/payroll.service.ts': '38327a912d14c4cb2e64df12142e69748b289da9',
  'apps/web/src/AdminConsole.tsx': 'b1ac9ff81f3542bb1eacc68c573f2146ae8b6203',
  'apps/web/src/finance/BankReconciliationWorkspace.tsx': 'f52128377f5449083edd863557de1d5db4b25bf3',
  'apps/web/src/finance/EvidencePicker.tsx': '28468790bd45931e411a88be69917fd90ea9dba8',
  'apps/web/src/finance/PaymentCalendarWorkspace.tsx': 'f8cfa168af71aeb2bb2efba64e45af70a74025a2',
  'apps/web/src/finance/PaymentChequePanel.tsx': '2088804c7a76ace776e45bd0fa5866b636147f8b',
  'apps/web/src/finance/PaymentPlanWorkspace.tsx': 'aa5e692f9dd16ffccdd512f90ffe9c87ce562de6',
  'apps/web/src/finance/PettyCashWorkspace.tsx': '35be736dbc237b0c4f1501c7c55ff1f8d426a983',
  'apps/web/src/finance/ReimbursementWorkspace.tsx': '9ac6f0805254f405858d3907bc602e3a499ccf6d',
  'apps/web/src/finance/SupplierAdvanceWorkspace.tsx': 'dc1ffc75d0f3e0f91a4857940b0260b7b68a0d15',
  'apps/web/src/finance/bank-reconciliation-policy.ts': 'b555298a35344adea55b98b9afd94a94d7779737',
  'apps/web/src/finance/finance-step-ui.tsx': '80386da2a6903b72df5ea2522e3ece91fc1a84f1',
  'apps/web/src/finance/payment-calendar-policy.ts': '6e5a9043a7388625e946efa65ada915003bdef55',
  'apps/web/src/finance/payment-cheque-policy.ts': 'e5fa13592a8e0646d0396028eb7ab193439f9bc2',
  'apps/web/src/finance/payment-plan-policy.ts': 'fc80d4717e4736ccd670f0b5bd39093c54f32032',
  'apps/web/src/finance/petty-cash-policy.ts': 'a60572d69c3cf4c5457f60be6a1f0bc2e0d28cb0',
  'apps/web/src/finance/reimbursement-policy.ts': 'e4016e86f27bd4a974b3cf9bde0387e80d5f41b9',
  'apps/web/src/finance/supplier-advance-policy.ts': '6c223db7729c35ca4e5d87730dd70dd34f22fede',
  'apps/web/src/hr/LeaveBalances.tsx': 'a9d3b970bd7c5eb1a4f47860d6ed09c5db91b11e',
  'apps/web/src/hr/LeaveRequestWorkspace.tsx': '647e19ca9d929e7dbf92f41b25a7abd61d8b6ef1',
  'apps/web/src/hr/leave-balance-policy.ts': 'baac2f383234a9f9fc93ef5d5b0d4fd0cd1d5c14',
  'apps/web/src/hr/leave-request-policy.ts': 'ba737f08e0c347c5b1bf1b6f531e0e6b2a1ed481',
  'apps/web/src/payroll/PayrollWorkspace.tsx': '7abc9382878ad9fce9b05c588c8cbbbf8afca5b0',
  'apps/web/src/payroll/Payslips.tsx': 'b1fbfbbbe6806ad219b87eab0dc25edf684b68eb',
  'apps/web/src/payroll/payroll-policy.ts': '1968929005ecb34537a2b7c19628ca778e249af2',
  'apps/web/src/role-ui/bank-reconciliation-policy.test.mjs': 'd236b71cab98a155f097862838354e5ec2bbcdc9',
  'apps/web/src/role-ui/leave-request-policy.test.mjs': '2f21a06f43bcdf44d433d7445685897efc18afa6',
  'apps/web/src/role-ui/payment-calendar-leave-balance.test.mjs': '47081d173ce02faf22f156c98435ea8441f35a06',
  'apps/web/src/role-ui/payment-cheque-policy.test.mjs': 'cdc344137a669f820f77071f7b76afa8c42a2b5b',
  'apps/web/src/role-ui/payroll-policy.test.mjs': 'c0e1f11e05faa02b141b17fcb309df21499d484a',
  'apps/web/src/role-ui/petty-cash-policy.test.mjs': '07ac23797eeb8c5a93edaa4def124cdeeae25458',
  'apps/web/src/role-ui/reimbursement-plan-policy.test.mjs': '746910f487233ab0dbff8c09da2b1c97f7c162ff',
  'apps/web/src/role-ui/supplier-advance-policy.test.mjs': 'd16e61e4971e8dfdbda6d6368aecb8458fd86ff5',
  'deploy/release-candidate/business-functions-release-contract.mjs': 'a694b4f769c4b4e962aa14093f7b76f81110c82d',
  'deploy/release-candidate/business-functions-release-contract.test.mjs': '545e3c2861e35d78d8155dd66312a95b6d49a780',
  'apps/api/src/budget/project-summary.integration.spec.ts': '30e85177ed56b46694361133f386464171c013fd',
  'deploy/release-candidate/xp-billing-rehearsal-runtime.sql': '2d505dad7917aeae3da840fff622622363e5e1e4',
  'apps/api/prisma/migrations/20261226120000_ledger_entries/migration.sql': 'b24d77403ce784ced18c0f4e751f833ac48362ac',
  'apps/api/src/accounting/ledger-entry-contract.test.mjs': '37614ea65dadcb11a1f28f73673a24ca95c4d2da',
  'apps/api/src/accounting/ledger-entry-contract.ts': '2cc56c7d0b5ff4945f0d1bd2899f46755c383d13',
  'apps/api/src/accounting/ledger-entry.controller.ts': '82635816bd1c4437e32da1a1e21e2c01b8fd7b06',
  'apps/api/src/accounting/ledger-entry.integration.spec.ts': '6dc088800f98b4034492dc134a82b300f22c07d0',
  'apps/api/src/accounting/ledger-entry.service.ts': '967fc9921ebfc00a3140e8db314daa959b9944ba',
  'apps/web/src/accounting/LedgerEntryWorkspace.tsx': 'e15867eb8e49b166974c64da6d1e1086a763daa0',
  'apps/web/src/accounting/ledger-entry-policy.ts': '121dc9b30e1ee5771e2e3ac5d95922f48188bb81',
  'apps/web/src/role-ui/ledger-entry-policy.test.mjs': '36729e1d8d55f90183fa3db46e133929c34e3071',
  'apps/api/prisma/migrations/20261226180000_ledger_books/migration.sql': 'd6c25a99fb993f41dd8e087614aed9f34d4590b3',
  'apps/api/src/accounting/ledger-book-contract.test.mjs': 'f105fea81d0b1c5f89fd33b7f30705d1e6dfb3d5',
  'apps/api/src/accounting/ledger-book-contract.ts': 'cd45cc45a2596b7ce1f0a146afded5f962245ef9',
  'apps/api/src/accounting/ledger-book.controller.ts': '5941c0babf22c1f361e71051ce624b21169b57fb',
  'apps/api/src/accounting/ledger-book.integration.spec.ts': '8125e315e8c5800355911f5fcaba466b9ed0605a',
  'apps/api/src/accounting/ledger-book.service.ts': 'efcc13e4ea9812a274ea9ce1ff1fe495b5c605d5',
  'apps/web/src/accounting/LedgerBookWorkspace.tsx': 'e3d4346da55255854fcf25949db795f5b24e08fc',
  'apps/web/src/accounting/ledger-book-policy.ts': '5dc0401c41f620f3e847c036de1da84c2391819c',
  'apps/web/src/role-ui/ledger-book-policy.test.mjs': '9dbd1b8fffb86042e8a4d5c624191c0184f204a0',
  'apps/api/prisma/migrations/20261226190000_hr_deadlines/migration.sql': '1d0b836f67652c20a501f8f40cb88d7ca1d41b6b',
  'apps/api/src/hr-requests/hr-deadline-contract.test.mjs': 'd620f498b7ce9f9e6fbd594c5f29bf82bd26aeda',
  'apps/api/src/hr-requests/hr-deadline-contract.ts': '6794a18c338c47a0130908ab1623371eaf98e981',
  'apps/api/src/hr-requests/hr-deadline.controller.ts': '593edd90716a86ea13d6bbda5041bb1a293e8321',
  'apps/api/src/hr-requests/hr-deadline.integration.spec.ts': '696ff897e04eebd9af26d5b6b5a8a3de20376d99',
  'apps/api/src/hr-requests/hr-deadline.service.ts': '989ac3131d65e78f017c84c32d85700ec43d0050',
  'apps/web/src/hr/HrDeadlines.tsx': '219cd2cbdc99daf15c93027d301ea3b2c4019150',
  'apps/web/src/hr/hr-deadline-policy.ts': '3d01817b598810df9a0086b1902ee69271d3dc09',
  'apps/web/src/role-ui/hr-deadline-policy.test.mjs': '8ddaea76c734fd85ff48957dff38b1e5c5cb4de1',
  'apps/api/src/hr-requests/hr-month-report.test.mjs': '933905fcfbe60ab682d0bb12861e2dd072a96ea0',
  'apps/api/src/hr-requests/hr-month-report.ts': '840a11108d315728c6a79bfd0f3433eca6b50fad',
  'apps/web/src/hr/MonthReport.tsx': 'b0e145090274795bf58e5d22f470b0146d7440bf',
  'apps/web/src/hr/hr-report-policy.ts': 'edee2ab58f0445b83c98b8e8f0f3b1684bf87e3f',
  'apps/web/src/role-ui/hr-report-policy.test.mjs': '7bb1a7d058dd8a075a6a8bb245b6c8bcdd6a54f1',
  'deploy/uat/hr-round2-lifecycle-browser-fixture.tsx': 'cbed89be6fa397d2cc442a15e898078b37580079',
  'deploy/uat/hr02-attendance-browser-fixture.tsx': 'bae1fc31617250c0e8ca4e677d5c38da0980f815',
  'apps/api/prisma/migrations/20261226200000_hr_departures/migration.sql': '8895d5d05fc42012187c1720647975a7bb5ff79b',
  'apps/api/src/hr-requests/hr-departure-contract.test.mjs': '1ee2d28a1c0df842599e8ac30b7b74e1c5aeea3c',
  'apps/api/src/hr-requests/hr-departure-contract.ts': '6406c340a4c2ce91cfbcf61e101863ca46e0ae3d',
  'apps/api/src/hr-requests/hr-departure.controller.ts': 'c5b4ab277b00ce67fe00380c3e519b9cc350d1a0',
  'apps/api/src/hr-requests/hr-departure.integration.spec.ts': '7130d179f34aaefa8f5e7bfe071d9241a63cc874',
  'apps/api/src/hr-requests/hr-departure.service.ts': '55ba33ffe3d610ef675aceb31e3690982de9d663',
  'apps/web/src/hr/DepartureChecks.tsx': '8205b71ddf4ef1397f5a40100e1e2301daec8f1d',
  'apps/web/src/hr/HrDepartures.tsx': 'aaa6fad72b267090d1096aedcaaeb6c21771b947',
  'apps/web/src/hr/hr-departure-policy.ts': 'ea578a2e8e64c85a0ef99cd7ebd44cbad30449e4',
  'apps/web/src/role-ui/hr-departure-policy.test.mjs': '4472b82a1d0856301b9a13dba15285a907d868b9',
  'apps/api/src/payroll/payroll-review.ts': '678aedd2dd4e4df01e969c83e4d7004a31080126',
  'apps/api/src/payroll/payroll-review.test.mjs': '6f07d2d7adac53167fcaf4ae72ae6a2cee8cb42b',
  'apps/api/src/payroll/payroll-review.integration.spec.ts': '3deb53cb9fd0e9d5880b246de19595425bf1b339',
  // Supplier invoice hold and release (ACC03.3).
  'apps/api/src/finance/supplier-invoice-hold-contract.ts': '5b83d2bf4eecfed128c4df5ff3133cc104777da4',
  'apps/api/src/finance/supplier-invoice-hold.controller.ts': '392165b5155fdc2d7926e765093733bec288f4f1',
  'apps/api/src/finance/supplier-invoice-hold.integration.spec.ts': 'f0793e4e06848d008f5e78009d836b7a3e00fc60',
  'apps/api/src/finance/supplier-invoice-hold.service.ts': 'ca75aa4176ed5907c9a83d67799b0249fede1374',
  'apps/api/src/finance/supplier-invoice-hold.spec.ts': 'b5a48261856f1dfd1e3f0806e0d985b391e6aad2',
  'apps/web/src/finance/InvoiceHoldWorkspace.tsx': '34579cb2cfa73484e5cb5dac4d66391491f26b59',
  'apps/web/src/finance/invoice-hold-policy.ts': '4b718979f12fc7fcc540a708c4cdb63e9a82bdd4',
  'apps/web/src/role-ui/invoice-hold-policy.test.mjs': '57b61340d8501d6439849d02786a526aeb693aea',
  // Proof of payment and failed transfers (ACC04.1-ACC04.2).
  'apps/api/src/finance/finance-event-chain.ts': '0e90395c36fc7744447e8add8429912ebfe89371',
  'apps/api/src/finance/payment-proof-contract.ts': 'f361890ee7859a8f9e1072439409e399541afaa6',
  'apps/api/src/finance/payment-proof.controller.ts': '87fc87e1bc2f049b1c63b8721d98f4d9aac8e787',
  'apps/api/src/finance/payment-proof.integration.spec.ts': '980deaf96345024a14acbd3b28713a67f5d322ef',
  'apps/api/src/finance/payment-proof.service.ts': '48ed3eb1a565d447b6f99ecccd13e2c52e0641df',
  'apps/api/src/finance/payment-proof.spec.ts': '62468f1f56d4898816c740f8882d3c3c01046486',
  'apps/web/src/finance/PaymentProofPanel.tsx': 'c151de2af44fc2e0c2a264f407ea2cd8cd722e52',
  'apps/web/src/finance/payment-proof-policy.ts': '5c8b0c6a24ac71df6cd0c206d3fd56958ac2880a',
  'apps/web/src/role-ui/payment-proof-policy.test.mjs': 'ed4f90426340c2dd284892f091f629d3ceb42958',
  // #590 review F7: tax, receipt and accountant evidence authority.
  'apps/api/src/finance/finance-evidence-access.ts': '256ea12db2d2dd42b3dfee2ca555111dbee76568',
  // Tax records and monthly tax reports (ACC01.3).
  'apps/api/src/finance/tax-record-contract.ts': '693867c1629736a4adb4cbf9868a7e296c8f5665',
  'apps/api/src/finance/tax-record.controller.ts': 'f1a5c43e67b17b8442f4628caa6febcc5d335caa',
  'apps/api/src/finance/tax-record.integration.spec.ts': '9ba87f3f6142b9da1e7f5e313067fab1a12a2871',
  'apps/api/src/finance/tax-record.service.ts': '8bd8dfa0a544bff973c50b6614e9fb452afc9443',
  'apps/api/src/finance/tax-record.spec.ts': 'd496bf62599bef58df082e5709aa34de88e478a3',
  'apps/web/src/finance/TaxRecordPanel.tsx': 'a3c9fc9b78adf6cc91cdb8f445e072cc4cd6aaa8',
  'apps/web/src/finance/TaxReportWorkspace.tsx': '420565ef2aa280f6a283820e848a629b63793f03',
  'apps/web/src/finance/WithholdingCertificate.tsx': '3933fec70aa50c63aa5b0ec6a2ccee8f7102bc0e',
  'apps/web/src/finance/tax-record-policy.ts': '968447628c179c8a5a4bbb1e4a060b018adf02f9',
  'apps/web/src/role-ui/tax-record-policy.test.mjs': 'd490bfbd5e9889b11593e70104da73cc008549d1',
  // The accountant's monthly file (ACC01.2).
  'apps/api/src/finance/accountant-file.controller.ts': '6512c76cb379dae9170b6e2bf9174340c040dbad',
  'apps/api/src/finance/accountant-file.integration.spec.ts': '289742c00d5c017e3d665e22dd0a49d923f2edb9',
  'apps/api/src/finance/accountant-file.service.ts': '28eebff18fe577fdffaed0c775555732888ed2ef',
  'apps/api/src/finance/accountant-workbook.spec.ts': '140d646106e0531b338bc662722cb85cab6335a7',
  'apps/api/src/finance/accountant-workbook.ts': '5f15488d8a7528e78f9d7888eae5bbef9a9c2733',
  'apps/web/src/finance/AccountantFileWorkspace.tsx': 'c3eeec63f2ba41e3dc07c91d90864f8d57ecc6df',
  'apps/web/src/finance/accountant-file-policy.ts': '0d6cd275d6ab13145bbc735d4128678cc3f58e99',
  'apps/web/src/role-ui/accountant-file-policy.test.mjs': '1c59454a02b43eaf92bd47b83c0ed7ad623d96d0',
  // Customer receipt evidence (ACC16.5).
  'apps/api/src/finance/receipt-evidence-contract.ts': '1b9ce7121f1e2ca143721c6f58c9cc7764f2e482',
  'apps/api/src/finance/receipt-evidence.controller.ts': '744c2dceb525968f25e9677a7dbebd99e769517f',
  'apps/api/src/finance/receipt-evidence.integration.spec.ts': '967347d8e487a15120f1b076c91fcad7c4b75a38',
  'apps/api/src/finance/receipt-evidence.service.ts': '911ca99d44de1dc62d3aa191d301465f317e255a',
  'apps/api/src/finance/receipt-evidence.spec.ts': '84cf6002c5398a5a5c9486ef65aefd21a19d47e7',
  'apps/web/src/finance/ReceiptEvidenceWorkspace.tsx': 'efae92a1655fe4e951b5b791b66ef1fc5600783b',
  'apps/web/src/finance/receipt-evidence-policy.ts': '5bc9fb34dbf25268a39c12f8cb447f750efe135d',
  'apps/web/src/role-ui/receipt-evidence-policy.test.mjs': 'ef44883238a0cc4b7aa25c3ba10711a61a9e25c8',
  'apps/web/src/payroll/PayrollCompare.tsx': '4dbcdd48b67ac89dc285de4c3b39244f6a77356b',
  'apps/web/src/payroll/payroll-compare.ts': 'b1994c649664fa1d6574878ecf11fe0dcb391f01',
  'apps/web/src/payroll/payroll-words.ts': '9f67770dfe2ff501e94bcd0fcd008f4a893bede0',
  'apps/web/src/role-ui/payroll-compare.test.mjs': '1586201ca15960f94feb3bedbaae7ab8b7ed5f38',
  'apps/web/src/role-ui/payroll-words.test.mjs': 'ed56631065576237d8e1eec2521c3b2c84161b1d',
  'apps/web/src/payroll/PayrollMonth.tsx': '0d3e9d86c09aabfea1114e0a918900c3ab35ee3d',
  'apps/web/src/payroll/payroll-month.ts': 'e65924d0a7a3fb56a29e9d7f63db54790107c97e',
  'apps/web/src/role-ui/payroll-month.test.mjs': '4c7712388471ebd92ad8be6e554770737eec122f',
  // Employee self-service (queue 11).
  'apps/api/prisma/migrations/20261227010000_hr_corrections/migration.sql': 'a6a04350d25f408468ac892ef624a451983edd21',
  'apps/api/src/hr-requests/hr-correction-contract.test.mjs': 'c1c87fadd66900683c54c1b7324639f49be2124e',
  'apps/api/src/hr-requests/hr-correction-contract.ts': 'c0c316829564b680d2c5c47d188892254a86fe36',
  'apps/api/src/hr-requests/hr-correction.controller.ts': 'e6df588ba7b1ddc439dd54ff63842dd5e83de6c3',
  'apps/api/src/hr-requests/hr-correction.integration.spec.ts': 'd3e20648fea5b411400443e21ca14c670efff4eb',
  'apps/api/src/hr-requests/hr-correction.service.ts': '468802e3beaed07a9b4efcd384f3a38db7fd20d8',
  'apps/web/src/hr/CorrectionRequests.tsx': '9c18f3d847d65cb0dfe72912604523a1909ef082',
  'apps/web/src/hr/hr-correction-policy.ts': '7cd2d881ed365134a9dafb183f0ce360bcc79395',
  'apps/web/src/role-ui/hr-correction-policy.test.mjs': '9768712466f37be26312ddc6eaee55012c1b4a4c',
  // ACC15.1 other income.
  'apps/api/prisma/migrations/20261227020000_other_income/migration.sql': '7dc5cb4d2cf733dedc892428191fededc84c0c92',
  'apps/api/src/finance/other-income-contract.test.mjs': '0d0bb236c74559a86292c8e96a0ce8e6db0f452a',
  'apps/api/src/finance/other-income-contract.ts': '7878ddbd3cad9e706d84f70f2a82bc31e01ddf67',
  'apps/api/src/finance/other-income.controller.ts': '55121db779e152a04c4f83ef3e97e49097c31428',
  'apps/api/src/finance/other-income.integration.spec.ts': '60d1411d9296a7b4094b3a91935699859dcc4c1f',
  'apps/api/src/finance/other-income.service.ts': '6c4ef31cb57715ccb486b4eafc80f0fa96e03b33',
  'apps/web/src/finance/OtherIncomeWorkspace.tsx': '90825543ceef679a209f5cf6e8ffe6c4ebd7e117',
  'apps/web/src/finance/other-income-policy.ts': 'ee21400b3f44cabe23c26eae887a268dbada9618',
  'apps/web/src/role-ui/other-income-policy.test.mjs': '8b9ba497864cf3735fccc0fe4ab19015ead0ba54',
  // ACC15.1 company borrowing.
  'apps/api/prisma/migrations/20261227050000_company_borrowing/migration.sql': 'fc086d9fa3b5930d23f8726ce9ff0eba4813a9fd',
  // #590 review F6: bank matching integrity.
  'apps/api/prisma/migrations/20261229010000_bank_reconciliation_integrity/migration.sql': 'b0d27fd93522100cc9b55a15dd05933e1f7b3de7',
  'apps/api/prisma/migrations/20261229020000_hr_review_corrections/migration.sql': '765553d7debb5bd6466853d1dd8358f733e61120',
  'apps/api/src/finance/company-borrowing-contract.test.mjs': '7fdc6a1828165cb5832710976bfc1b950afe9ef2',
  'apps/api/src/finance/company-borrowing-contract.ts': 'ca25eaa328aa27108244f41c357a1edcad012ed5',
  'apps/api/src/finance/company-borrowing.controller.ts': 'f9d3463b5dee8a7a27c466693f041a31b791f89f',
  'apps/api/src/finance/company-borrowing.integration.spec.ts': 'c5fc90fe2fe73935a3f08d8b9f12a681f637ddb6',
  'apps/api/src/finance/company-borrowing.service.ts': '597c298c0c0533eff6febf94927fa19d6a712dda',
  'apps/web/src/finance/CompanyBorrowingWorkspace.tsx': '3442905f13479989535c4f3a3289a58aa1ec0355',
  'apps/web/src/finance/company-borrowing-policy.ts': 'ed0f80ffea179f0bfadc512ae6152179def6103a',
  'apps/web/src/role-ui/company-borrowing-policy.test.mjs': '05d3e192a84d31881cd93d826546d3d0184ead94',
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
  'apps/api/src/authorization/xp-runtime-role-preflight.ts': 'c56003348e7dfedb616a277a7fc02c8223fd3ede',
  'apps/api/src/authorization/xp-runtime-role-preflight.spec.ts': 'abbecf4f67f0969d4e765f9ebf2e84d43c7e40a1',
  'deploy/release-candidate/ci-held-runtime-grants.sql': '16343d0c5012630839b9c462494da32f9e822652',
  'deploy/release-candidate/main-business-upgrade-rehearsal.mjs': '9c3f62c809e3fad6a89e10533950c02ab90a137d',
  'deploy/release-candidate/main-business-upgrade-rehearsal.test.mjs': '3eaf00063e2b1742d45d002384ce53ffed19ccb3',
  // #590 F9: bank reconciliation menu matches its API.
  'apps/web/src/role-ui/admin-console-bank-reconciliation.test.mjs': '93d78832213b81a779b33c64bfaba73e196e476e',
  // #590 review R1: symlinked operator checks.
  'deploy/recovery/encrypted-copy-evidence.mjs': 'd20495c5238f59d20c1126b9ca70d5f20617ed41',
  'deploy/recovery/encrypted-copy-freshness.mjs': '19d057d067caacef136bc795e99387e04a1f4a7f',
  'deploy/recovery/encrypted-copy-publish.mjs': 'b09758f9827a8ed54fa62b3f704750c71239d0ec',
  'deploy/recovery/encrypted-paired-recovery-set.mjs': '42dcd2fe05f0631001dd0b43aac45583244ddb64',
  'deploy/recovery/gl08-evidence-preflight.mjs': 'e76739da06697065a2bb446edd974b7268156865',
  'deploy/recovery/recovery-capture-inspect.mjs': '68b4cd072238cf78d2eca509b8453f1b74ee8059',
  'deploy/recovery/recovery-schedule-preflight.mjs': '06faae0c17299c0b221e51924874126fea314ebb',
  'deploy/recovery/cli-symlink-entry.test.mjs': 'f5cf19bc6af7de2c3fee4ec6a75d7056738a3337',
  // #414 assignment 8187665505: owner decisions D5-D7, D10, D12, D14-D16, D19 and D21 coverage.
  'apps/api/prisma/migrations/20261229140000_policy_review_corrections/migration.sql': '3933b4a1657adff0a87aa2f846e7801371a87251',
  'apps/api/src/finance/bank-reconciliation-late-kinds.integration.spec.ts': 'daefa45b1ec67db47ca66b8e80959f71169b7dd7',
  'apps/api/src/inventory/material-request-behalf.integration.spec.ts': '9f139870f1c4884dd0e7a8e36f3488b0981949d1',
  'apps/api/src/inventory/material-request.controller.ts': '7f5419dd99edc4c87bc656d9dd9bcecc6ef79829',
  'apps/api/src/payroll/payroll-policy-corrections.integration.spec.ts': 'ea07f29f717274b180a08d93ca5c2e63bd35d32e',
  'apps/api/src/projects/store-cover-planning.integration.spec.ts': '5f35ddca8c404527329ba930e80a382ac612e93f',
  'apps/web/src/api/material-requests.ts': 'c78d1cc6adb3384d173afc9609adc8578deb626b',
  'apps/web/src/inventory/MaterialRequestsPanel.tsx': 'bdb2bc285e643e6a63b5b41ca28edd9677784dc0',
  'apps/web/src/inventory/material-request-labels.ts': 'b8d172860a68be03db8f7f157c2aabddd0daab20',
  'apps/web/src/role-ui/material-request-behalf-mounted.test.mjs': '95e2016a4bed218683844390725d9bde257d812e',
  'apps/web/src/role-ui/payroll-corrections-mounted.test.mjs': 'ce7bbb601d401b1b227229be559170c7710d64dc',
  'apps/api/src/auth/departure-cutoff.integration.spec.ts': 'e56144266af85c0920326b42df86bf7635ab95f8',
  'apps/api/src/auth/departure-cutoff.ts': '940d40985a443d304bfff00e192add96c366f790',
  'apps/api/src/auth/session-retry.spec.ts': '7daf3764033e7cc37e0b8a418019d3c0ae71e186',
  'apps/api/src/authorization/xp-authority-transaction.ts': '3fbefc45938df84c29b55227a4dbce70040ea6cd',
  'apps/api/prisma/migrations/20261229141000_auth_departure_cutoff_acl/migration.sql': 'cb056a44c6b0aa19dd3e6775f6dc6f25bdab9c84',
  'apps/api/src/authorization/xp-authority-transaction.spec.ts': 'a36bb7a3d7e146613537c71a2f874b27cad07166',
  'apps/api/src/inventory/xp-disposable-positive.integration.spec.ts': 'eea640e9eb4b988e128f9d1e444173e6aee79a13',
  'apps/api/src/authorization/xp-read-projections.spec.ts': 'c933496957433d3b599334c8b05c7784d7b48430',
  'apps/api/src/inventory/xp-gr-lifecycle.spec.ts': '00587c0c46b632dd26a96d9c0c6d2cdade1495de',
  'apps/api/src/inventory/xp-root-capture.spec.ts': 'bf121a4a4031234558d307f4aabe9eb6750188ae',
  'apps/api/src/procurement/xp-po-create.spec.ts': '13c73fbc6c97ea64ba51ca1cade1cfb2d74b632c',
  'deploy/uat/xp-d01-role-restore-native.mjs': 'bf89b9a9eba128ba80ca982ec6188ee54bb294dd',
  'deploy/uat/xp-disposable-positive-native.sh': '548f5cfc9f9c36677f0b0311552fb4ea1131d229',
  'deploy/uat/xp-restricted-runtime-fixture.sql': '6be187f59d672b20de60f9b5968cab7247a30739',
  'apps/api/prisma/migrations/20261230120000_departure_cutoff_commit_binding/migration.sql': '2ce3b2de7ebe0eb895f58d1cf9a6356ec52ef97c',
  'apps/api/src/auth/auth.guard.ts': 'c3f53133446f3c6e971a676c88eca22f3517bfa8',
  'apps/api/src/auth/departure-cutoff-inflight.integration.spec.ts': '3fe75ec7110cd24054f50b7eff923e2e7353e93d',
  'apps/api/src/auth/request-actor.ts': '2e0a55b9fceb83bf79fd635edcfaee3b2f9b8d10',
  'apps/api/src/inventory/goods-receipt.service.ts': '9971ad84664c820c19c5e8a1c7d19142872a3cef',
  'apps/api/src/inventory/material-code-request.service.ts': 'f56ec4bdf20ae1f8e2b0c4303a8c250b7208087e',
  'apps/api/src/prisma/prisma.service.ts': '7c3f62b3e8f08b3fb216f0693a07d1d631a38f02',
  'apps/api/src/procurement/procurement.service.ts': 'f7b6c9e9fcf688eb8275f52e783f7cab1b6efbf3',
  'apps/api/src/scheduling/scheduling-progress.service.ts': '04ebf530630681a89de8896c9b199ec7a40b6d49',
  'apps/api/src/scheduling/scheduling.service.ts': '6cf0106c143665267a12174b2ef5e50704d8ddcc',
  'apps/api/src/subcontracts/subcontracts-claims.service.ts': '63c43fc5eb45f3f3ab23f9bf02b1b666bd818002',
  'apps/api/src/subcontracts/subcontracts.service.ts': 'f7bba69266f6ec12b17346b6f1d7a63a7bd705eb',
  'apps/api/src/procurement/purchase-order.pm02-source-guard.spec.ts': '31dad5ae37aabbb36cefb8f9e2d89024709c7a69',
  'apps/api/src/master-data/owned-master-create.spec.ts': '89c51cae4039bcc7b58cb770018d5268bf51327a',
  'apps/api/src/subcontracts/subcontracts.integration.spec.ts': 'd4e74eab4d348d259ce8029b28db763a5d3e5752',
  'apps/api/src/hr/hr-payroll-attendance-input.test.mjs': '3f58d4ca33aa07400ff05bd66f5aa1a163bb9a41',
  'apps/api/src/hr/hr-payroll-canonical-adapter.test.mjs': '5dcaf6e3b7397fcf49c1c740dca196a0550278cc',
  'apps/api/src/hr/hr-payroll-census.test.mjs': '37b6bfb03989f698e1c828d5c1f7d2cf337734c8',
  'apps/api/src/hr/hr-payroll-company-readiness.test.mjs': '009233e5b4d1f906e100063030732d114612ddbc',
  'apps/api/src/hr/hr-payroll-readiness-workflow.test.mjs': '411db0c95a5924a8c782a9c42ab98ce95537552c',
  'apps/api/src/hr/hr-payroll-roster-readiness.test.mjs': 'e9f8ba2783b5a1f921f60818d9d7d2baed2d2d1c',
  // #414 RC-599-CAL-01: exact year-bound acceptance and historical evidence adaptation.
  'apps/api/src/budget/budget.integration.spec.ts': '052d5d1ffa1c57aa1b71d080d3020886d1f390dd',
  'deploy/uat/runtime-acceptance.mjs': '9c0b4da622cf9e3da5753dd40a0b66854f970be0',
  'deploy/release-candidate/historical-runtime-calendar.mjs': '5bb33ce22396f0c7d2c2c40494815032c0c296bd',
  'deploy/release-candidate/historical-runtime-calendar.test.mjs': '3a6a233c7e3aac318e6b94e175cbce2e99e1b91d',
  // #414 assignment 8259721736: ACC04 bank fixture uses a persisted live maker session.
  'deploy/uat/bank-disposable-native.test.mjs': '68cf4a0fdb7b709d37b2fee03723b8cf5a8c7164',
  // Consolidation of #592, #593, vouchers, #591 and #594.
  'apps/api/src/accounting/ledger-book-report.test.mjs': '7f5757095a45b93aa8c21bd9fd55b351f75a4a0c',
  'apps/api/src/accounting/ledger-book-report.ts': '9a00c6e1e37b939fdef200d0e23132188c066383',
  'apps/api/src/accounting/tax-ledger-reconciliation-export.ts': '6659942d5a3fb824bb73807da55ab23ae16e5e69',
  'apps/api/src/accounting/tax-ledger-reconciliation.controller.ts': 'd4d99c96c17c89b3954f9658e6202b4e2bde8926',
  'apps/api/src/accounting/tax-ledger-reconciliation.integration.spec.ts': '39390aa7b22377f93ed6d471bee6dd3b9b755bfc',
  'apps/api/src/accounting/tax-ledger-reconciliation.service.ts': 'd9abc3dd8beb695d5851313144f3707e566f7a07',
  'apps/api/src/accounting/tax-ledger-reconciliation.test.mjs': '047515e49513f726e056f09bf5de0d0d1cb4169b',
  'apps/api/src/accounting/tax-ledger-reconciliation.ts': 'ac4796c9d564b39491fca6838e7bbf3ea1be7bd7',
  'apps/api/src/authorization/permissions.decorator.ts': '0ecb1144826a137cbbefbb981173f10cd2ab1510',
  'apps/api/src/authorization/permission.guard.ts': 'fc398aacba0de2bebedfa8ebfee38308f4152d65',
  'apps/api/src/authorization/permission.guard.spec.ts': '637b09f1110e8dc5a59741e7b50e873b983ca49b',
  'apps/api/src/finance/company-identity.controller.ts': '3ff90391e7e49482256c51a5c26906a09c9defc6',
  'apps/web/src/accounting/ledger-book-report-view.tsx': '6ab82db268c794cbaa78c59e10f1accc0acab1a4',
  'apps/web/src/accounting/tax-ledger-policy.ts': '42241b42415f37baa4a54a3ca29b8b4d3ca419ed',
  'apps/web/src/accounting/tax-ledger-view.tsx': '0d3263b014d4dcd9cda3e712e0981b13b5f9391a',
  'apps/web/src/finance/VoucherButton.tsx': '49991e21018ec0879a6628faa4693f16b15f5031',
  // #595 review: one voucher per printed page, in a real browser (shared mounted-page helper pinned above).
  'apps/web/src/role-ui/voucher-print.test.mjs': 'b438d460bd04d0763a92b7a6207a2ae2c4586d5d',
  'apps/web/src/finance/voucher-policy.ts': '6605fcf41d9730c2aa7ff0ee9af7b283d6e2d553',
  'apps/web/src/role-ui/ledger-book-report.test.mjs': '5ad30c64701b014889f9ccbf47c97921ec3bb080',
  'apps/web/src/role-ui/tax-ledger-policy.test.mjs': 'dc25b2e5431d07e5ebd0cbb1d6e7615e4fda47c5',
  'apps/web/src/role-ui/voucher-policy.test.mjs': '6269d415889d3894901dfa169c8f56262f583b54',
  'deploy/uat/data-intake-disposable-target.mjs': '42bbd1805c5b4b5a3ee3565ac510fadb7e4b1a22',
  'deploy/uat/data-intake-disposable-target.test.mjs': '98d62132416db435546eb61f16d4cd68402cc007',
  'deploy/uat/data-master-canonical-native.test.mjs': 'fe73b3c564347e30851464c3355b09a4d52d367f',
  'deploy/uat/data-master-pg-transaction.test.mjs': '54a1c69e16378fa67e930deabd7c33f1cad98ffe',
  'deploy/uat/data-master-reconciliation-pin.mjs': '260c5b60c9f261b58d83df4fd9d3a5c29274b856',
  'deploy/uat/data-master-reconciliation-pin.test.mjs': 'b5797dd3d1e424f23903578c23d771b3c67e3308',
  'deploy/uat/data-master-residual-owned-readback.mjs': 'cbf74875258267c5ae98c08001dff704fa76d342',
  'deploy/uat/data-master-residual-owned-readback.test.mjs': '1d53b236f4062404b1361df22c146b483f04e552',
  'deploy/uat/data-onboarding-complete-native-r14.test.mjs': '07bb19351fb6fdf52b13501a033124502d881124',
  'deploy/uat/data-onboarding-complete-readback-r14.mjs': '346e7fe9d0c20cb3ebe50af5d43659d86fe3d94a',
  'deploy/uat/data-onboarding-complete-readback-r14.test.mjs': '916bb54035c91830482390fa27243255e3346553',
  'deploy/uat/data-onboarding-cutover-command-r15.mjs': '1f9e53d9c4dd2475740efc60caaf97b320af915a',
  'deploy/uat/data-onboarding-cutover-command-r15.test.mjs': 'd69547da2f8d776991152907c2fc2b97087e2aa2',
  'deploy/uat/data-onboarding-cutover-variance-evidence.mjs': '9cf79a49c4c5fdcf9effa55fa993761cba2436fb',
  // Restore schema comparison.
  'deploy/recovery/synthetic-pg-recovery-native.test.mjs': '4c4e3798ab03bfd9d5c74b50e8301605c583c1dd',
};
assert.deepEqual(
  git('diff','--no-renames','--name-only',payrollInvoiceSuccessor,'HEAD','--',...b4Paths).split('\n').filter(Boolean).sort(),
  Object.keys(successorReviewBlobs).sort(),
);
for (const [file, blob] of Object.entries(successorReviewBlobs)) {
  assert.equal(git('rev-parse', `HEAD:${file}`), blob, file);
  assert.equal(git('hash-object', file), blob, file);
}
// F9: bind the actual workspace build-script/override policy as well as the lockfile.
assert.equal(git('rev-parse','HEAD:pnpm-workspace.yaml'),'5ed4643a3d805bec82f571a2caa634472c3f0d32','workspace policy commit');
assert.equal(git('hash-object','pnpm-workspace.yaml'),'5ed4643a3d805bec82f571a2caa634472c3f0d32','workspace policy bytes');
// This is a source binding only. The full exact-head PR workflow, including
// its mandatory affected Finance/HR/recovery/launch checks, must still pass.
console.log('SUCCESSOR_RELEASE_BINDING_PASS');
