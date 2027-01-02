import {execFileSync} from 'node:child_process';
import {assertBusinessRehearsalEvidence,businessMigrationPins,requiresBusinessLayer} from './business-functions-release-contract.mjs';
import {assertGlOperationalRehearsalEvidence,glOperationalMigrationPins,requiresGlOperationalLayer} from './gl-operational-release-contract.mjs';
import {assertProjectAccessRehearsalEvidence,projectAccessMigrationPins,requiresProjectAccessLayer} from './project-access-release-contract.mjs';
import {assertSiteChangeRehearsalEvidence,siteChangeMigrationPins,requiresSiteChangeLayer} from './site-change-release-contract.mjs';
import {allowanceMigration,assertAllowanceRehearsalEvidence} from './hr-allowance-release-contract.mjs';
import {assertXpBillingRehearsalEvidence,xpBillingMigrationBlobs} from './xp-billing-release-contract.mjs';
import {assertSuccessorReleaseEvidence} from './successor-release-preflight.mjs';
import {assertEquipmentReleaseEvidence} from './equipment-successor-historical.mjs';
import {assertPurchasingEvidence} from './purchasing-release-mode.mjs';
import {pm02Mode,pm02Migrations} from './pm02-schema-preparation.mjs';
import {fm02Mode} from './fm02-schema-contract.mjs';
import {materialUomStageCMode,stageCMigrations} from './material-uom-stage-c-schema-contract.mjs';
import {materialUomEffectMode,materialUomEffectMigration} from './material-uom-effect-schema-contract.mjs';
import {materialUomMode,materialUomMigrations} from './material-uom-schema-contract.mjs';
import {physicalMode,physicalMigrations} from './subcontract-physical-schema-contract.mjs';
import {transferMode} from './transfer-schema-contract.mjs';
import {receivingMode} from './receiving-schema-contract.mjs';
import {siteIssueMode} from './site-issue-schema-contract.mjs';
import {planIssueMode} from './material-plan-issue-schema-contract.mjs';
import {materialPlanMode} from './material-plan-schema-contract.mjs';
import {materialRequestMode} from './material-request-schema-contract.mjs';
import { readFileSync } from 'node:fs';

function fail(message) {
  process.stderr.write('V1.0-E evidence verification failed: ' + message + '\n');
  process.exit(1);
}

function read(path, label) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    fail(label + ' is missing or invalid JSON: ' + (error instanceof Error ? error.message : String(error)));
  }
}

const rehearsalPath = process.argv[2];
const recoveryPath = process.argv[3];
if (!rehearsalPath || !recoveryPath) {
  fail('usage: node verify-evidence.mjs <rehearsal.json> <recovery.json>');
}

// Historical rehearsals run in the `rehearse` jobs that the validate gate collects.
const rehearsalJob = process.env.GITHUB_JOB === 'validate' ? 'rehearse' : process.env.GITHUB_JOB;
const rehearsal = read(rehearsalPath, 'rehearsal evidence');
const recovery = read(recoveryPath, 'recovery evidence');
const expected = process.env.RELEASE_COMMIT ?? process.env.GITHUB_SHA;
if (!expected || !/^[0-9a-f]{40}$/i.test(expected)) fail('exact expected release SHA is unavailable');

if (rehearsal.releaseCommit !== expected || recovery.releaseCommit !== expected) {
  fail('evidence release SHA does not match the exact workflow commit');
}

const hasXpBillingEvidence=rehearsal.xpBilling!==undefined||
  rehearsal.migrationNames?.some(name=>Object.hasOwn(xpBillingMigrationBlobs,name));
const hasAllowanceEvidence=rehearsal.hrAllowance!==undefined||rehearsal.migrationNames?.includes(allowanceMigration);
const hasGlOperationalEvidence=rehearsal.glOperational!==undefined||
  rehearsal.migrationNames?.some(name=>Object.hasOwn(glOperationalMigrationPins,name));
const hasBusinessEvidence=rehearsal.businessFunctions!==undefined||
  rehearsal.migrationNames?.some(name=>Object.hasOwn(businessMigrationPins,name));
const hasProjectAccessEvidence=rehearsal.projectAccess!==undefined||
  rehearsal.migrationNames?.some(name=>Object.hasOwn(projectAccessMigrationPins,name));
