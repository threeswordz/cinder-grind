import {verifyBusinessHistoricalIncrement} from './business-functions-release-contract.mjs';
import {verifyGlOperationalHistoricalIncrement} from './gl-operational-release-contract.mjs';
import {verifyProjectAccessHistoricalIncrement} from './project-access-release-contract.mjs';
import {verifySiteChangeHistoricalIncrement} from './site-change-release-contract.mjs';
import {verifyAllowanceHistoricalIncrement} from './hr-allowance-historical.mjs';
import {verifyXpBillingHistoricalIncrement} from './xp-billing-historical.mjs';
import {verifySuccessorHistoricalIncrement} from './successor-release-preflight.mjs';
import {assertSs16AppliedHistory} from './ss16-release-contract.mjs';
import {stripSuccessorSchema,successorFlags,pur12Columns} from './purchasing-successor-schema-preparation.mjs';
import {verifiedPur12HistoricalColumns,verifiedPur07HistoricalTables} from './purchasing-successor-historical.mjs';
const successors=successorFlags();
import {purchasingUpgradeFlags,purchasingHistoricalNames,verifiedPurchasingHistoricalColumns} from './purchasing-historical-columns.mjs';
const purchasingFlags=purchasingUpgradeFlags();
import {pm02Columns} from './pm02-schema-preparation.mjs';
import {verifiedPm02HistoricalColumns} from './pm02-historical-columns.mjs';
const materialUomStageCApproved=process.env.MATERIAL_UOM_STAGE_C_SCHEMA_UPGRADE==='YES';
import {materialUomCatalog,verifyMaterialUomCatalog} from './material-uom-catalog-contract.mjs';
import {dec054Catalog,verifyDec054Catalog} from './dec054-permission-catalog.mjs';
import {fm02Catalog,verifyFm02Catalog} from './fm02-permission-catalog.mjs';
const fm02Approved=process.env.FM02_SCHEMA_UPGRADE==='YES';
const pm02Approved=process.env.PM02_SCHEMA_UPGRADE==='YES';
const materialUomApproved=process.env.MATERIAL_UOM_SCHEMA_UPGRADE==='YES';
const materialUomEffectApproved=process.env.MATERIAL_UOM_EFFECT_SCHEMA_UPGRADE==='YES';
import {physicalCatalog,verifyPhysicalCatalog} from './subcontract-physical-catalog-contract.mjs';
const physicalApproved=process.env.SUBCONTRACT_PHYSICAL_SCHEMA_UPGRADE==='YES';
import {transferCatalog,verifyTransferCatalog} from './transfer-catalog-contract.mjs';
const transferApproved=process.env.TRANSFER_SCHEMA_UPGRADE==='YES';
import {receivingCatalog,verifyReceivingCatalog} from './receiving-catalog-contract.mjs';
const receivingApproved=process.env.RECEIVING_SCHEMA_UPGRADE==='YES';
import {siteIssueCatalog,verifySiteIssueCatalog} from './site-issue-catalog-contract.mjs';
const siteIssueApproved=process.env.SITE_ISSUE_SCHEMA_UPGRADE==='YES';
import {planIssueCatalog,verifyPlanIssueCatalog} from './material-plan-issue-catalog-contract.mjs';
const planIssueApproved=process.env.MATERIAL_PLAN_ISSUE_SCHEMA_UPGRADE==='YES';
import {materialPlanCatalog,verifyMaterialPlanCatalog} from './material-plan-catalog-contract.mjs';
const materialPlanApproved=process.env.MATERIAL_PLAN_SCHEMA_UPGRADE==='YES';
import {materialRequestCatalog,verifyMaterialRequestCatalog} from './material-request-catalog-contract.mjs';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { boqCatalog, verifyBoqCatalog } from './boq-catalog-contract.mjs';
import { hrCatalog, verifyHrCatalog } from './hr-catalog-contract.mjs';
import { stockCountCatalog, verifyStockCountCatalog } from './stock-count-catalog-contract.mjs';
import { verifyEquipmentHistoricalIncrement } from './equipment-successor-historical.mjs';
import { assertHistoricalTables } from './historical-snapshot.mjs';

