import {stripBusinessSchema} from './business-functions-release-contract.mjs';
import {stripHrAllowanceSchema} from './hr-allowance-release-contract.mjs';
import {stripXpBillingSchema} from './xp-billing-release-contract.mjs';
import {stripExactSuccessorSchema} from './successor-release-preflight.mjs';
import {stripSs16ReleaseSchema,wrapSs16Mode} from './ss16-release-contract.mjs';
import {classifySuccessorPreparation} from './purchasing-successor-schema-preparation.mjs';
import {classifyPurchasingPreparation} from './pur01-schema-preparation.mjs';
import {stripPm02Schema,normalizeSchema as normalizePm02Schema} from './pm02-schema-preparation.mjs';
import {stripFm02Schema} from './fm02-schema-contract.mjs';
import {stripMaterialUomStageCSchema} from './material-uom-stage-c-schema-contract.mjs';
import {stripMaterialUomEffectSchema} from './material-uom-effect-schema-contract.mjs';
import {stripMaterialUomSchema} from './material-uom-schema-contract.mjs';
import {stripPhysicalSchema} from './subcontract-physical-schema-contract.mjs';
import {stripTransferSchema} from './transfer-schema-contract.mjs';
import {stripReceivingSchema} from './receiving-schema-contract.mjs';
import {stripSiteIssueSchema} from './site-issue-schema-contract.mjs';
import {stripPlanIssueSchema} from './material-plan-issue-schema-contract.mjs';
import {stripMaterialPlanSchema} from './material-plan-schema-contract.mjs';
import { stripMaterialRequestSchema } from './material-request-schema-contract.mjs';
import { stripHrSchema } from './hr-schema-contract.mjs';
import { stripHrDocumentSchema } from './hr-document-schema-contract.mjs';
import { stripStockCountSchema } from './stock-count-schema-contract.mjs';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

// DEC-033 authorizes these four nullable provenance columns and the Company
// default. Other schema evolution needs its own reviewed rehearsal contract.
export const provenanceFields = {
  Project: ['contractCurrencyCode', 'contract_currency_code'],
  Boq: ['currencyCode', 'currency_code'],
  SupplierQuotation: ['currencyCode', 'currency_code'],
  QuotationAward: ['currencyCode', 'currency_code'],
};

// DEC-037/BUD-012-016: exact five-model persistence increment, not a general
// successor-schema exemption. Any field/relation/type change needs new review.
const customerModels = {
  "CustomerBoqVersion": "d94d38e73dd11a6b477eefaf35688c27e81eab55297885053e16c7a54f64a0d2",
  "CustomerBoqEdit": "dc00b0b27c3315ced8c37d2ff6f367fa6d9acb26ce3851887b309cff28c29974",
  "CustomerBoqLine": "7d92e3a85a52c8842b0f407eb331280c927d3ceec738fac654fc995e4d1ba529",
  "CustomerBoqMapping": "dea45a67e083d34609b51a208c591fc185e6951b47f58d238cc2fad36736e39d",
  "CustomerBoqReplay": "fdfd1d49188f0498e116a1e60f8dff85dfcc6c4c9e24c0a4bfbb1556b1c5c9b0"
};
const customerRelations = {
  Company: ['customerBoqVersions CustomerBoqVersion[]', 'customerBoqReplays CustomerBoqReplay[]'],
  Project: ['customerBoqVersions CustomerBoqVersion[]'],
  User: ['createdCustomerBoqVersions CustomerBoqVersion[] @relation("CustomerBoqCreator")',
    'submittedCustomerBoqVersions CustomerBoqVersion[] @relation("CustomerBoqSubmitter")',
    'customerBoqEdits CustomerBoqEdit[]', 'customerBoqReplays CustomerBoqReplay[]'],
  BudgetRevision: ['customerBoqVersions CustomerBoqVersion[]'],
  BudgetRevisionLine: ['customerBoqMappings CustomerBoqMapping[]'],
  UnitOfMeasure: ['customerBoqLines CustomerBoqLine[]'],
  ApprovalInstance: ['customerBoqVersion CustomerBoqVersion?'],
};
function stripCustomer(schema) {
  const models = new Set(), relations = new Set();
  const stripped = schema.replace(/^model (\w+) \{[\s\S]*?^\}/gm, (block, name) => {
    if (Object.hasOwn(customerModels, name)) {
      if (models.has(name) || createHash('sha256').update(block.replace(/\s+/g, ' ')).digest('hex') !== customerModels[name]) {
        throw new Error('Customer BOQ schema differs from the exact reviewed persistence contract.');
      }
      models.add(name); return '';
    }
    return block.split('\n').filter((line) => {
      const normalized = line.trim().replace(/\s+/g, ' ');
      if (!(customerRelations[name] ?? []).includes(normalized)) return true;
      const key = name + ':' + normalized;
      if (relations.has(key)) throw new Error('Duplicate Customer BOQ relation.');
      relations.add(key); return false;
    }).join('\n');
  }).replace('// Independently approved commercial versions; edits and their source links are append-only.', '');
  if ((models.size && models.size !== 5) || (relations.size && relations.size !== 11) || Boolean(models.size) !== Boolean(relations.size)) {
    throw new Error('Partial Customer BOQ schema is not supported.');
  }
  return { text: stripped, present: models.size === 5 };
}