const hasSiteChangeEvidence=rehearsal.siteChange!==undefined||
  rehearsal.migrationNames?.some(name=>Object.hasOwn(siteChangeMigrationPins,name));
if(hasBusinessEvidence||hasProjectAccessEvidence||hasSiteChangeEvidence||hasXpBillingEvidence||hasAllowanceEvidence||hasGlOperationalEvidence||process.env.GITHUB_JOB==='validate'){
  if(!/^[a-f0-9]{40}$/.test(rehearsal.previousReleaseCommit??''))fail('Invalid predecessor for XP/billing receipt');
  const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
  const delta=git('diff','--name-only',rehearsal.previousReleaseCommit,expected,'--','apps/api/prisma/migrations').split('\n');
  const requiresXpBilling=Object.keys(xpBillingMigrationBlobs)
    .some(name=>delta.includes('apps/api/prisma/migrations/'+name+'/migration.sql'));
  const tree=git('rev-parse',expected+'^{tree}');
  assertXpBillingRehearsalEvidence(rehearsal,tree,requiresXpBilling);
  assertAllowanceRehearsalEvidence(rehearsal,tree,delta.includes('apps/api/prisma/migrations/'+allowanceMigration+'/migration.sql'));
  assertGlOperationalRehearsalEvidence(rehearsal,tree,requiresGlOperationalLayer(delta));
  assertBusinessRehearsalEvidence(rehearsal,tree,requiresBusinessLayer(delta));
  assertProjectAccessRehearsalEvidence(rehearsal,tree,requiresProjectAccessLayer(delta));
  assertSiteChangeRehearsalEvidence(rehearsal,tree,requiresSiteChangeLayer(delta));
}

assertSuccessorReleaseEvidence(rehearsal);
assertEquipmentReleaseEvidence(rehearsal);
const purchasing=assertPurchasingEvidence(rehearsal);
const {present:pm02Schema,prior:beforePm02}=pm02Mode(purchasing.prior);
const {present:fm02Schema,prior:beforeFm02}=fm02Mode(beforePm02);
const {present:materialUomStageCSchema,prior:beforeStageC}=materialUomStageCMode(beforeFm02);
const {present:materialUomEffectSchema,prior:beforeEffect}=materialUomEffectMode(beforeStageC);
const {present:materialUomSchema,prior:beforeUom}=materialUomMode(beforeEffect);
const {present:physicalSchema,prior:beforePhysical}=physicalMode(beforeUom);
const {present:transferSchema,prior:beforeTransfer}=transferMode(beforePhysical);
const {present:receivingSchema,prior:beforeReceiving}=receivingMode(beforeTransfer);
const {present:siteIssueSchema,prior:beforeSite}=siteIssueMode(beforeReceiving);
const {present:planIssueSchema}=planIssueMode(beforeSite);
const {present:materialPlanSchema,prior:beforeRequest}=materialPlanMode(beforeSite);
const {present:materialRequestSchema,prior:beforeStock}=materialRequestMode(beforeRequest);
const stockCountSchema = typeof beforeStock === 'string' &&
  beforeStock.startsWith('migration-aware-stock-count-');
const afterStock = !stockCountSchema ? beforeStock :
  beforeStock === 'migration-aware-stock-count-schema' ? 'migration-aware-sql-only' :
  'migration-aware-' + beforeStock.slice('migration-aware-stock-count-'.length);
const hrDocumentSchema = typeof afterStock === 'string' &&
  afterStock.startsWith('migration-aware-hr-document-');
const historicalMode = !hrDocumentSchema ? afterStock :
  afterStock === 'migration-aware-hr-document-schema' ? 'migration-aware-sql-only' :
  'migration-aware-' + afterStock.slice('migration-aware-hr-document-'.length);
