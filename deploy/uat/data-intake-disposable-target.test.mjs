import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {masterTargetFingerprint} from './data-master-reconciliation-pin.mjs';
import {reconcileDisposableTarget,isDataIntakeFixture,readOwnedMasterSnapshot} from './data-intake-disposable-target.mjs';

const {PrismaClient} = createRequire(new URL('../../apps/api/package.json', import.meta.url))('@prisma/client');
const url = process.env.DATA_INTAKE_FIXTURE_DATABASE_URL;
const identity = process.env.DATA_INTAKE_FIXTURE_IDENTITY;
const fixtureCompanyCode = 'SYN_RECONCILIATION';
const foreignCompanyCode = 'SYN_UNRELATED';
const source = (companyCode = fixtureCompanyCode) => {
  const data = {
    company: {companyCode, companyName: 'Fixture company', baseCurrencyCode: 'THB', isActive: true},
    uom: {companyCode, uomCode: 'EA', uomName: 'Each', decimalPlaces: 2, isActive: true},
    supplier: {companyCode, supplierCode: 'SUP', supplierName: 'Fixture supplier', shortName: '', isActive: true},
    employee: {companyCode, employeeCode: '001', employeeName: 'Fixture employee', jobTitle: '', isActive: true},
    material: {companyCode, materialCode: 'MAT', materialName: 'Fixture material', description: '', defaultUomCode: 'EA', materialCategory: '', isActive: true},
    documentType: {companyCode, documentTypeCode: 'PLAN', documentTypeName: 'Drawing', isActive: true},
    customer: {companyCode, customerCode: 'CUS', customerName: 'Fixture customer', isActive: true},
    status: {companyCode, entityType: 'PROJECT', statusCode: 'OPEN', isActive: true},
    project: {companyCode, projectCode: 'P', projectName: 'Fixture Project', customerCode: 'CUS', statusCode: 'OPEN', contractValue: '90071992547409.93',
      contractCurrencyCode: 'THB', plannedStartDate: '2026-01-01', plannedCompletionDate: '2026-12-31', location: '', description: '', isActive: true},
    warehouse: {companyCode, warehouseCode: 'SITE', warehouseName: 'Site', projectCode: 'P', isSiteWarehouse: true, location: '', isActive: true},
    wbs: {companyCode, projectCode: 'P', wbsCode: 'WBS', wbsName: 'Earthworks', parentWbsCode: '', isActive: true},
    costCode: {companyCode, costCode: 'COST', costName: 'Plant', isActive: true},
    boq: {companyCode, projectCode: 'P', boqName: 'Fixture BOQ', currencyCode: 'THB'},
    boqSection: {companyCode, projectCode: 'P', sectionCode: 'SEC', sectionName: 'Section', sortOrder: 0, isActive: true},
    boqItem: {companyCode, projectCode: 'P', sectionCode: 'SEC', itemCode: 'ITEM', description: 'Fixture item',
      quantity: '2.50', uomCode: 'EA', rate: '1.2', wbsCode: 'WBS', costCode: 'COST', sortOrder: 0, isActive: true},
  };
  return Object.fromEntries(Object.entries(data).map(([table, row]) => [
    table, Object.keys(row).join(',') + '\n' + Object.values(row).join(',') + '\n',
  ]));
};

test('fixture identity is enforced before opening a connection', async () => {
  const result = await reconcileDisposableTarget({
    companyCode: fixtureCompanyCode, identity: 'a'.repeat(32),
    url: 'postgresql://fixture:private@127.0.0.1:1/retained', source: source(),
  });
  assert.equal(result.issues[0].code, 'DISPOSABLE_DATABASE_REQUIRED');
  assert.equal(result.writeCount, 0);
});