function normalize(schema, candidate) {
  let model;
  const found = new Set();
  const lines = schema.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return { found, text: lines.filter((line) => {
    const start = /^model (\w+) \{$/.exec(line);
    if (start) model = start[1];
    if (line === '}') model = undefined;
    const field = provenanceFields[model];
    if (candidate && field && line.startsWith(field[0] + ' ')) {
      const expected = `${field[0]} String? @map("${field[1]}") @db.VarChar(3)`;
      if (line.replace(/\s+/g, ' ') !== expected || found.has(model)) {
        throw new Error('Provenance fields must be nullable VARCHAR(3) without a default or backfill.');
      }
      found.add(model);
      return false;
    }
    return true;
  }).map((line) => line.replace(/\s+/g, ' ')
    .replace(/^(baseCurrencyCode String @default\()"THB"(\).*)$/, '$1"SGD"$2'))
    .join('\n') };
}

function classifyBaseSchema(previous, candidate) {
  if (previous === candidate) return 'migration-aware-sql-only';
  const oldCustomer = stripCustomer(previous);
  const newCustomer = stripCustomer(candidate);
  if (oldCustomer.present && !newCustomer.present) throw new Error('Customer BOQ schema removal is prohibited.');
  const before = normalize(oldCustomer.text, true);
  const after = normalize(newCustomer.text, true);
  if (before.text !== after.text || after.found.size !== 4 || ![0, 4].includes(before.found.size) ||
      (/baseCurrencyCode\s+String\s+@default\("THB"\)/.test(previous) && /baseCurrencyCode\s+String\s+@default\("SGD"\)/.test(candidate))) {
    throw new Error('Schema change is outside the bounded DEC-033 provenance/default contract.');
  }
  return newCustomer.present && !oldCustomer.present ? 'migration-aware-customer-boq-schema' : 'migration-aware-thb-schema';
}

function classifyPriorContracts(previous, candidate) {
  if (previous === candidate) return 'migration-aware-sql-only';
  const before = stripHrSchema(previous), after = stripHrSchema(candidate);
  if (before.present && !after.present) throw new Error('HR schema removal is prohibited.');
  if (!before.present && after.present) {
    if (before.text.replace(/\s+/g,' ').trim() === after.text.replace(/\s+/g,' ').trim()) return 'migration-aware-hr-schema';
    const base = classifyBaseSchema(before.text, after.text);
    if (base !== 'migration-aware-customer-boq-schema') throw new Error('HR upgrade cannot absorb an unrelated schema change.');
    return 'migration-aware-hr-customer-boq-schema';
  }
  return classifyBaseSchema(before.text, after.text);
}

function classifyBeforeStockCount(previous, candidate) {
  if (previous === candidate) return 'migration-aware-sql-only';
  const oldDocument = stripHrDocumentSchema(previous);
  const newDocument = stripHrDocumentSchema(candidate);
  if (oldDocument.present && !newDocument.present) {
    throw new Error('HR private Document custody removal is prohibited.');
  }
  const base = classifyPriorContracts(oldDocument.text, newDocument.text);
  if (!oldDocument.present && newDocument.present) {
    return base === 'migration-aware-sql-only'
      ? 'migration-aware-hr-document-schema'
      : 'migration-aware-hr-document-' + base.slice('migration-aware-'.length);
  }
  return base;
}

function classifyBeforeMaterialRequest(previous, candidate) {
  if (previous === candidate) return 'migration-aware-sql-only';
  const oldStockCount = stripStockCountSchema(previous);
  const newStockCount = stripStockCountSchema(candidate);
  if (oldStockCount.present && !newStockCount.present) {
    throw new Error('Stock count schema removal is prohibited.');
  }
  const base = classifyBeforeStockCount(oldStockCount.text, newStockCount.text);
  if (!oldStockCount.present && newStockCount.present) {
    return base === 'migration-aware-sql-only'
      ? 'migration-aware-stock-count-schema'
      : 'migration-aware-stock-count-' + base.slice('migration-aware-'.length);
  }
  return base;
}

function classifyBeforeMaterialPlan(previous,candidate){
 if(previous===candidate)return 'migration-aware-sql-only';
 const before=stripMaterialRequestSchema(previous),after=stripMaterialRequestSchema(candidate);
 if(before.present&&!after.present)throw Error('Material request schema removal is prohibited');
 const base=before.text.replace(/\s+/g,' ').trim()===after.text.replace(/\s+/g,' ').trim()?'migration-aware-sql-only':classifyBeforeMaterialRequest(before.text,after.text);
 if(!before.present&&after.present)return base==='migration-aware-sql-only'?'migration-aware-material-request-schema':'migration-aware-material-request-'+base.slice('migration-aware-'.length);
 return base;
}

function classifyBeforePlanIssue(previous,candidate){
 if(previous===candidate)return 'migration-aware-sql-only';
 const before=stripMaterialPlanSchema(previous),after=stripMaterialPlanSchema(candidate);
 if(before.present&&!after.present)throw Error('Material plan schema removal prohibited');
 const base=classifyBeforeMaterialPlan(before.text,after.text);
 return !before.present&&after.present?(base==='migration-aware-sql-only'?'migration-aware-material-plan-schema':'migration-aware-material-plan-'+base.slice('migration-aware-'.length)):base;
}

function classifyBeforeSiteIssue(previous,candidate){
 if(previous===candidate)return 'migration-aware-sql-only';
 const before=stripPlanIssueSchema(previous),after=stripPlanIssueSchema(candidate);
 if(before.present&&!after.present)throw Error('Material plan issue schema removal prohibited');
 const base=classifyBeforePlanIssue(before.text,after.text);
 return !before.present&&after.present?(base==='migration-aware-sql-only'?'migration-aware-plan-issue-schema':'migration-aware-plan-issue-'+base.slice('migration-aware-'.length)):base;
}

function classifyBeforeReceiving(previous,candidate){
 if(previous===candidate)return 'migration-aware-sql-only';
 const before=stripSiteIssueSchema(previous),after=stripSiteIssueSchema(candidate);
 if(before.present&&!after.present)throw Error('Site issue schema removal prohibited');
 const base=before.text.replace(/\s+/g,' ').trim()===after.text.replace(/\s+/g,' ').trim()?'migration-aware-sql-only':classifyBeforeSiteIssue(before.text,after.text);
 return !before.present&&after.present?(base==='migration-aware-sql-only'?'migration-aware-site-issue-schema':'migration-aware-site-issue-'+base.slice('migration-aware-'.length)):base;
}

function classifyBeforeTransfer(previous,candidate){
 if(previous===candidate)return 'migration-aware-sql-only';
 const before=stripReceivingSchema(previous),after=stripReceivingSchema(candidate);
 if(before.present&&!after.present)throw Error('Receiving schema removal prohibited');
 const base=before.text.replace(/\s+/g,' ').trim()===after.text.replace(/\s+/g,' ').trim()?'migration-aware-sql-only':classifyBeforeReceiving(before.text,after.text);
 return !before.present&&after.present?(base==='migration-aware-sql-only'?'migration-aware-receiving-schema':'migration-aware-receiving-'+base.slice('migration-aware-'.length)):base;
}

function classifyBeforePhysical(previous,candidate){
 if(previous===candidate)return 'migration-aware-sql-only';
 const before=stripTransferSchema(previous),after=stripTransferSchema(candidate);
 if(before.present&&!after.present)throw Error('Transfer schema removal prohibited');
 const base=before.text.replace(/\s+/g,' ').trim()===after.text.replace(/\s+/g,' ').trim()?'migration-aware-sql-only':classifyBeforeTransfer(before.text,after.text);
 return !before.present&&after.present?(base==='migration-aware-sql-only'?'migration-aware-transfer-schema':'migration-aware-transfer-'+base.slice('migration-aware-'.length)):base;
}

function classifyBeforeMaterialUom(previous,candidate){
 if(previous===candidate)return 'migration-aware-sql-only';
 const before=stripPhysicalSchema(previous),after=stripPhysicalSchema(candidate);
 if(before.present&&!after.present)throw Error('Physical source schema removal prohibited');
 const base=before.text.replace(/\s+/g,' ').trim()===after.text.replace(/\s+/g,' ').trim()?'migration-aware-sql-only':classifyBeforePhysical(before.text,after.text);
 return !before.present&&after.present?(base==='migration-aware-sql-only'?'migration-aware-subcontract-physical-schema':'migration-aware-subcontract-physical-'+base.slice('migration-aware-'.length)):base;
}

function classifyLegacySchema(previous,candidate){
 if(previous===candidate)return 'migration-aware-sql-only';
 const before=stripMaterialUomSchema(previous),after=stripMaterialUomSchema(candidate);
 if(before.present&&!after.present)throw Error('Material UOM definition schema removal prohibited');
 const base=before.text.replace(/\s+/g,' ').trim()===after.text.replace(/\s+/g,' ').trim()?'migration-aware-sql-only':classifyBeforeMaterialUom(before.text,after.text);
 return !before.present&&after.present?(base==='migration-aware-sql-only'?'migration-aware-material-uom-schema':'migration-aware-material-uom-'+base.slice('migration-aware-'.length)):base;
}
function classifyPrePm02(previous,candidate){
 if(previous===candidate)return 'migration-aware-sql-only';
 // Strip only the exact FM02 two-model, 13-parent-field additive contract.
 // Historical predecessor modes stay independently strict; no generic bypass.
 const oldFm02=stripFm02Schema(previous),newFm02=stripFm02Schema(candidate);
 if(oldFm02.present&&!newFm02.present)throw Error('FM02 immutable work-plan schema removal prohibited');
 // Pin C first, then keep every historical A/B/plan/request classifier intact.
 const oldC=stripMaterialUomStageCSchema(oldFm02.text);
 const newC=stripMaterialUomStageCSchema(newFm02.text);
 if(oldC.present&&!newC.present)throw Error('Immutable Stage C source pin removal prohibited');
 const before=stripMaterialUomEffectSchema(oldC.text),after=stripMaterialUomEffectSchema(newC.text);
 if(before.present&&!after.present)throw Error('Material UOM B provenance schema removal prohibited');
 const prior=before.text.replace(/\s+/g,' ').trim()===after.text.replace(/\s+/g,' ').trim()
  ?'migration-aware-sql-only':classifyLegacySchema(before.text,after.text);
 const base=!before.present&&after.present
  ?(prior==='migration-aware-sql-only'?'migration-aware-material-uom-effect-schema'
    :'migration-aware-material-uom-effect-'+prior.slice('migration-aware-'.length))
  :prior;
 // Every predecessor that acquires C must explicitly preserve its three
 // new empty tables and execute C recovery proof. Peel C before retaining
 // the exact older A/B/HR/source contract; never silently drop the C group.
 const mode=!oldC.present&&newC.present
   ?(base==='migration-aware-sql-only'?'migration-aware-material-uom-stage-c-schema'
     :'migration-aware-material-uom-stage-c-'+base.slice('migration-aware-'.length))
   :base;
 return !oldFm02.present&&newFm02.present
   ?(mode==='migration-aware-sql-only'?'migration-aware-fm02-schema'
     :'migration-aware-fm02-'+mode.slice('migration-aware-'.length))
   :mode;
}

// Bounded outer layer. Preserve all pre-PM02 checks, including unchanged
// synthetic classifier fixtures that have no PurchaseRequestLine model.
export function classifySchema(previous,candidate){
 const old=stripBusinessSchema(previous),next=stripBusinessSchema(candidate);
 if(old.present&&!next.present)throw Error('Business function schema removal prohibited');
 const prior=classifyThroughHrAllowance(old.text,next.text);
 if(!old.present&&next.present)return prior==='migration-aware-sql-only'?'migration-aware-business-functions-schema':'migration-aware-business-functions-'+prior.slice('migration-aware-'.length);
 return prior;
}
function classifyThroughHrAllowance(previous,candidate){
 const oldAllowance=stripHrAllowanceSchema(previous),nextAllowance=stripHrAllowanceSchema(candidate);
 if(oldAllowance.present&&!nextAllowance.present)throw Error('HR allowance schema removal prohibited');
 const prior=classifyThroughXpBilling(oldAllowance.text,nextAllowance.text);
 if(!oldAllowance.present&&nextAllowance.present)return prior==='migration-aware-sql-only'?'migration-aware-hr-allowance-schema':'migration-aware-hr-allowance-'+prior.slice('migration-aware-'.length);
 return prior;
}
function classifyThroughXpBilling(previous,candidate){
 const oldXp=stripXpBillingSchema(previous),nextXp=stripXpBillingSchema(candidate);
 if(oldXp.present&&!nextXp.present)throw Error('XP/billing schema removal prohibited');
 const prior=classifyThroughHrAccounting(oldXp.text,nextXp.text);
 if(!oldXp.present&&nextXp.present)return prior==='migration-aware-sql-only'?'migration-aware-xp-billing-schema':'migration-aware-xp-billing-'+prior.slice('migration-aware-'.length);
 return prior;
}
function classifyThroughHrAccounting(previous,candidate){
 const old=stripExactSuccessorSchema(previous),next=stripExactSuccessorSchema(candidate);
 if(old.present&&!next.present)throw Error('HR/accounting successor schema removal prohibited');
 if(!old.present&&next.present){
  const prior=old.text.split(/\r?\n/).map(l=>l.trim()).filter(Boolean).join('\n')===next.text.split(/\r?\n/).map(l=>l.trim()).filter(Boolean).join('\n')?'migration-aware-sql-only':classifyBeforeHrAccountingSuccessor(old.text,next.text);
  return prior==='migration-aware-sql-only'?'migration-aware-hr-accounting-successor-schema':'migration-aware-hr-accounting-successor-'+prior.slice('migration-aware-'.length);
 }
 return classifyBeforeHrAccountingSuccessor(old.text,next.text);
}
function classifyBeforeHrAccountingSuccessor(previous,candidate){
 if(previous===candidate)return 'migration-aware-sql-only';
 const oldSs16=stripSs16ReleaseSchema(previous),newSs16=stripSs16ReleaseSchema(candidate);
 if(oldSs16.present&&!newSs16.present)throw Error('SS16 correction schema removal prohibited');
 if(!oldSs16.present&&newSs16.present)return wrapSs16Mode(classifyPreSs16(previous,newSs16.text));
 return classifyPreSs16(oldSs16.text,newSs16.text);
}
function classifyPreSs16(previous,candidate){
 if(previous===candidate)return 'migration-aware-sql-only';
 // Only exact PUR12/PUR07 increments may wrap earlier bounded purchasing
 // migrations; legacy synthetic fixtures retain the previous classifier.
 const hasSuccessor=s=>/\b(?:PoDispatchEvent|poDispatchEvents|poDispatchEvidence|supplierShortNameSnapshot|po_display_number|supplier_short_name_snapshot|short_name)\b/.test(s);
 if(hasSuccessor(previous)||hasSuccessor(candidate))return classifySuccessorPreparation(previous,candidate,classifyPreSuccessor);
 return classifyPreSuccessor(previous,candidate);
}
function classifyPreSuccessor(previous,candidate){
 if(previous===candidate)return 'migration-aware-sql-only';
 const hasOrder=s=>/^model PurchaseOrder \{/m.test(s);
 if(!hasOrder(previous)&&!hasOrder(candidate))return classifyPrePurchasing(previous,candidate);
 return classifyPurchasingPreparation(previous,candidate,classifyPrePurchasing);
}

function classifyPrePurchasing(previous,candidate){
 if(previous===candidate)return 'migration-aware-sql-only';
 const hasModel=s=>/^model PurchaseRequestLine \{/m.test(s);
 if(!hasModel(previous)&&!hasModel(candidate))return classifyPrePm02(previous,candidate);
 const before=stripPm02Schema(previous),after=stripPm02Schema(candidate);
 if(before.present&&!after.present)throw Error('PM02 schema removal prohibited');
 if(!before.present&&after.present)return classifyPm02Preparation(previous,candidate);
 return classifyPrePm02(before.text,after.text);
}

// Compose only the exact PM02 increment with previously bounded contracts.
export function classifyPm02Preparation(previous,candidate){
 const before=stripPm02Schema(previous),after=stripPm02Schema(candidate);
 if(before.present||!after.present)throw Error('PM02 preparation requires an additive increment');
 const prior=normalizePm02Schema(before.text)===normalizePm02Schema(after.text)
  ?'migration-aware-sql-only':classifyPrePm02(before.text,after.text);
 return prior==='migration-aware-sql-only'
  ?'migration-aware-pm02-schema'
  :'migration-aware-pm02-'+prior.slice('migration-aware-'.length);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [previous, candidate] = process.argv.slice(2);
  if (!previous || !candidate) throw new Error('Usage: schema-contract.mjs <previous.prisma> <candidate.prisma>');
  console.log(classifySchema(readFileSync(previous, 'utf8'), readFileSync(candidate, 'utf8')));
}