if (['migration-aware-sql-only', 'migration-aware-thb-schema', 'migration-aware-customer-boq-schema', 'migration-aware-hr-schema', 'migration-aware-hr-customer-boq-schema'].includes(historicalMode) &&
    (!hrDocumentSchema || ['migration-aware-hr-document-schema', 'migration-aware-hr-document-thb-schema',
      'migration-aware-hr-document-customer-boq-schema', 'migration-aware-hr-document-hr-schema',
      'migration-aware-hr-document-hr-customer-boq-schema'].includes(afterStock))) {
  const customerSchema = ['migration-aware-customer-boq-schema','migration-aware-hr-customer-boq-schema'].includes(historicalMode);
  const hrSchema = ['migration-aware-hr-schema','migration-aware-hr-customer-boq-schema'].includes(historicalMode);
  const schemaAware = rehearsal.releaseMode !== 'migration-aware-sql-only';
  if (rehearsal.version !== (purchasing.version ?? (pm02Schema ? 21 : fm02Schema ? 20 : materialUomStageCSchema ? 19 : materialUomEffectSchema ? 18 : materialUomSchema ? 17 : physicalSchema ? 16 : transferSchema ? 15 : receivingSchema ? 14 : siteIssueSchema ? 13 : planIssueSchema ? 12 : materialPlanSchema ? 11 : materialRequestSchema ? 10 : stockCountSchema ? 9 : hrDocumentSchema ? 8 : hrSchema ? (customerSchema ? 7 : 6) : customerSchema ? 5 : schemaAware ? 4 : 3))) fail('migration-aware rehearsal evidence schema version does not match its mode');
  if (schemaAware) {
    if (!/^[0-9a-f]{40}$/.test(rehearsal.previousReleaseCommit ?? '') ||
        rehearsal.previousRuntimeCommit !== rehearsal.previousReleaseCommit) {
      fail('restored previous runtime identity does not match the pre-upgrade release');
    }
    for (const key of ['boundedSchemaContract','previousRuntimeClientBuild',
      'restoredPreviousRuntimeAuthenticationDownload']) {
      if (rehearsal[key] !== 'PASS') fail('schema-aware rehearsal gate ' + key + ' did not PASS');
    }
    if (customerSchema && rehearsal.customerBoqPersistenceUpgrade !== 'PASS') fail('Customer BOQ upgrade/persistence proof did not PASS');
    if (hrSchema || hrDocumentSchema) {
      for (const key of ['hrPredecessorPreservation','hrPredecessorRollback','hrEmployeeUpgradeTests','hrEncryptedRecordRecovery']) if (rehearsal[key] !== 'PASS') fail('HR upgrade proof ' + key + ' did not PASS');
      if (hrSchema && !rehearsal.migrationNames?.includes('20261029140000_hr1_a_employee_access')) fail('Exact bounded HR migration missing');
      if (rehearsal.hrPrivateAttachmentRecovery !== (hrDocumentSchema ? 'PASS' : 'NOT_IMPLEMENTED_THIS_INCREMENT')) fail('HR attachment recovery proof missing or misreported');
    }
    if (hrDocumentSchema) {
      if (!rehearsal.migrationNames?.includes('20261030160000_hr1_a_document_custody')) fail('Exact bounded HR attachment migration missing');
      for (const key of ['hrDocumentCustodyUpgrade','hrDocumentSchemaOnly']) if (rehearsal[key] !== 'PASS') fail('HR attachment custody upgrade ' + key + ' did not PASS');
    }
    if(pm02Schema){
      for(const name of Object.keys(pm02Migrations))if(!rehearsal.migrationNames?.includes(name))fail('Exact PM02 forward migration missing');
      for(const key of ['pm02SchemaUpgrade','pm02SourceContractTests','pm02HistoricalPreservation','pm02PairedRecovery','pm02ExternalHrKeyAndDocumentRecovery'])
        if(rehearsal[key]!=='PASS')fail('PM02 preserved upgrade proof missing: '+key);
    }
    if(fm02Schema){
      if(!rehearsal.migrationNames?.includes('20261122140000_fm02_weighted_project_progress'))
        fail('Exact FM02 forward migration missing');
      for(const key of ['fm02SchemaUpgrade','fm02SourceContractTests',
        'fm02HistoricalPreservation','fm02PairedRecovery'])
        if(rehearsal[key]!=='PASS')fail('FM02 preserved upgrade proof missing: '+key);
    }
    if(materialUomStageCSchema){
      for(const name of stageCMigrations)if(!rehearsal.migrationNames?.includes(name))fail('Exact material UOM C migration missing');
      for(const key of ['materialUomStageCSchemaUpgrade','materialUomStageCHistoricalPreservation','materialUomStageCHttpUpgrade','materialUomStageCPopulatedRecovery'])if(rehearsal[key]!=='PASS')fail('Material UOM C proof missing: '+key);
    }
    if(materialUomEffectSchema){
      if(!rehearsal.migrationNames?.includes(materialUomEffectMigration))fail('Exact material UOM B migration missing');
      for(const key of ['materialUomEffectSchemaUpgrade','materialUomEffectHistoricalPreservation','materialUomEffectPopulatedRecovery'])if(rehearsal[key]!=='PASS')fail('Material UOM B copied-DB proof missing: '+key);
    }
    if(materialUomSchema){
      for(const name of materialUomMigrations)if(!rehearsal.migrationNames?.includes(name))fail('Exact material UOM migration missing');
      for(const key of ['materialUomSchemaUpgrade','materialUomHistoricalPreservation','materialUomHttpUpgrade','materialUomPopulatedRecovery'])if(rehearsal[key]!=='PASS')fail('Material UOM definition proof missing: '+key);
    }
    if(physicalSchema){
      for(const name of physicalMigrations)if(!rehearsal.migrationNames?.includes(name))fail('Exact physical migration missing');
      for(const key of ['physicalSchemaUpgrade','physicalHistoricalPreservation','physicalHttpUpgrade','physicalPopulatedRecovery','physicalEvidenceRecovery'])if(rehearsal[key]!=='PASS')fail('Physical source proof missing: '+key);
    }
    if(transferSchema){
      for(const name of ['20261117001000_transfer_dispatch_receipt','20261117002000_transfer_custody_guards','20261117003000_transfer_receipt_commit_binding','20261117004000_transfer_live_warehouse_scope','20261117005000_transfer_warehouse_scope_lock'])if(!rehearsal.migrationNames?.includes(name))fail('Exact transfer migration missing');
      for(const key of ['transferSchemaUpgrade','transferHistoricalPreservation','transferHttpUpgrade','transferPopulatedRecovery','transferEvidenceRecovery'])if(rehearsal[key]!=='PASS')fail('Transfer proof missing: '+key);
    }
    if(receivingSchema){
      if(!rehearsal.migrationNames?.includes('20261115130000_receiving_custody'))fail('Exact receiving migration missing');
      for(const key of ['receivingSchemaUpgrade','receivingHistoricalPreservation','receivingHttpUpgrade','receivingPopulatedRecovery','receivingEvidenceRecovery'])if(rehearsal[key]!=='PASS')fail('Receiving proof missing: '+key);
    }
    if(siteIssueSchema){
      if(!rehearsal.migrationNames?.includes('20261114140000_fm03_site_issue_lifecycle'))fail('Exact FM03 site issue migration missing');
      for(const key of ['siteIssueSchemaUpgrade','siteIssueHistoricalPreservation','siteIssueHttpUpgrade','siteIssuePopulatedRecovery'])if(rehearsal[key]!=='PASS')fail('Site issue proof missing: '+key);
    }
    if(planIssueSchema){
      if(!rehearsal.migrationNames?.includes('20261103080000_material_plan_issue_controls'))fail('Exact material plan issue migration missing');
      for(const key of ['materialPlanIssueSchemaUpgrade','materialPlanIssueHistoricalPreservation','materialPlanIssueHttpUpgrade','materialPlanIssuePopulatedRecovery','materialPlanIssueSignedReceiptRecovery'])if(rehearsal[key]!=='PASS')fail('Material plan issue proof missing: '+key);
    }
    if(materialPlanSchema){
      if(!rehearsal.migrationNames?.includes('20261102140000_op_material_plan_01_a'))fail('Exact material plan migration missing');
      if(!rehearsal.migrationNames?.includes('20261103010000_material_plan_warehouse_scope'))fail('Material plan warehouse scope migration missing');
      for(const key of ['materialPlanSchemaUpgrade','materialPlanHistoricalPreservation','materialPlanHttpUpgrade','materialPlanPopulatedRecovery'])if(rehearsal[key]!=='PASS')fail('Material plan upgrade proof missing: '+key);
    }
    if(materialRequestSchema){
      if(!rehearsal.migrationNames?.includes('20261102080000_op_material_request_01'))fail('Exact material request migration missing');
      for(const key of ['materialRequestSchemaUpgrade','materialRequestHistoricalPreservation','materialRequestHttpUpgrade','materialRequestSignedReceiptRecovery'])if(rehearsal[key]!=='PASS')fail('Material request upgrade proof missing: '+key);
    }
    if (stockCountSchema) {
      if (!rehearsal.migrationNames?.includes('20261031163000_op_stock_count_01')) fail('Exact bounded stock-count migration missing');
      for (const key of ['stockCountSchemaUpgrade','stockCountHistoricalPreservation']) {
        if (rehearsal[key] !== 'PASS') fail('Stock-count upgrade proof ' + key + ' did not PASS');
      }
    }
    if ((!customerSchema && !hrSchema && !stockCountSchema && !materialRequestSchema && !materialPlanSchema && !planIssueSchema && !siteIssueSchema && !receivingSchema && !transferSchema && !physicalSchema && !materialUomSchema && !materialUomEffectSchema && !materialUomStageCSchema && !fm02Schema && !pm02Schema && !purchasing.version) ||
        rehearsal.migrationNames?.some((name) => name.endsWith('_v1_2_thb_monetary_policy'))) {
      for (const key of ['genuineLegacySgdNullFixture', 'historicalRowsUnchanged']) {
        if (rehearsal[key] !== 'PASS') fail('historical migration proof ' + key + ' did not PASS');
      }
    }
    if (rehearsal.migrationNames?.some((name) => name.endsWith('_v1_2_thb_monetary_policy')) && rehearsal.thbPolicyUpgrade !== 'PASS') {
      fail('THB policy upgrade/correction proof did not PASS');
    }
  } else if (rehearsal.prismaSchemaUnchanged !== 'PASS') {
    fail('SQL-only rehearsal must prove unchanged Prisma schema');
  }
  if (!rehearsal.toolVersions || typeof rehearsal.toolVersions !== 'object') {
    fail('migration-aware tool/runtime provenance is missing');
  }
  for (const key of ['git', 'node', 'pnpm', 'postgresqlClient', 'openssl']) {
    if (typeof rehearsal.toolVersions[key] !== 'string' || rehearsal.toolVersions[key].trim() === '') {
      fail('migration-aware tool/runtime provenance ' + key + ' is missing');
    }
  }

  if (!rehearsal.ci || typeof rehearsal.ci !== 'object') fail('migration-aware CI provenance is missing');
  if (process.env.GITHUB_ACTIONS !== 'true') {
    fail('migration-aware PASS requires consolidation inside the matching GitHub Actions run');
  }
  const migrationExpectedCi = {
    provider: 'github-actions',
    workflow: process.env.GITHUB_WORKFLOW,
    workflowRef: process.env.GITHUB_WORKFLOW_REF,
    runId: process.env.GITHUB_RUN_ID,
    runNumber: process.env.GITHUB_RUN_NUMBER,
    runAttempt: process.env.GITHUB_RUN_ATTEMPT,
    job: rehearsalJob,
    repository: process.env.GITHUB_REPOSITORY,
  };
  for (const [key, value] of Object.entries(migrationExpectedCi)) {
    if (!value) fail('expected GitHub Actions provenance ' + key + ' is unavailable');
    if (rehearsal.ci[key] !== value) {
      fail('migration-aware CI provenance ' + key + ' does not match the current GitHub Actions run');
    }
  }

  for (const key of [
    'exactCheckout',
    'cleanTree',
    'migrationHistoryChanged',
    'forwardOnlyNewMigrations',
    'freshMigration',
    'previousReleaseFixture',
    'verifiedRecoveryPoint',
    'productionPreparation',
    'migrationAwareUpgrade',
    'authenticatedLiveAcceptance',
    'productionSafeSmoke',
    'rollbackRestore',
    'rollbackPreviousMigrationStatus',
    'rollbackCandidateMigrationsAbsent',
    'rollbackDocuments',
    'applicationOnlyRollbackProhibited',
    'rollbackReadiness',
  ]) {
    if (rehearsal[key] !== 'PASS') fail('migration-aware rehearsal gate ' + key + ' did not PASS');
  }
  if (!Array.isArray(rehearsal.migrationNames) || rehearsal.migrationNames.length === 0) {
    fail('migration-aware evidence is missing forward migration names');
  }
  for (const name of rehearsal.migrationNames) {
    if (typeof name !== 'string' || !/^[0-9]{14}_[A-Za-z0-9_]+$/.test(name)) {
      fail('migration-aware evidence contains an invalid migration name');
    }
  }
  for (const key of ['pairedRecoverySet', 'isolatedRestore', 'restoredRuntimeAuthentication']) {
    if (recovery[key] !== 'PASS') fail('recovery gate ' + key + ' did not PASS');
  }

  const migrationConsolidated = {
    version: purchasing.version ?? (pm02Schema ? 21 : fm02Schema ? 20 : materialUomStageCSchema ? 19 : materialUomEffectSchema ? 18 : materialUomSchema ? 17 : physicalSchema ? 16 : transferSchema ? 15 : receivingSchema ? 14 : siteIssueSchema ? 13 : planIssueSchema ? 12 : materialPlanSchema ? 11 : materialRequestSchema ? 10 : stockCountSchema ? 9 : hrDocumentSchema ? 8 : customerSchema ? 5 : schemaAware ? 4 : 3),
    releaseMode: rehearsal.releaseMode,
    releaseCommit: expected,
    provenance: {
      toolVersions: rehearsal.toolVersions,
      ci: rehearsal.ci,
    },
    acceptance: {
      'AC-V10-035': 'PASS',
      'AC-V10-036': 'PASS',
      'AC-V10-037': 'PASS',
      'AC-V10-038': 'PASS',
      'AC-V10-039': 'HUMAN_GATE_NOT_COMPLETED',
      'AC-V10-040': 'HUMAN_GATE_NOT_COMPLETED',
    },
    rehearsal,
    recovery,
  };
  process.stdout.write(JSON.stringify(migrationConsolidated, null, 2) + '\n');
  process.exit(0);
}

