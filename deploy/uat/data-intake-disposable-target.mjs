// DATA01/02: reconcile against a synthetic Company in an owned fixture database.
import {createRequire} from 'node:module';
import {isIP} from 'node:net';
import {pathToFileURL} from 'node:url';
import {planMasterCsvAgainstSnapshot,readIntakeJson} from './data-master-intake.mjs';
import {bindMasterPlan,checkMasterSourcePin} from './data-master-reconciliation-pin.mjs';

const MAX_TARGET_ROWS = 5000;
const companyCodePattern = /^SYN_[A-Z0-9_]{1,46}$/u;
const identityPattern = /^[0-9a-f]{32}$/u;

// All identifiers and SQL fragments are fixed in source. Foreign reference
// joins are scoped to the current Company/Project before any names are read.
const projections = {
  uom: `SELECT r.uom_code "uomCode", r.uom_name "uomName",
               r.decimal_places "decimalPlaces", r.is_active "isActive"
        FROM public.units_of_measure r WHERE r.company_id = $1::uuid`,
  supplier: `SELECT r.supplier_code "supplierCode", r.supplier_name "supplierName",
                    r.short_name "shortName", r.is_active "isActive"
             FROM public.suppliers r WHERE r.company_id = $1::uuid`,
  employee: `SELECT r.employee_code "employeeCode", r.employee_name "employeeName",
                    r.job_title "jobTitle", r.is_active "isActive"
             FROM public.employees r WHERE r.company_id = $1::uuid`,
  material: `SELECT r.material_code "materialCode", r.material_name "materialName",
                    left(r.description, 10001) AS description, u.uom_code "defaultUomCode",
                    r.material_category "materialCategory", r.is_active "isActive"
             FROM public.materials r
             LEFT JOIN public.units_of_measure u ON u.id = r.default_uom_id AND u.company_id = r.company_id
             WHERE r.company_id = $1::uuid`,
  documentType: `SELECT r.document_type_code "documentTypeCode", r.document_type_name "documentTypeName",
                        r.is_active "isActive"
                 FROM public.document_types r WHERE r.company_id = $1::uuid`,
  customer: `SELECT r.customer_code "customerCode", r.customer_name "customerName", r.is_active "isActive"
             FROM public.customers r WHERE r.company_id = $1::uuid`,
  status: `SELECT r.entity_type "entityType", r.status_code "statusCode", r.is_active "isActive"
           FROM public.status_definitions r WHERE r.company_id = $1::uuid AND r.entity_type = 'PROJECT'`,
  project: `SELECT r.project_code "projectCode", r.project_name "projectName",
                   c.customer_code "customerCode", s.status_code "statusCode",
                   r.contract_value::text "contractValue", r.contract_currency_code "contractCurrencyCode",
                   to_char(r.planned_start_date, 'YYYY-MM-DD') "plannedStartDate",
                   to_char(r.planned_completion_date, 'YYYY-MM-DD') "plannedCompletionDate",
                   r.location, left(r.description, 10001) AS description, r.is_active "isActive"
            FROM public.projects r
            LEFT JOIN public.customers c ON c.id = r.customer_id AND c.company_id = r.company_id
            LEFT JOIN public.status_definitions s ON s.id = r.status_definition_id
              AND s.company_id = r.company_id AND s.entity_type = 'PROJECT'
            WHERE r.company_id = $1::uuid`,
  warehouse: `SELECT r.warehouse_code "warehouseCode", r.warehouse_name "warehouseName",
                     CASE WHEN r.project_id IS NOT NULL THEN coalesce(p.project_code, '') END "projectCode",
                     r.is_site_warehouse "isSiteWarehouse", r.location, r.is_active "isActive"
              FROM public.warehouses r
              LEFT JOIN public.projects p ON p.id = r.project_id AND p.company_id = r.company_id
              WHERE r.company_id = $1::uuid`,
  wbs: `SELECT p.project_code "projectCode", r.wbs_code "wbsCode", r.wbs_name "wbsName",
               CASE WHEN r.parent_id IS NOT NULL THEN coalesce(w.wbs_code, '') END "parentWbsCode",
               r.is_active "isActive"
        FROM public.wbs_elements r
        JOIN public.projects p ON p.id = r.project_id
        LEFT JOIN public.wbs_elements w ON w.id = r.parent_id AND w.project_id = r.project_id
        WHERE p.company_id = $1::uuid`,
  costCode: `SELECT r.cost_code "costCode", r.cost_name "costName", r.is_active "isActive"
             FROM public.cost_codes r WHERE r.company_id = $1::uuid`,
  boq: `SELECT p.project_code "projectCode", r.boq_name "boqName", r.currency_code "currencyCode"
        FROM public.boqs r
        LEFT JOIN public.projects p ON p.id = r.project_id AND p.company_id = r.company_id
        WHERE r.company_id = $1::uuid`,
  boqSection: `SELECT p.project_code "projectCode", r.section_code "sectionCode", r.section_name "sectionName",
                      r.sort_order "sortOrder", r.is_active "isActive"
               FROM public.boq_sections r JOIN public.boqs b ON b.id = r.boq_id
               LEFT JOIN public.projects p ON p.id = b.project_id AND p.company_id = b.company_id
               WHERE b.company_id = $1::uuid`,
  boqItem: `SELECT p.project_code "projectCode", s.section_code "sectionCode", r.item_code "itemCode",
                   r.description, r.quantity::text, u.uom_code "uomCode", r.rate::text,
                   w.wbs_code "wbsCode", c.cost_code "costCode", r.sort_order "sortOrder", r.is_active "isActive"
            FROM public.boq_items r JOIN public.boqs b ON b.id = r.boq_id
            LEFT JOIN public.projects p ON p.id = b.project_id AND p.company_id = b.company_id
            LEFT JOIN public.boq_sections s ON s.id = r.section_id AND s.boq_id = b.id
            LEFT JOIN public.units_of_measure u ON u.id = r.uom_id AND u.company_id = b.company_id
            LEFT JOIN public.wbs_elements w ON w.id = r.wbs_id AND w.project_id = p.id
            LEFT JOIN public.cost_codes c ON c.id = r.cost_code_id AND c.company_id = b.company_id
            WHERE b.company_id = $1::uuid`,
};