const [mode, previousRoot, manifestPath, keyPath] = process.argv.slice(2);
let target; try { target = new URL(process.env.DATABASE_URL ?? ''); } catch { throw new Error('Invalid disposable HR proof target.'); }
if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RC_NON_PRODUCTION_CONFIRMED !== 'YES' ||
    !['localhost','127.0.0.1','[::1]'].includes(target.hostname) ||
    !/^\/construction_erp_v10e_(upgrade|hrrestore|rollback)_[a-f0-9]{12}$/.test(target.pathname) ||
    !['snapshot','verify','rollback','protect','restored'].includes(mode) || !previousRoot || !manifestPath) {
  throw new Error('HR upgrade proof requires the exact disposable CI rehearsal context.');
}
// A real nonempty HR document recovery is limited to an isolated CI host,
 // an exact disposable rehearsal DB and a named temporary storage directory.
const attachmentRecovery = (process.env.HR_DOCUMENT_SCHEMA_UPGRADE === 'YES' || pm02Approved || purchasingFlags.pur04 || purchasingFlags.pur01 || successors.pur12 || successors.pur07) &&
  ['protect', 'restored'].includes(mode);
if (attachmentRecovery) {
  const storage = process.env.HR_ATTACHMENT_RECOVERY_STORAGE_ROOT;
  if (!storage || !/^\/tmp\/construction-erp-v10e-migration\.[^/]+\/hr-attachment-(source|restored)$/.test(storage)) {
    throw new Error('Nonempty HR attachment recovery requires verified isolated temporary storage.');
  }
  process.env.STORAGE_ROOT = storage;
}
const candidate = createRequire(resolve('apps/api/package.json'));
const runtime = ['snapshot','rollback'].includes(mode) ? createRequire(resolve(previousRoot,'apps/api/package.json')) : candidate;
const { PrismaClient } = runtime('@prisma/client');
const db = new PrismaClient();
const protect = (path,value) => writeFileSync(path, JSON.stringify(value), {mode:0o600});
const load = path => {try{return JSON.parse(readFileSync(path,'utf8'));}catch{throw new Error('Protected CI proof input is unavailable or invalid.');}};
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stockCountApproved = process.env.STOCK_COUNT_SCHEMA_UPGRADE === 'YES';
const materialRequestApproved=process.env.MATERIAL_REQUEST_SCHEMA_UPGRADE==='YES';
const knownCatalog = [...boqCatalog,...hrCatalog,...(stockCountApproved ? stockCountCatalog : []),...(materialRequestApproved ? materialRequestCatalog : []),...(materialPlanApproved ? materialPlanCatalog : []),...(planIssueApproved ? planIssueCatalog : []),...(siteIssueApproved ? siteIssueCatalog : []),...(receivingApproved ? receivingCatalog : []),...(transferApproved ? transferCatalog : []),...(physicalApproved ? physicalCatalog : []),...(materialUomApproved ? materialUomCatalog : []),...dec054Catalog,...(fm02Approved ? fm02Catalog : [])];
const provenanceColumns = {
  projects:['contract_currency_code'],
  boqs:['currency_code'],
  supplier_quotations:['currency_code'],
  quotation_awards:['currency_code'],
  ...(pm02Approved ? {purchase_request_lines:pm02Columns} : {}),
  ...((purchasingFlags.pur04||purchasingFlags.pur01||successors.pur12) ? {purchase_orders:[...purchasingHistoricalNames(purchasingFlags),...(successors.pur12?pur12Columns.purchase_orders:[])]} : {}),
  ...(successors.pur12 ? {customers:pur12Columns.customers,suppliers:pur12Columns.suppliers} : {}),
  ...(fm02Approved ? {activity_progress:['completed_quantity','source_budget_revision_line_id','source_uom_id']} : {}),
  ...(receivingApproved ? {goods_receipts:['delivery_id']} : {}),
  ...((stockCountApproved||transferApproved) ? { stock_transactions:[...(stockCountApproved?['stock_count_id']:[]),...(transferApproved?['transfer_receipt_line_id']:[])] } : {}),
};

