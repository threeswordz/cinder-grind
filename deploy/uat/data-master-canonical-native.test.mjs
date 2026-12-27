// Requires a fresh, owned, migrated PostgreSQL 17.11 database. No skip path.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {requireFixtureUrl,isDataIntakeFixture,readOwnedMasterSnapshot} from './data-intake-disposable-target.mjs';
import {prepareSyntheticMasterTransaction} from './data-master-transaction.mjs';
import {executeOwnedCanonicalMasterServiceTransaction as execute} from './data-master-pg-transaction.mjs';
import {ownedCanonicalPlanFingerprint} from './data-owned-canonical-pin.mjs';
const require=createRequire(new URL('../../apps/api/package.json',import.meta.url));
const headers={company:'companyCode,companyName,baseCurrencyCode,isActive',uom:'companyCode,uomCode,uomName,decimalPlaces,isActive',supplier:'companyCode,supplierCode,supplierName,shortName,isActive',employee:'companyCode,employeeCode,employeeName,jobTitle,isActive',material:'companyCode,materialCode,materialName,description,defaultUomCode,materialCategory,isActive',documentType:'companyCode,documentTypeCode,documentTypeName,isActive',customer:'companyCode,customerCode,customerName,isActive',status:'companyCode,entityType,statusCode,isActive',project:'companyCode,projectCode,projectName,customerCode,statusCode,contractValue,contractCurrencyCode,plannedStartDate,plannedCompletionDate,location,description,isActive',warehouse:'companyCode,warehouseCode,warehouseName,projectCode,isSiteWarehouse,location,isActive',wbs:'companyCode,projectCode,wbsCode,wbsName,parentWbsCode,isActive',costCode:'companyCode,costCode,costName,isActive',boq:'companyCode,projectCode,boqName,currencyCode',boqSection:'companyCode,projectCode,sectionCode,sectionName,sortOrder,isActive',boqItem:'companyCode,projectCode,sectionCode,itemCode,description,quantity,uomCode,rate,wbsCode,costCode,sortOrder,isActive'};
const permissions=['master.customer.manage','master.supplier.manage','master.uom.manage','master.material.manage'];
const companyCode='SYN_CANONICAL_NATIVE',foreignCode='SYN_CANONICAL_FOREIGN';
function source(suffix,decimalPlaces=2){const s=Object.fromEntries(Object.entries(headers).map(([k,h])=>[k,h+'\n']));s.uom+=`${companyCode},EA${suffix},Each,${decimalPlaces},true\n`;s.customer+=`${companyCode},C${suffix},Customer,true\n`;s.supplier+=`${companyCode},S${suffix},Supplier,,true\n`;s.material+=`${companyCode},M${suffix},Material,,EA${suffix},,true\n`;return s;}
function sorted(rows){return rows.sort((a,b)=>a.id.localeCompare(b.id));}
test('actual PostgreSQL canonical import: audit, exact scope, rollback and replay',async t=>{
 const url=process.env.DATA_INTAKE_FIXTURE_DATABASE_URL,identity=process.env.DATA_INTAKE_FIXTURE_IDENTITY;
 assert.equal(process.env.NODE_ENV,'test');assert.equal(process.env.DATA_INTAKE_CANONICAL_IMPORT_TEST,'YES');assert.equal(process.env.DATABASE_URL,url);assert.equal(process.env.XP_MIGRATION_DATABASE_URL,undefined);assert.equal(process.env.DIRECT_URL,undefined);requireFixtureUrl(url,identity);
 const {PrismaService}=require('../../apps/api/dist/prisma/prisma.service.js');
 const {MasterDataService}=require('../../apps/api/dist/master-data/master-data.service.js');
 const {AuditService,sanitizeAuditValue}=require('../../apps/api/dist/audit/audit.service.js');
 const {persistXpTestSession}=require('../../apps/api/dist/authorization/xp-test-session.fixture.js');
 const db=new PrismaService({datasourceUrl:url});t.after(()=>db.$disconnect());
 assert.equal(await isDataIntakeFixture(db,identity),true);const [version]=await db.$queryRaw`SELECT current_setting('server_version_num') AS version`;assert.equal(version.version,'170011');assert.equal(await db.company.count(),0,'fresh owned database required');
 const company=await db.company.create({data:{companyCode,companyName:'Synthetic canonical fixture'}}),foreign=await db.company.create({data:{companyCode:foreignCode,companyName:'Synthetic unrelated fixture'}});
 const companyId=company.id,foreignId=foreign.id;
 // Only fixture setup writes directly; imported rows use the real service.
 await db.supplier.create({data:{companyId,supplierCode:'KEEP',supplierName:'Target only'}});
 const otherUom=await db.unitOfMeasure.create({data:{companyId:foreignId,uomCode:'EA1',uomName:'Foreign UOM',decimalPlaces:0}});
 await db.supplier.create({data:{companyId:foreignId,supplierCode:'S1',supplierName:'Foreign supplier'}});
 await db.material.create({data:{companyId:foreignId,materialCode:'M1',materialName:'Foreign material',defaultUomId:otherUom.id}});
 async function actor(grants){const u=await db.user.create({data:{companyId,email:randomUUID()+'@example.invalid',displayName:'Synthetic actor',passwordHash:'fixture-only'}});return persistXpTestSession(db,{sessionId:randomUUID(),userId:u.id,companyId,email:u.email,displayName:u.displayName,roleCodes:[],permissions:grants,csrfTokenHash:'0'.repeat(64)});}
 const full=await actor(permissions),limited=await actor(permissions.filter(p=>p!=='master.material.manage'));
 const service=new MasterDataService(db,new AuditService(db));
 const target={identity,companyCode,companyId};
 const snapshot=async(code=companyCode,id=companyId)=>{const r=await db.$transaction(tx=>readOwnedMasterSnapshot(tx,identity,code,id),{isolationLevel:'RepeatableRead'});assert.ok(r.target);return r.target;};
 const audit=async()=>sorted(await db.auditLog.findMany({where:{companyId:{in:[companyId,foreignId]}}}));
 const epochs=async()=>[await db.xpCompanyAuthorityEpoch.findUniqueOrThrow({where:{companyId}}),await db.xpCompanyAuthorityEpoch.findUniqueOrThrow({where:{companyId:foreignId}})];
 const initial=await snapshot(),other=await snapshot(foreignCode,foreignId),initialAudit=await audit(),initialEpochs=await epochs();
 async function plan(s){const receipt=prepareSyntheticMasterTransaction({companyCode,source:s,target:await snapshot()});assert.equal(receipt.status,'SYNTHETIC_BATCH_PREPARED');const input={url,identity,companyCode,expectedCompanyId:companyId,source:s,receipt,expectedPlanFingerprint:receipt.planFingerprint};return {...input,expectedOwnedPlanFingerprint:ownedCanonicalPlanFingerprint(input)};}
 const ctx={auth:full,correlationId:randomUUID()},input=await plan(source('1',6));
 await t.test('four canonical inserts and exact persisted audit entity/actor/Company/receipt',async()=>{
  const result=await execute(input,{master:service,context:ctx});assert.equal(result.status,'SYNTHETIC_TRANSACTION_RECONCILED');assert.equal(result.simulatedInsertCount,4);assert.equal(result.afterFingerprint,input.receipt.afterFingerprint);
  const after=await snapshot();assert.equal(after.supplier.length,2);assert.deepEqual(after.supplier.find(r=>r.supplierCode==='KEEP'),initial.supplier[0]);assert.deepEqual(await snapshot(foreignCode,foreignId),other);
  const material=await db.material.findFirstOrThrow({where:{companyId,materialCode:'M1'},include:{defaultUom:true}});assert.equal(material.defaultUom.companyId,companyId);assert.equal(material.defaultUom.uomCode,'EA1');assert.equal(material.defaultUom.decimalPlaces,6);assert.notEqual(material.defaultUomId,otherUom.id);
  const rows=await db.auditLog.findMany({where:{correlationId:ctx.correlationId}});assert.equal(rows.length,4);assert.deepEqual(rows.map(r=>r.entityType).sort(),['CUSTOMER','MATERIAL','SUPPLIER','UNIT_OF_MEASURE']);
  const persisted={CUSTOMER:await db.customer.findFirstOrThrow({where:{companyId,customerCode:'C1'}}),SUPPLIER:await db.supplier.findFirstOrThrow({where:{companyId,supplierCode:'S1'}}),UNIT_OF_MEASURE:await db.unitOfMeasure.findFirstOrThrow({where:{companyId,uomCode:'EA1'}}),MATERIAL:material};
  for(const r of rows){assert.equal(r.companyId,companyId);assert.equal(r.actorUserId,full.userId);assert.equal(r.action,'CREATE');assert.equal(r.entityId,persisted[r.entityType].id);assert.deepEqual(r.newValues,sanitizeAuditValue(persisted[r.entityType]));}
  assert.equal((await audit()).length,initialAudit.length+4);assert.deepEqual(await epochs(),initialEpochs);
 });
 const fullRows=async()=>Promise.all(['customer','supplier','unitOfMeasure','material'].map(async kind=>sorted(await db[kind].findMany({where:{companyId:{in:[companyId,foreignId]}}}))));
 const committed=await snapshot(),committedAudit=await audit(),committedRows=await fullRows();
 await t.test('exact replay writes no rows or audit and changed source/physical target hold',async()=>{
  const replay=await execute(input,{master:service,context:ctx});assert.equal(replay.status,'SYNTHETIC_TRANSACTION_REPLAY_NOOP');assert.equal(replay.simulatedInsertCount,0);
  const reformatted=structuredClone(input);reformatted.source.supplier=reformatted.source.supplier.replaceAll('\n','\r\n');assert.equal((await execute(reformatted,{master:service,context:ctx})).status,'HOLD');
  assert.equal((await execute({...input,expectedCompanyId:foreignId},{master:service,context:ctx})).status,'HOLD');assert.deepEqual(await snapshot(),committed);assert.deepEqual(await audit(),committedAudit);assert.deepEqual(await fullRows(),committedRows);
 });
 await t.test('stale effective permissions and direct callback failure roll back rows AND audit',async()=>{
  const second=await plan(source('2'));assert.ok(second.expectedOwnedPlanFingerprint);
  assert.equal((await execute(second,{master:service,context:{auth:{...limited,permissions},correlationId:randomUUID()}})).status,'HOLD');
  assert.deepEqual(await snapshot(),committed);assert.deepEqual(await audit(),committedAudit);assert.deepEqual(await fullRows(),committedRows);
  await assert.rejects(service.withOwnedCanonicalMasterCreateTransaction(ctx,target,async({tx,canonicalCreate})=>{await canonicalCreate('supplier',{companyCode,isActive:true,supplierCode:'ROLLBACK',supplierName:'Rollback',shortName:null});assert.equal(await tx.supplier.count({where:{companyId,supplierCode:'ROLLBACK'}}),1);assert.equal(await tx.auditLog.count({where:{companyId,correlationId:ctx.correlationId}}),5);throw Error('intentional fixture rollback');}),/intentional fixture rollback/);
  assert.deepEqual(await snapshot(),committed);assert.deepEqual(await audit(),committedAudit);assert.deepEqual(await fullRows(),committedRows);
 });
 await t.test('unsupported new category, target drift and revoked session cannot write',async()=>{
  const unsupported=source('3');unsupported.employee+=`${companyCode},E3,Employee,,true\n`;const bad=await plan(unsupported);assert.equal(bad.expectedOwnedPlanFingerprint,null);assert.equal((await execute(bad,{master:service,context:ctx})).status,'HOLD');
  const second=await plan(source('2'));await db.supplier.updateMany({where:{companyId,supplierCode:'KEEP'},data:{supplierName:'Drift'}});const drift=await snapshot();assert.equal((await execute(second,{master:service,context:ctx})).status,'HOLD');assert.deepEqual(await snapshot(),drift);await db.supplier.updateMany({where:{companyId,supplierCode:'KEEP'},data:{supplierName:'Target only'}});
  const restoredRows=await fullRows();await db.userSession.update({where:{id:full.sessionId},data:{revokedAt:new Date()}});assert.equal((await execute(second,{master:service,context:ctx})).status,'HOLD');assert.deepEqual(await snapshot(),committed);assert.deepEqual(await audit(),committedAudit);assert.deepEqual(await fullRows(),restoredRows);assert.deepEqual(await snapshot(foreignCode,foreignId),other);assert.deepEqual(await epochs(),initialEpochs);
 });
});