test('native reconciliation reads one synthetic Company and returns only a sanitized dry-run receipt', {skip: !url}, async t => {
  assert.match(identity, /^[a-f0-9]{32}$/u);
  assert.match(new URL(url).pathname, /^\/data_intake_[a-f0-9]{32}$/u);
  const prisma = new PrismaClient({datasourceUrl: url});
  t.after(() => prisma.$disconnect());
  const [proof] = await prisma.$queryRaw`SELECT current_database() AS db, host(inet_server_addr()) AS address,
    current_setting('data_intake_fixture.identity', true) AS identity`;
  assert.deepEqual(proof, {db: `data_intake_${identity}`, address: process.env.DATA_INTAKE_PODMAN_SERVER_ADDR ?? '127.0.0.1', identity});
  assert.equal(await prisma.company.count(), 0, 'fresh isolated database required');

  const [id, otherId] = await prisma.$transaction(async tx => {
    const {id: companyId} = await tx.company.create({data: {companyCode: fixtureCompanyCode, companyName: 'Fixture company'}});
    const {id: foreignId} = await tx.company.create({data: {companyCode: foreignCompanyCode, companyName: 'Foreign company'}});
    const {id: uomId} = await tx.unitOfMeasure.create({data: {companyId, uomCode: 'EA', uomName: 'Each', decimalPlaces: 2}});
    await tx.employee.createMany({data: [
      {companyId, employeeCode: '001', employeeName: 'Fixture employee', email: 'private-fixture@example.invalid'},
      {companyId: foreignId, employeeCode: '001', employeeName: 'Foreign employee'},
    ]});
    await tx.supplier.create({data: {companyId: foreignId, supplierCode: 'SUP', supplierName: 'Foreign supplier'}});
    await tx.material.create({data: {companyId, materialCode: 'MAT', materialName: 'Fixture material', defaultUomId: uomId}});
    await tx.documentType.createMany({data: [
      {companyId, documentTypeCode: 'PLAN', documentTypeName: 'Drawing'},
      {companyId, documentTypeCode: 'ARCHIVE', documentTypeName: 'Archive', isActive: false},
    ]});
    const {id: customerId} = await tx.customer.create({data: {companyId, customerCode: 'CUS', customerName: 'Fixture customer'}});
    const {id: statusDefinitionId} = await tx.statusDefinition.create({data: {
      companyId, entityType: 'PROJECT', statusCode: 'OPEN', statusLabel: 'Open',
    }});
    const {id: projectId} = await tx.project.create({data: {
      companyId, customerId, statusDefinitionId, projectCode: 'P', projectName: 'Fixture Project',
      contractValue: '90071992547409.93', contractCurrencyCode: 'THB',
      plannedStartDate: new Date('2026-01-01Z'), plannedCompletionDate: new Date('2026-12-31Z'),
    }});
    await tx.warehouse.create({data: {companyId, warehouseCode: 'SITE', warehouseName: 'Site', projectId, isSiteWarehouse: true}});
    const {id: wbsId} = await tx.wbsElement.create({data: {projectId, wbsCode: 'WBS', wbsName: 'Earthworks'}});
    const {id: costCodeId} = await tx.costCode.create({data: {companyId, costCode: 'COST', costName: 'Plant'}});
    const {id: boqId} = await tx.boq.create({data: {companyId, projectId, boqName: 'Fixture BOQ', currencyCode: 'THB'}});
    const {id: sectionId} = await tx.boqSection.create({data: {boqId, sectionCode: 'SEC', sectionName: 'Section'}});
    await tx.boqItem.create({data: {
      boqId, sectionId, itemCode: 'ITEM', description: 'Fixture item', quantity: '2.5000',
      uomId, rate: '1.2000', amount: '3.0000', wbsId, costCodeId,
    }});
    return [companyId, foreignId];
  });

  const reconcile = rows => reconcileDisposableTarget({url, identity, companyCode: fixtureCompanyCode, source: rows});
  await t.test('CLI reads migrated tables, retains exact decimals and does not expose raw values', async () => {
    const cli = fileURLToPath(new URL('./data-intake-disposable-target.mjs', import.meta.url));
    const run = spawnSync(process.execPath, [cli, fixtureCompanyCode], {input: JSON.stringify(source()), encoding: 'utf8', timeout: 20_000});
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.doesNotMatch(run.stdout + run.stderr, /private-fixture|Foreign|Fixture Project|90071992547409/u);
    const receipt = JSON.parse(run.stdout);
    assert.equal(receipt.status, 'SYNTHETIC_INSERT_PLAN_ONLY');
    assert.equal(Object.keys(receipt.counts).length, 15);
    assert.deepEqual(receipt.counts.supplier, {source: 1, target: 0, new: 1, unchanged: 0, conflict: 0, targetOnly: 0});
    assert.equal(receipt.counts.documentType.targetOnly, 1);
    assert.equal(receipt.counts.project.unchanged, 1);
    assert.equal(receipt.counts.boqItem.unchanged, 1);
    assert.equal(receipt.writeCount, 0);
    assert.equal(await prisma.supplier.count({where: {companyId: id}}), 0);
    assert.equal(await prisma.supplier.count({where: {companyId: otherId}}), 1);
  });
  await t.test('retained source and mapped target pins detect same-count drift', async () => {
    const args = {url,identity,companyCode:fixtureCompanyCode,source:source()};
    const created = await reconcileDisposableTarget({...args,pinMode:'fingerprint'});
    assert.equal(created.pinStatus,'CREATED');
    const pinned = {...args,pinMode:'compare',expectedSourceFingerprint:created.sourceFingerprint,expectedTargetFingerprint:created.targetFingerprint};
    assert.equal((await reconcileDisposableTarget(pinned)).pinStatus,'MATCHED');
    const owned=await prisma.$transaction(async tx=>{await tx.$executeRaw`SET TRANSACTION READ ONLY`;return readOwnedMasterSnapshot(tx,identity,fixtureCompanyCode,id);},{isolationLevel:'RepeatableRead'});
    assert.equal(owned.companyId,id);
    assert.equal(created.targetFingerprint,masterTargetFingerprint(fixtureCompanyCode,owned.target,{identity,companyId:id}));
    for(const targetIdentity of [undefined,{identity:'0'.repeat(32),companyId:id},{identity,companyId:otherId}]){
      const stale=masterTargetFingerprint(fixtureCompanyCode,owned.target,targetIdentity);
      assert.equal((await reconcileDisposableTarget({...pinned,expectedTargetFingerprint:stale})).issues[0].code,'MASTER_TARGET_PIN_MISMATCH');
    }
    const changed = source();
    changed.supplier = changed.supplier.replace('Fixture supplier','Modified supplier');
    assert.equal((await reconcileDisposableTarget({...pinned,source:changed})).issues[0].code,'MASTER_SOURCE_PIN_MISMATCH');
    // Mutate only a target-only synthetic record: row counts remain unchanged.
    await prisma.documentType.updateMany({where:{companyId:id,documentTypeCode:'ARCHIVE'},data:{documentTypeName:'Changed archive'}});
    try {
      assert.equal((await reconcileDisposableTarget(pinned)).issues[0].code,'MASTER_TARGET_PIN_MISMATCH');
    } finally {
      await prisma.documentType.updateMany({where:{companyId:id,documentTypeCode:'ARCHIVE'},data:{documentTypeName:'Archive'}});
    }
    assert.equal((await reconcileDisposableTarget(pinned)).pinStatus,'MATCHED');
  });
  await t.test('foreign reverse material link invalidates otherwise identical scoped readback and pins', async () => {
    const args = {url,identity,companyCode:fixtureCompanyCode,source:source()};
    const created=await reconcileDisposableTarget({...args,pinMode:'fingerprint'});
    assert.equal(created.pinStatus,'CREATED');
    const compare={...args,pinMode:'compare',expectedSourceFingerprint:created.sourceFingerprint,expectedTargetFingerprint:created.targetFingerprint};
    const ownUom=await prisma.unitOfMeasure.findFirstOrThrow({where:{companyId:id,uomCode:'EA'}});
    // Synthetic fixture corruption, never a permitted API/master import write.
    const foreign=await prisma.material.create({data:{companyId:otherId,materialCode:'REVERSE_LINK',materialName:'Foreign incident',defaultUomId:ownUom.id}});
    try{
      for(const input of [args,compare]){
        const held=await reconcileDisposableTarget(input);
        assert.equal(held.status,'HOLD');assert.equal(held.issues[0].code,'TARGET_INCIDENT_SCOPE_MISMATCH');
        assert.equal(held.targetFingerprint,undefined);assert.equal(held.writeCount,0);
      }
    }finally{await prisma.material.delete({where:{id:foreign.id}});}
    assert.equal((await reconcileDisposableTarget(compare)).pinStatus,'MATCHED');
  });
  await t.test('foreign source is rejected and a one-satang change holds', async () => {
    const foreign = await reconcile(source(foreignCompanyCode));
    assert.equal(foreign.issues[0].code, 'SOURCE_COMPANY_MISMATCH');
    assert.deepEqual(foreign.counts, {});
    const changed = source();
    changed.project = changed.project.replace('90071992547409.93', '90071992547409.94');
    const receipt = await reconcile(changed);
    assert.equal(receipt.status, 'HOLD');
    assert.equal(receipt.counts.project.conflict, 1);
    assert.equal(receipt.issues[0].code, 'EXISTING_RECORD_DIFFERS');
  });
  await t.test('a matching loopback database name is insufficient without the fixture marker', async () => {
    const unmarkedIdentity = '0'.repeat(32);
    const unmarked = new URL(url);
    unmarked.pathname = '/data_intake_' + unmarkedIdentity;
    await prisma.$executeRawUnsafe('CREATE DATABASE data_intake_' + unmarkedIdentity);
    try {
      const receipt = await reconcileDisposableTarget({
        url: unmarked.href, identity: unmarkedIdentity, companyCode: fixtureCompanyCode, source: source(),
      });
      assert.equal(receipt.issues[0].code, 'DISPOSABLE_DATABASE_REQUIRED');
    } finally {
      await prisma.$executeRawUnsafe('DROP DATABASE data_intake_' + unmarkedIdentity);
    }
  });
});