export function requireFixtureUrl(raw, identity) {
  const url = new URL(raw);
  if (!identityPattern.test(identity) || url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1'
      || !url.port || !url.username || !url.password || url.pathname !== `/data_intake_${identity}`
      || url.hash || (url.search !== '' && url.search !== '?schema=public')) {
    throw Error('DISPOSABLE_DATABASE_REQUIRED');
  }
}

export async function isDataIntakeFixture(tx, identity) {
  const [proof] = await tx.$queryRaw`
    SELECT current_database() AS db, host(inet_server_addr()) AS address,
           current_setting('data_intake_fixture.identity', true) AS identity,
           current_setting('data_intake_fixture.podman_address', true) AS podman_address
  `;
  if (!proof || typeof identity !== 'string' || !identityPattern.test(identity) ||
      proof.db !== `data_intake_${identity}` || proof.identity !== identity) return false;
  const pinned = process.env.DATA_INTAKE_PODMAN_SERVER_ADDR;
  if (pinned === undefined) return proof.address === '127.0.0.1';
  // Explicit Podman fixture only: require independently inspected private IPv4
  // and an exact marker installed in the newly owned database.
  const privateAddress = isIP(pinned) === 4 && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/.test(pinned);
  return privateAddress && proof.address === pinned && proof.podman_address === pinned;
}

function hold(code) {
  return {
    status: 'HOLD', counts: {}, issues: [{side: 'target', kind: 'snapshot', row: 0, code}],
    writeCount: 0, actualImport: false, productionAuthorized: false,
  };
}

