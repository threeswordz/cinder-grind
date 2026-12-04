import {stripExactSuccessorSchema,stripHistoricalSuccessorSchema,verifySuccessorHistoricalIncrement} from './successor-release-preflight.mjs';
import {stripSs16ReleaseSchema,assertSs16SourceTree,assertSs16AppliedHistory} from './ss16-release-contract.mjs';
import {stripSuccessorSchema,successorFlags,pur12Columns} from './purchasing-successor-schema-preparation.mjs';
import {verifiedPur12HistoricalColumns,verifiedPur07HistoricalTables} from './purchasing-successor-historical.mjs';
import {stripPurchasingSchema,verifiedPurchasingHistoricalColumns} from './purchasing-historical-columns.mjs';
import {stripPm02Schema} from './pm02-schema-preparation.mjs';
import {verifiedPm02HistoricalColumns} from './pm02-historical-columns.mjs';
import {verifyEquipmentHistoricalIncrement,verifyEquipmentTriggerBindings} from './equipment-successor-historical.mjs';
import {stripFm02Schema} from './fm02-schema-contract.mjs';
import {stripMaterialUomStageCSchema} from './material-uom-stage-c-schema-contract.mjs';
import {stripMaterialUomEffectSchema} from './material-uom-effect-schema-contract.mjs';
import {stripMaterialUomSchema} from './material-uom-schema-contract.mjs';
import {materialUomCatalog,verifyMaterialUomCatalog} from './material-uom-catalog-contract.mjs';
import {stripPhysicalSchema} from './subcontract-physical-schema-contract.mjs';
import {physicalCatalog,verifyPhysicalCatalog} from './subcontract-physical-catalog-contract.mjs';
import {stripTransferSchema as transferBase} from './transfer-schema-contract.mjs';
const stripTransferSchema=schema=>transferBase(stripPhysicalSchema(stripMaterialUomSchema(stripMaterialUomEffectSchema(stripMaterialUomStageCSchema(stripFm02Schema(schema).text).text).text).text).text);
import {transferCatalog,verifyTransferCatalog} from './transfer-catalog-contract.mjs';
import {dec054Catalog,verifyDec054Catalog} from './dec054-permission-catalog.mjs';
import {fm02Catalog,verifyFm02Catalog} from './fm02-permission-catalog.mjs';
// Exact post-FM03 populated d2b79080 predecessor → receiving. No historical acceptance/backfill.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {safeEnvironment} from '../uat/prototype-actors.mjs';
import {stripReceivingSchema} from './receiving-schema-contract.mjs';
import {receivingCatalog,verifyReceivingCatalog} from './receiving-catalog-contract.mjs';
import {assertHistoricalTables} from './historical-snapshot.mjs';
const execute=promisify(execFile),previous='d2b790801119fb1b5b4176ad416086ee7363d091';
const require=createRequire(resolve('apps/api/package.json'));
export async function prepareReceivingUpgrade(databaseUrl){
 const u=new URL(databaseUrl);assert.equal(process.platform,'linux');assert.equal(process.versions.node,'24.21.0');
 assert.ok(['127.0.0.1','localhost'].includes(u.hostname)&&Number(u.port)>0);assert.match(u.pathname,/^\/receiving_[a-f0-9]{32}$/);
 const temp=await mkdtemp(join(tmpdir(),'erp-receiving-predecessor-'));
 const {PrismaClient}=require('@prisma/client'),db=new PrismaClient({datasources:{db:{url:u.href}},log:[]});
 try{
  const git=async args=>(await execute('git',args,{maxBuffer:16777216})).stdout;
  const schema=await git(['show',previous+':apps/api/prisma/schema.prisma']);
  const {readFile}=await import('node:fs/promises');
  const hrAccounting=stripHistoricalSuccessorSchema(await readFile('apps/api/prisma/schema.prisma','utf8'));
  assert.equal(stripExactSuccessorSchema(schema).present,false,'Pinned predecessor unexpectedly contains HR/accounting successor');
  const ss16=stripSs16ReleaseSchema(hrAccounting.text);
  assert.equal(stripSs16ReleaseSchema(schema).present,false,'Pinned predecessor unexpectedly contains SS16');
  if(ss16.present)assertSs16SourceTree((await git(['rev-parse','HEAD'])).trim(),previous);
  const successor=stripSuccessorSchema(ss16.text);
  const priorSuccessor=stripSuccessorSchema(schema);
  assert.equal(priorSuccessor.pur12||priorSuccessor.pur07,false,'Pinned predecessor unexpectedly contains successor layers');
  const purchasing=stripPurchasingSchema(successor.text);
  const priorPurchasing=stripPurchasingSchema(priorSuccessor.text);
  assert.equal(priorPurchasing.pur04||priorPurchasing.pur01,false,'Pinned predecessor unexpectedly contains purchasing layers');
  const current=stripPm02Schema(purchasing.text);
  assert.equal(stripPm02Schema(schema).present,false,'Pinned predecessor unexpectedly contains PM02');
  assert.equal(stripReceivingSchema(stripTransferSchema(current.text).text).text.replace(/\s+/g,' ').trim(),schema.replace(/\s+/g,' ').trim());
  console.log('RECEIVING_PREDECESSOR_SCHEMA_EXACT_MATCH_PASS');
  await writeFile(join(temp,'schema.prisma'),schema,{mode:0o600});
  const names=(await git(['ls-tree','-r','--name-only',previous,'apps/api/prisma/migrations'])).trim().split('\n');
  for(const name of names){const rel=name.slice('apps/api/prisma/'.length),path=join(temp,rel);await mkdir(resolve(path,'..'),{recursive:true});await writeFile(path,await git(['show',previous+':'+name]),{mode:0o600});}
  await execute('pnpm',['--filter','@construction-erp/api','exec','prisma','migrate','deploy','--schema',join(temp,'schema.prisma')],{env:{...safeEnvironment(),DATABASE_URL:u.href},timeout:120000,maxBuffer:2097152});
  const tag=randomUUID(),company=await db.company.create({data:{companyCode:'RC-PRE-'+tag,companyName:'Synthetic populated receiving predecessor'}});
  const customer=await db.customer.create({data:{companyId:company.id,customerCode:'PRE',customerName:'Synthetic predecessor customer'},select:{id:true}});
  const supplier=await db.supplier.create({data:{companyId:company.id,supplierCode:'PRE',supplierName:'Synthetic predecessor supplier'},select:{id:true}});
  const user=await db.user.create({data:{companyId:company.id,email:tag+'@example.invalid',displayName:'Synthetic predecessor',passwordHash:'unusable-synthetic-fixture'}});
  const project=await db.project.create({data:{companyId:company.id,customerId:customer.id,projectCode:'PRE',projectName:'Preserved predecessor',contractValue:'0',plannedStartDate:new Date('2026-01-01'),plannedCompletionDate:new Date('2026-12-31')}});
  const warehouse=await db.warehouse.create({data:{companyId:company.id,projectId:project.id,warehouseCode:'PRE',warehouseName:'Predecessor store',isSiteWarehouse:true}});
  const po=await db.purchaseOrder.create({data:{companyId:company.id,projectId:project.id,supplierId:supplier.id,poNumber:'PRE-PO',createdByUserId:user.id},select:{id:true}});
  // Genuine pre-existing unposted GR stays unbound. Its Project is never enabled by migration.
  await db.goodsReceipt.create({data:{companyId:company.id,projectId:project.id,supplierId:supplier.id,purchaseOrderId:po.id,warehouseId:warehouse.id,receiptNumber:'PRE-GR',createdByUserId:user.id},select:{id:true}});
  await db.dailySiteReport.create({data:{companyId:company.id,projectId:project.id,createdByUserId:user.id,reportDate:new Date('2026-11-14'),issues:{create:{issueText:'Retained issue observation before receiving'}}}});
  async function snapshot(candidate,equipmentIds=[],hrAccountingIds=[]){
   const result={},tables=await db.$queryRawUnsafe("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> '_prisma_migrations' ORDER BY tablename");
   const identities=candidate&&successor.pur12?await verifiedPur12HistoricalColumns(db):{};
   if(candidate&&successor.pur07)await verifiedPur07HistoricalTables(db);
   const addedCatalogIds=[...receivingCatalog,...transferCatalog,...physicalCatalog,...materialUomCatalog,...dec054Catalog,...fm02Catalog].map(p=>p.id).concat(equipmentIds,hrAccountingIds);
   for(const {tablename}of tables){
    assert.match(tablename,/^[a-z_]+$/);
    if(candidate&&tablename==='permissions')verifyMaterialUomCatalog(await db.$queryRawUnsafe('SELECT * FROM permissions WHERE id=ANY($1::uuid[])',materialUomCatalog.map(p=>p.id)),true);
    if(candidate&&tablename==='permissions')verifyReceivingCatalog(await db.$queryRawUnsafe('SELECT * FROM permissions WHERE id=ANY($1::uuid[])',receivingCatalog.map(p=>p.id)),true);
    if(candidate&&tablename==='permissions')verifyPhysicalCatalog(await db.$queryRawUnsafe('SELECT * FROM permissions WHERE id=ANY($1::uuid[])',physicalCatalog.map(p=>p.id)),true);
    if(candidate&&tablename==='permissions')verifyTransferCatalog(await db.$queryRawUnsafe('SELECT * FROM permissions WHERE id=ANY($1::uuid[])',transferCatalog.map(p=>p.id)),true);
    // Verify the two exact additive DEC-054 rows before excluding their IDs
    // from the historical permission digest; no user/role grants are ignored.
    if(candidate&&tablename==='permissions')verifyDec054Catalog(await db.$queryRawUnsafe('SELECT id::text AS id,permission_code,module_code FROM permissions WHERE id=ANY($1::uuid[])',dec054Catalog.map(p=>p.id)));
    // FM02 adds exactly two permission definitions, never historical user/role grants.
    // Verify both full definitions before excluding only their IDs from the old-row hash.
    if(candidate&&tablename==='permissions')verifyFm02Catalog(await db.$queryRawUnsafe('SELECT id::text AS id,permission_code,module_code,description FROM permissions WHERE id=ANY($1::uuid[])',fm02Catalog.map(p=>p.id)));
    const filter=candidate&&tablename==='permissions',columns=candidate&&tablename==='goods_receipts'?['delivery_id']:candidate&&tablename==='stock_transactions'?['transfer_receipt_line_id']:candidate&&tablename==='activity_progress'?['completed_quantity','source_budget_revision_line_id','source_uom_id']:[];
    if(columns.includes('delivery_id'))assert.equal((await db.$queryRawUnsafe('SELECT count(*)::text AS n FROM goods_receipts WHERE delivery_id IS NOT NULL'))[0].n,'0','Historical GR receiving provenance must stay null');
    if(candidate&&current.present&&tablename==='purchase_request_lines')columns.push(...await verifiedPm02HistoricalColumns(db));
    if(candidate&&tablename==='purchase_orders')columns.push(...await verifiedPurchasingHistoricalColumns(db,purchasing));
    if(candidate)columns.push(...(identities[tablename]??[]));
    const [row]=await db.$queryRawUnsafe(`SELECT count(*)::text AS count,encode(sha256(convert_to(coalesce(string_agg((to_jsonb(t)-$1::text[])::text,E'\\n' ORDER BY (to_jsonb(t)-$1::text[])::text),''),'UTF8')),'hex') AS digest FROM "${tablename}" t ${filter?'WHERE id <> ALL($2::uuid[])':''}`,columns,...(filter?[addedCatalogIds]:[]));result[tablename]=row;
   }return result;
  }
  console.log('RECEIVING_PREDECESSOR_POPULATED_PASS');
  const before=await snapshot(false);
  const beforeMigrations=await db.$queryRaw`SELECT migration_name,checksum FROM _prisma_migrations
    WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`;
  await execute('pnpm',['prisma:migrate:deploy'],{env:{...safeEnvironment(),DATABASE_URL:u.href},timeout:120000,maxBuffer:2097152});
  console.log('RECEIVING_PREDECESSOR_FORWARD_MIGRATIONS_PASS');
  const afterMigrations=await db.$queryRaw`SELECT migration_name,checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`;
  const hrAccountingProof=await verifySuccessorHistoricalIncrement(db,beforeMigrations,hrAccounting.present);
  assert.equal(hrAccountingProof.present,hrAccounting.present,'Exact HR/accounting historical increment must match schema');
  if(ss16.present)assertSs16AppliedHistory(beforeMigrations,afterMigrations);
  else assert.ok(afterMigrations.every(row=>!row.migration_name.includes('_ss16_')),'SS16 history without exact schema contract');
  let after;
  let equipment;
  try {
    equipment=await verifyEquipmentHistoricalIncrement(db,beforeMigrations);
    await verifyEquipmentTriggerBindings(db,equipment.present);
    after=await snapshot(true,equipment.ids,hrAccountingProof.ids);
  }
  catch { console.log('RECEIVING_PREDECESSOR_CANDIDATE_SNAPSHOT_FAILED'); throw new Error('RECEIVING_PREDECESSOR_CANDIDATE_SNAPSHOT_FAILED'); }
  const extra=Object.keys(after).filter(name=>!Object.hasOwn(before,name));
  console.log('RECEIVING_PREDECESSOR_ADDED_TABLES_'+extra.sort().join(','));
  const changed=Object.keys(before).filter(name=>JSON.stringify(before[name])!==JSON.stringify(after[name]));
  if(changed.length)console.log('RECEIVING_PREDECESSOR_CHANGED_TABLES_'+changed.sort().join(','));
  try {
    assertHistoricalTables(before,after,false,false,false,false,false,false,false,true,true,true,true,true,true,true,successor.pur07,equipment.present,ss16.present,hrAccountingProof.present);
  } catch(e) {
    const reason=String(e?.message??'');
    const code=reason.includes('Unexpected/partial schema addition')?'TABLE_ALLOWLIST'
      :reason.includes('Complete exact')?'MISSING_REQUIRED_TABLES'
      :reason.includes('New table must be empty')?'NONEMPTY_NEW_TABLE'
      :reason.includes('Historical business/approval/stock/Finance/audit rows changed')?'HISTORICAL_ROW_MISMATCH'
      :'UNKNOWN';
    console.log('RECEIVING_PREDECESSOR_HISTORY_'+code+'_FAILED');
    throw e;
  }
  console.log('RECEIVING_EXACT_FM03_PREDECESSOR_ALL_HISTORICAL_TABLES_GRANTS_AND_NULL_GR_LINK_PASS');
 }finally{await db.$disconnect();await rm(temp,{recursive:true,force:true});}
}