test('Podman fixture requires exact private address, identity and separate address marker', async () => {
  const previous = process.env.DATA_INTAKE_PODMAN_SERVER_ADDR;
  const id = 'a'.repeat(32);
  const proof = {db: 'data_intake_' + id, address: '10.89.0.2', identity: id, podman_address: '10.89.0.2'};
  const check = p => isDataIntakeFixture({$queryRaw: async () => [p]}, id);
  try {
    process.env.DATA_INTAKE_PODMAN_SERVER_ADDR = '10.89.0.2';
    assert.equal(await check(proof), true);
    for (const drift of [{address:'10.89.0.3'},{podman_address:null},{identity:'wrong'},{db:'retained'}]) assert.equal(await check({...proof,...drift}), false);
    process.env.DATA_INTAKE_PODMAN_SERVER_ADDR = '8.8.8.8';
    assert.equal(await check({...proof,address:'8.8.8.8',podman_address:'8.8.8.8'}), false);
    delete process.env.DATA_INTAKE_PODMAN_SERVER_ADDR;
    assert.equal(await check({...proof,address:'127.0.0.1'}), true);
    assert.equal(await check(proof), false);
  } finally {
    if (previous === undefined) delete process.env.DATA_INTAKE_PODMAN_SERVER_ADDR;
    else process.env.DATA_INTAKE_PODMAN_SERVER_ADDR = previous;
  }
});