async function snapshot(before) {
  const equipment=await verifyEquipmentHistoricalIncrement(db,before?.migrations);
  const hrAccounting=await verifySuccessorHistoricalIncrement(db,before?.migrations,process.env.HR_ACCOUNTING_SUCCESSOR_UPGRADE==='YES');
  const xpBilling=await verifyXpBillingHistoricalIncrement(db,before,process.env.XP_BILLING_SCHEMA_UPGRADE==='YES');
  const allowance=await verifyAllowanceHistoricalIncrement(db,before,process.env.HR_ALLOWANCE_SCHEMA_UPGRADE==='YES');
  await verifyGlOperationalHistoricalIncrement(db,before,process.env.GL_OPERATIONAL_UPGRADE==='YES');
  const business=await verifyBusinessHistoricalIncrement(db,before,process.env.BUSINESS_FUNCTIONS_UPGRADE==='YES');
  await verifyProjectAccessHistoricalIncrement(db,before,process.env.PROJECT_ACCESS_UPGRADE==='YES');
  const siteChange=await verifySiteChangeHistoricalIncrement(db,before,process.env.SITE_CHANGE_UPGRADE==='YES');
  const tables = await db.$queryRaw`SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> '_prisma_migrations' ORDER BY tablename`;
  const catalog = await db.permission.findMany({where:{id:{in:knownCatalog.map(p=>p.id)}}});
  const present = catalog.map(p=>p.id).sort();
  const rawCatalog = await db.$queryRaw`SELECT * FROM permissions`;
  verifyBoqCatalog(rawCatalog.filter(p=>boqCatalog.some(x=>x.id===p.id)));
  verifyHrCatalog(rawCatalog.filter(p=>hrCatalog.some(x=>x.id===p.id)),!['snapshot','rollback'].includes(mode));
  if (stockCountApproved) {
    verifyStockCountCatalog(
      rawCatalog.filter(p=>stockCountCatalog.some(x=>x.id===p.id)),
      !['snapshot','rollback'].includes(mode),
    );
  }
  // Existing catalog rows are included in the digest, including creation dates.
  // Only exact reviewed definitions absent in the predecessor may be separated.
  if(materialRequestApproved)verifyMaterialRequestCatalog(rawCatalog.filter(p=>materialRequestCatalog.some(x=>x.id===p.id)),!['snapshot','rollback'].includes(mode));
  if(materialPlanApproved)verifyMaterialPlanCatalog(rawCatalog.filter(p=>materialPlanCatalog.some(x=>x.id===p.id)),!['snapshot','rollback'].includes(mode));
  if(planIssueApproved)verifyPlanIssueCatalog(rawCatalog.filter(p=>planIssueCatalog.some(x=>x.id===p.id)),!['snapshot','rollback'].includes(mode));
  if(receivingApproved)verifyReceivingCatalog(rawCatalog.filter(p=>receivingCatalog.some(x=>x.id===p.id)),!['snapshot','rollback'].includes(mode));
  if(siteIssueApproved)verifySiteIssueCatalog(rawCatalog.filter(p=>siteIssueCatalog.some(x=>x.id===p.id)),!['snapshot','rollback'].includes(mode));
  if(materialUomApproved)verifyMaterialUomCatalog(rawCatalog.filter(p=>materialUomCatalog.some(x=>x.id===p.id)),!['snapshot','rollback'].includes(mode));
  if(physicalApproved)verifyPhysicalCatalog(rawCatalog.filter(p=>physicalCatalog.some(x=>x.id===p.id)),!['snapshot','rollback'].includes(mode));
  if(transferApproved)verifyTransferCatalog(rawCatalog.filter(p=>transferCatalog.some(x=>x.id===p.id)),!['snapshot','rollback'].includes(mode));
  // The upgrade may omit from its after-hash only these two verified new
  // DEC-054 definitions. The pre-upgrade/rollback snapshot has neither; old
  // permission rows and every role grant remain within the preserved digest.
  if(mode==='verify')verifyDec054Catalog(rawCatalog.filter(p=>dec054Catalog.some(x=>x.id===p.id)));
  // FM02 is two exact additive permission definitions, not new role/user grants.
  // Verify every field before excluding only their IDs from the old-row digest.
  if(fm02Approved&&mode==='verify')verifyFm02Catalog(rawCatalog.filter(p=>fm02Catalog.some(x=>x.id===p.id)));

  const excluded = knownCatalog.filter(p=>!(before?.catalogPresent??present).includes(p.id)).map(p=>p.id).concat(equipment.ids,hrAccounting.ids,xpBilling.ids,business.ids,siteChange.ids);
  const hashes={}, columns={};
  const identities=mode==='verify'&&successors.pur12?await verifiedPur12HistoricalColumns(db):{};
  if(mode==='verify'&&successors.pur07)await verifiedPur07HistoricalTables(db);
  for(const {tablename:name} of tables){
    if(!/^[a-z_]+$/.test(name))throw new Error('Unexpected rehearsal table');
    columns[name]=(await db.$queryRaw`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=${name} ORDER BY column_name`).map(c=>c.column_name);
    const prior=before?.columns[name];
    const added=prior?columns[name].filter(c=>!prior.includes(c)):[];
    if(prior){
      assert.ok(prior.every(c=>columns[name].includes(c)),'Historical column removal');
      assert.ok(added.every(c=>[...(provenanceColumns[name]??[]),...(xpBilling.columns[name]??[])].includes(c)),'Unapproved old-table column change');
    }
    if(name==='goods_receipts'&&added.includes('delivery_id'))assert.equal((await db.$queryRawUnsafe('SELECT count(*)::text AS n FROM goods_receipts WHERE delivery_id IS NOT NULL'))[0].n,'0','No receiving backfill');
    if(name==='activity_progress'&&fm02Approved&&mode==='verify'){
      // Exact three nullable FM02 columns only; old measured progress stays intact.
      assert.deepEqual([...added].sort(),['completed_quantity','source_budget_revision_line_id','source_uom_id'].sort(),'FM02 activity_progress column additions must be exact');
      assert.equal((await db.$queryRawUnsafe('SELECT count(*)::text AS n FROM activity_progress WHERE completed_quantity IS NOT NULL OR source_budget_revision_line_id IS NOT NULL OR source_uom_id IS NOT NULL'))[0].n,'0','FM02 cannot backfill historical progress quantities');
    }
    if(name==='purchase_request_lines'&&pm02Approved&&mode==='verify'){
      const verified=await verifiedPm02HistoricalColumns(db);
      assert.deepEqual([...added].sort(),verified.sort(),'Exact PM02 historical columns required');
    }
    if(mode==='verify'&&(Object.hasOwn(identities,name)||name==='purchase_orders'&&(purchasingFlags.pur04||purchasingFlags.pur01))){
      const verified=[...(identities[name]??[]),...(name==='purchase_orders'?await verifiedPurchasingHistoricalColumns(db,purchasingFlags):[]),...(xpBilling.columns[name]??[])];
      assert.deepEqual([...added].sort(),verified.sort(),'Exact purchasing historical columns required');
    }
    const [row]=await db.$queryRawUnsafe(`SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg((to_jsonb(t)-$1::text[])::text,E'\n' ORDER BY (to_jsonb(t)-$1::text[])::text),''),'UTF8')),'hex') AS digest FROM "${name}" t ${name==='permissions'?'WHERE id <> ALL($2::uuid[])':''}`, ... (name==='permissions'?[added,excluded]:[added]));
    hashes[name]=row;
  }
  const migrations=await db.$queryRaw`SELECT migration_name,checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`;
  return {tables:hashes,columns,catalogPresent:present,migrations,equipmentPresent:equipment.present,hrAccountingPresent:hrAccounting.present,xpBilling,allowance,business };
}