// Read-only projections can be reused inside an owned Serializable write
// transaction. The caller owns transaction isolation and canonical writes.
export async function readOwnedMasterSnapshot(tx, identity, companyCode, expectedCompanyId) {
  if (typeof companyCode !== 'string' || !companyCodePattern.test(companyCode) ||
      typeof identity !== 'string' || !identityPattern.test(identity)) return {hold: 'INTAKE_SCOPE_INVALID'};
  if (!await isDataIntakeFixture(tx, identity)) return {hold: 'DISPOSABLE_DATABASE_REQUIRED'};
  const companies = await tx.$queryRaw`
    SELECT id, company_code "companyCode", company_name "companyName",
           base_currency_code "baseCurrencyCode", is_active "isActive"
    FROM public.companies WHERE company_code = ${companyCode}
  `;
  const [company] = companies;
  if (companies.length !== 1 || !company?.isActive || company.companyCode !== companyCode ||
      typeof company.id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(company.id) ||
      (expectedCompanyId !== undefined && company.id !== expectedCompanyId)) return {hold: 'TARGET_COMPANY_NOT_ACTIVE_OR_SCOPE_MISMATCH'};
  const {id, ...publicCompany} = company;
  const target = {company: [publicCompany]};
  for (const [kind, query] of Object.entries(projections)) {
    const rows = await tx.$queryRawUnsafe(`${query} ORDER BY r.id LIMIT ${MAX_TARGET_ROWS + 1}`, id);
    if (rows.length > MAX_TARGET_ROWS) return {hold: 'TARGET_ROW_LIMIT'};
    target[kind] = rows.map(row => ({...row, companyCode}));
  }
  return {target};
}

async function snapshot(prisma, identity, companyCode) {
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const result = await readOwnedMasterSnapshot(tx, identity, companyCode);
    // Preserve existing read-only receipt semantics.
    return result.hold === 'TARGET_COMPANY_NOT_ACTIVE_OR_SCOPE_MISMATCH' ? {hold: 'TARGET_COMPANY_NOT_ACTIVE'} : result;
  }, {isolationLevel: 'RepeatableRead'});
}

export async function reconcileDisposableTarget({url, identity, companyCode, source, pinMode, expectedSourceFingerprint, expectedTargetFingerprint}) {
  if (typeof identity !== 'string' || typeof companyCode !== 'string' || !companyCodePattern.test(companyCode)) {
    return hold('INTAKE_SCOPE_INVALID');
  }
  try {
    requireFixtureUrl(url, identity);
  } catch {
    return hold('DISPOSABLE_DATABASE_REQUIRED');
  }

  const pinned = pinMode !== undefined || expectedSourceFingerprint !== undefined || expectedTargetFingerprint !== undefined;
  if (pinned) {
    const sourceCheck = checkMasterSourcePin(companyCode,source,pinMode,expectedSourceFingerprint,expectedTargetFingerprint);
    if (sourceCheck.status === 'HOLD') return sourceCheck;
  }

  let prisma;
  try {
    const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
    const {PrismaClient} = require('@prisma/client');
    prisma = new PrismaClient({datasourceUrl: url, log: []});
    const result = await snapshot(prisma, identity, companyCode);
    if (result.hold) return hold(result.hold);
    const plan = planMasterCsvAgainstSnapshot(source, result.target, companyCode);
    return pinned ? bindMasterPlan({companyCode,source,target:result.target,plan,mode:pinMode,expectedSourceFingerprint,expectedTargetFingerprint}) : plan;
  } catch {
    return hold('TARGET_SNAPSHOT_FAILED');
  } finally {
    await prisma?.$disconnect().catch(() => {});
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  let result;
  try {
    const [companyCode,pinMode,expectedSourceFingerprint,expectedTargetFingerprint] = process.argv.slice(2);
    if (!(process.argv.length === 3 || (process.argv.length === 4 && pinMode === 'fingerprint') || (process.argv.length === 6 && pinMode === 'compare'))) throw Error('INTAKE_SCOPE_INVALID');
    const source = await readIntakeJson(process.stdin);
    result = await reconcileDisposableTarget({
      companyCode, source, pinMode, expectedSourceFingerprint, expectedTargetFingerprint, url: process.env.DATA_INTAKE_FIXTURE_DATABASE_URL,
      identity: process.env.DATA_INTAKE_FIXTURE_IDENTITY,
    });
  } catch {
    result = hold('INTAKE_INPUT_INVALID');
  }
  console.log(JSON.stringify(result));
  if (result.status === 'HOLD') process.exitCode = 1;
}