if (rehearsal.releaseMode !== undefined) fail('unknown rehearsal release mode');
if (rehearsal.version !== 2) fail('rehearsal evidence schema version is not 2');

if (!rehearsal.toolVersions || typeof rehearsal.toolVersions !== 'object') {
  fail('tool/runtime provenance is missing');
}
for (const key of ['git', 'node', 'pnpm', 'postgresqlClient', 'openssl']) {
  if (typeof rehearsal.toolVersions[key] !== 'string' || rehearsal.toolVersions[key].trim() === '') {
    fail('tool/runtime provenance ' + key + ' is missing');
  }
}

if (!rehearsal.ci || typeof rehearsal.ci !== 'object') fail('CI provenance is missing');
if (process.env.GITHUB_ACTIONS !== 'true') {
  fail('AC-V10-036 PASS requires consolidation inside the matching GitHub Actions run; native rehearsal evidence alone is insufficient');
}
const expectedCi = {
  provider: 'github-actions',
  workflow: process.env.GITHUB_WORKFLOW,
  workflowRef: process.env.GITHUB_WORKFLOW_REF,
  runId: process.env.GITHUB_RUN_ID,
  runNumber: process.env.GITHUB_RUN_NUMBER,
  runAttempt: process.env.GITHUB_RUN_ATTEMPT,
  job: rehearsalJob,
  repository: process.env.GITHUB_REPOSITORY,
};
for (const [key, value] of Object.entries(expectedCi)) {
  if (!value) fail('expected GitHub Actions provenance ' + key + ' is unavailable');
  if (rehearsal.ci[key] !== value) {
    fail('CI provenance ' + key + ' does not match the current GitHub Actions run');
  }
}