async function service(){
  const {PrismaService}=candidate('./dist/prisma/prisma.service.js');
  const {hrFixture,hrFacts}=candidate('./dist/hr/hr-test-fixture.js');
  return {PrismaService,hrFixture,hrFacts};
}
try {
  if(mode==='snapshot') protect(manifestPath,await snapshot());
  else if(mode==='verify'||mode==='rollback'){
    const before=load(manifestPath),after=await snapshot(before);
    if(mode==='rollback'){
      assert.deepEqual(after.tables,before.tables,'Restored predecessor rows/table inventory changed');
      assert.deepEqual(after.columns,before.columns,'Restored predecessor columns changed');
      assert.deepEqual(after.catalogPresent,before.catalogPresent,'Restored predecessor catalog changed');
      assert.deepEqual(after.migrations,before.migrations,'Restored predecessor migrations changed');
    }else {
      if(process.env.SS16_SCHEMA_UPGRADE==='YES')assertSs16AppliedHistory(before.migrations,after.migrations);
      assertHistoricalTables(
      before.tables,
      after.tables,
      process.env.HR_SCHEMA_UPGRADE === 'YES',
      process.env.HR_DOCUMENT_SCHEMA_UPGRADE === 'YES',
      stockCountApproved, materialRequestApproved,materialPlanApproved,planIssueApproved,siteIssueApproved,receivingApproved,transferApproved,physicalApproved,materialUomApproved,materialUomEffectApproved,materialUomStageCApproved,fm02Approved,successors.pur07,after.equipmentPresent,process.env.SS16_SCHEMA_UPGRADE==='YES',after.hrAccountingPresent,after.xpBilling,after.allowance,after.business,
      );
    }
    for(const migration of before.migrations)assert.deepEqual(after.migrations.find(m=>m.migration_name===migration.migration_name),migration);
    console.log(mode==='rollback'?'HR_EXACT_PREDECESSOR_ROLLBACK_ROWS_PRESERVED':'HR_PREDECESSOR_ROWS_AND_MIGRATIONS_PRESERVED');
  } else {
    if(!keyPath)throw new Error('External disposable key custody file required');
    if(mode==='protect') protect(keyPath,{keys:{recover1:randomBytes(32).toString('base64'),recover2:randomBytes(32).toString('base64')},active:'recover1'});
    const custody=load(keyPath);
    process.env.HR_PRIVATE_KEYS=JSON.stringify(custody.keys); process.env.HR_PRIVATE_ACTIVE_KEY_ID=custody.active;
    const {PrismaService,hrFixture,hrFacts}=await service();
    const prisma=new PrismaService();await prisma.$connect();
    try {
      if(mode==='protect'){
        const f=await hrFixture(prisma),auth=f.actors.hr.auth,companyId=f.company.id,employeeId=f.legacy.id;
        const original={employee:await prisma.employee.findUniqueOrThrow({where:{id:employeeId}}),
          user:await prisma.user.findUniqueOrThrow({where:{id:f.legacyUser.id}}),member:await prisma.projectMember.findUniqueOrThrow({where:{id:f.legacyMember.id}})};
        await f.service.employment(auth,companyId,employeeId,{requestId:randomUUID(),expectedVersion:0,facts:hrFacts({reason:'Synthetic protected historical reason'})});
        await f.service.privateWrite(auth,companyId,employeeId,'identity',{requestId:randomUUID(),expectedVersion:0,values:{identityNumber:'Synthetic protected restore identity'},reason:'Synthetic private identity correction'});
        await f.service.privateWrite(auth,companyId,employeeId,'bank',{requestId:randomUUID(),expectedVersion:0,values:{accountNumber:'Synthetic protected restore bank v1'},reason:'Synthetic bank correction'});
        process.env.HR_PRIVATE_ACTIVE_KEY_ID='recover2'; custody.active='recover2'; protect(keyPath,custody);
        await f.service.privateWrite(auth,companyId,employeeId,'bank',{requestId:randomUUID(),expectedVersion:1,values:{accountNumber:'Synthetic protected restore bank v2'},reason:'Synthetic bank correction v2'});
        const identity=await f.service.privateRead(auth,companyId,employeeId,'identity',1),bank1=await f.service.privateRead(auth,companyId,employeeId,'bank',1),bank2=await f.service.privateRead(auth,companyId,employeeId,'bank',2);
        const history=await f.service.history(auth,companyId,employeeId);
        const reason=await f.service.employmentReason(auth,companyId,employeeId,history.employment.revisions[0].id);
        let documentProof = null;
        if (attachmentRecovery) {
          const permissionCodes = ['hr.documents.view', 'hr.documents.manage'];
          const capabilities = await prisma.permission.findMany({
            where: { permissionCode: { in: permissionCodes } },
          });
          assert.equal(capabilities.length, 2, 'Protected Documents capabilities must be migrated');
          await prisma.rolePermission.createMany({ data: capabilities.map(row => ({
            roleId: f.actors.hr.role.id, permissionId: row.id,
          })), skipDuplicates: true });
          await prisma.hrCompanyAccess.create({ data: {
            companyId, userId: auth.userId, category: 'documents',
            reasonCode: 'OWNER_APPROVED_SCOPE', updatedByUserId: f.actors.admin.auth.userId,
          } });
          const documentType = await prisma.documentType.create({ data: {
            companyId, documentTypeCode: 'HRA-RESTORE-' + f.suffix,
            documentTypeName: 'Synthetic HR recovery evidence',
          } });
          const plaintext = Buffer.from('SYNTHETIC-NONEMPTY-HR-DOCUMENT-RESTORE-' + f.suffix);
          const checksum = createHash('sha256').update(plaintext).digest('hex');
          const receipt = await f.service.uploadDocument(auth, companyId, employeeId,
            { requestId: randomUUID(), documentTypeId: documentType.id, expectedVersion: '0' },
            { originalname: 'synthetic-recovery.txt', mimetype: 'text/plain', buffer: plaintext });
          assert.equal(receipt.version, 1);
          documentProof = { attachmentId: receipt.id, checksum };
          console.log('HR_NONEMPTY_ATTACHMENT_CIPHERTEXT_CUSTODY_SNAPSHOT_CREATED');
        }
        protect(manifestPath,{documentProof,
          syntheticSessionToken: attachmentRecovery ? f.actors.hr.session.sessionToken : null,
          companyId,employeeId,userId:auth.userId,sessionId:auth.sessionId,legacyUserId:f.legacyUser.id,memberId:f.legacyMember.id,
          revisionId:history.employment.revisions[0].id,expected:{identity:digest(identity),bank1:digest(bank1),bank2:digest(bank2),reason:digest(reason),original:digest(original)}});
        console.log('HR_NONEMPTY_ENCRYPTED_RECORD_FIXTURE_CREATED');
      }else{
        const {AuditService}=candidate('./dist/audit/audit.service.js'),{HrService}=candidate('./dist/hr/hr.service.js'),{HrPrivateCrypto}=candidate('./dist/hr/hr-private-crypto.js');
        const f=load(manifestPath),auth={userId:f.userId,companyId:f.companyId,sessionId:f.sessionId,email:'',displayName:'',roleCodes:[],permissions:[],csrfTokenHash:''};
        const {ProjectAccessService}=candidate('./dist/projects/project-access.service.js'),{ProjectScopeService}=candidate('./dist/authorization/project-scope.service.js'),{AuthorizationService}=candidate('./dist/authorization/authorization.service.js');
        const projects=new ProjectAccessService(prisma,new ProjectScopeService(new AuthorizationService()));
        const { LocalDocumentStorage } = candidate('./dist/documents/local-document-storage.service.js');
        const { DocumentPolicyService } = candidate('./dist/documents/document-policy.service.js');
        const hr=new HrService(prisma,new AuditService(prisma),projects,new HrPrivateCrypto(),
          new LocalDocumentStorage(), new DocumentPolicyService());
        const original={employee:await prisma.employee.findUniqueOrThrow({where:{id:f.employeeId}}),user:await prisma.user.findUniqueOrThrow({where:{id:f.legacyUserId}}),member:await prisma.projectMember.findUniqueOrThrow({where:{id:f.memberId}})};
        assert.equal(digest(original),f.expected.original);
        for(const [name,category,version] of [['identity','identity',1],['bank1','bank',1],['bank2','bank',2]])assert.equal(digest(await hr.privateRead(auth,f.companyId,f.employeeId,category,version)),f.expected[name]);
        assert.equal(digest(await hr.employmentReason(auth,f.companyId,f.employeeId,f.revisionId)),f.expected.reason);
        const valid=process.env.HR_PRIVATE_KEYS;
        const unavailable = error => error?.getResponse?.().code === 'HR_PRIVATE_UNAVAILABLE';
        delete process.env.HR_PRIVATE_KEYS;await assert.rejects(hr.privateRead(auth,f.companyId,f.employeeId,'bank',1),unavailable);
        process.env.HR_PRIVATE_KEYS=JSON.stringify({recover1:randomBytes(32).toString('base64'),recover2:randomBytes(32).toString('base64')});
        await assert.rejects(hr.privateRead(auth,f.companyId,f.employeeId,'bank',1),unavailable);
        process.env.HR_PRIVATE_KEYS=valid;
        assert.equal(digest(await hr.privateRead(auth,f.companyId,f.employeeId,'bank',2)),f.expected.bank2);
        if (attachmentRecovery) {
          assert.ok(f.documentProof && /^[0-9a-f]{64}$/.test(f.documentProof.checksum));
          assert.ok(typeof f.syntheticSessionToken === 'string' && f.syntheticSessionToken.length > 20);
          const { NestFactory } = candidate('@nestjs/core');
          const { AppModule } = candidate('./dist/app.module.js');
          const { securityHeadersMiddleware } = candidate('./dist/common/security-headers.js');
          const { ProblemDetailsFilter } = candidate('./dist/common/problem-details.filter.js');
          const app = await NestFactory.create(AppModule, { logger: false });
          try {
            app.setGlobalPrefix('api/v1');
            app.use(securityHeadersMiddleware(false));
            app.useGlobalFilters(new ProblemDetailsFilter());
            await app.listen(0, '127.0.0.1');
            const url = await app.getUrl() + '/api/v1/hr/companies/' + f.companyId +
              '/employees/' + f.employeeId + '/documents/' + f.documentProof.attachmentId + '/download';
            const call = () => fetch(url, {
              headers: { Cookie: 'erp_session=' + f.syntheticSessionToken },
            });
            const recovered = await call();
            assert.equal(recovered.status, 200, await recovered.clone().text());
            assert.equal(recovered.headers.get('cache-control'), 'private, no-store');
            assert.match(recovered.headers.get('content-disposition') || '', /synthetic-recovery\.txt/);
            const restoredBytes = Buffer.from(await recovered.arrayBuffer());
            assert.equal(createHash('sha256').update(restoredBytes).digest('hex'), f.documentProof.checksum);
            restoredBytes.fill(0);
            const existingKeys = process.env.HR_PRIVATE_KEYS;
            delete process.env.HR_PRIVATE_KEYS;
            try {
              const denied = await call();
              assert.equal(denied.status, 503, 'Missing external keys must deny recovered HTTP download');
            } finally { process.env.HR_PRIVATE_KEYS = existingKeys; }
          } finally { await app.close(); }
          console.log('HR_NONEMPTY_ATTACHMENT_DB_STORE_KEYS_RESTORED_API_DOWNLOAD_PASS');
        }
        console.log('HR_ENCRYPTED_RECORD_RESTORE_AND_EXTERNAL_KEY_CUSTODY_PASS');
      }
    } finally {await prisma.$disconnect();}
  }
} finally {await db.$disconnect();}