for (const key of [
  'exactCheckout',
  'cleanTree',
  'migrationHistoryUnchanged',
  'prismaSchemaUnchanged',
  'freshMigration',
  'upgradeRehearsal',
  'verifiedRecoveryPoint',
  'productionPreparation',
  'authenticatedLiveAcceptance',
  'productionSafeSmoke',
  'rollbackReadiness',
]) {
  if (rehearsal[key] !== 'PASS') fail('rehearsal gate ' + key + ' did not PASS');
}

for (const key of ['pairedRecoverySet', 'isolatedRestore', 'restoredRuntimeAuthentication']) {
  if (recovery[key] !== 'PASS') fail('recovery gate ' + key + ' did not PASS');
}

const consolidated = {
  version: 2,
  releaseCommit: expected,
  provenance: {
    toolVersions: rehearsal.toolVersions,
    ci: rehearsal.ci,
  },
  acceptance: {
    'AC-V10-035': 'PASS',
    'AC-V10-036': 'PASS',
    'AC-V10-037': 'PASS',
    'AC-V10-038': 'PASS',
    'AC-V10-039': 'HUMAN_GATE_NOT_COMPLETED',
    'AC-V10-040': 'HUMAN_GATE_NOT_COMPLETED',
  },
  rehearsal,
  recovery,
};
process.stdout.write(JSON.stringify(consolidated, null, 2) + '\n');
