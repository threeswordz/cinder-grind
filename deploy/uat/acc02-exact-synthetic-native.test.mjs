import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));

test('ACC02 matches independent supplier facts against canonical PostgreSQL sources', async () => {
  const identity = process.env.ERP_ACC02_TEST_ID;
  assert.ok(process.env.NODE_ENV === 'test' && /^[a-f0-9]{32}$/.test(identity ?? ''));
  assert.ok(!process.env.DIRECT_URL && !process.env.XP_MIGRATION_DATABASE_URL);
  const name = 'erp_acc02_' + identity;
  const url = new URL(process.env.DATABASE_URL ?? '');
  assert.equal(url.protocol, 'postgresql:');
  assert.equal(url.host, '127.0.0.1:55432');
  assert.equal(url.username, 'erp_ci');
  assert.match(url.password, /^[a-f0-9]{48}$/);
  assert.equal(url.pathname, '/' + name);
  assert.equal(url.search, '?schema=public');
  assert.equal(url.hash, '');

  require('reflect-metadata');
  const { NestFactory } = require('@nestjs/core');
  const { Prisma } = require('@prisma/client');
  const { AppModule } = require('./dist/app.module.js');
  const { PrismaService } = require('./dist/prisma/prisma.service.js');
  const { GoodsReceiptService } = require('./dist/inventory/goods-receipt.service.js');
  const { FinanceService } = require('./dist/finance/finance.service.js');
  const { receivingFixture } = require('./dist/inventory/receiving-test-fixture.js');
  const { readCanonicalAp,recheckCanonicalSyntheticAp } = require('./dist/accounting/acc02-canonical-read-adapter.js');
  const app = await NestFactory.createApplicationContext(AppModule, { logger: false, abortOnError: false });
  try {
    const db = app.get(PrismaService);
    assert.deepEqual(await db.$queryRaw`SELECT current_database() AS name, current_user AS role,
      current_setting('erp_ci.identity',true) AS identity, current_setting('server_version_num') AS version,
      host(inet_server_addr()) AS host, inet_server_port() AS port,
      pg_has_role(session_user,d.datdba,'MEMBER') AS owner,
      (SELECT count(*)::int FROM companies) AS companies, (SELECT count(*)::int FROM users) AS users
      FROM pg_database d WHERE d.datname=current_database()`,
    [{ name, role:'erp_ci', identity, version:'170011', host:'127.0.0.1', port:55432, owner:true, companies:0, users:0 }]);

    const f = await receivingFixture(db, false, 0);
    const finance = app.get(FinanceService);
    const receiving = app.get(GoodsReceiptService);
    const projectId = f.project.id;
    const view = await db.permission.findUniqueOrThrow({ where:{ permissionCode:'finance.supplier_invoice.view' } });
    await db.rolePermission.createMany({ data:[f.viewer, f.outsider].map(a => ({ roleId:a.role.id, permissionId:view.id })) });
    const checker = await f.sessions.resolve(f.viewer.session.sessionToken);
    const outsider = await f.sessions.resolve(f.outsider.session.sessionToken);
    assert.ok(checker && outsider);

    const poLineId = f.po.lines[0].id;
    const receipt = await receiving.create({ auth:f.store.auth }, {
      projectId, purchaseOrderId:f.po.id, warehouseId:f.warehouse.id,
      lines:[{ purchaseOrderLineId:poLineId, quantity:new Prisma.Decimal('4') }],
    });
    await receiving.submit({ auth:f.store.auth }, receipt.id, f.receiptWorkflow.workflowCode);
    await receiving.approve({ auth:f.pm.auth }, receipt.id, randomUUID());
    const gr = await db.goodsReceiptItem.findFirstOrThrow({ where:{ goodsReceiptId:receipt.id }, include:{ goodsReceipt:true } });
    const po = await db.purchaseOrderLine.findUniqueOrThrow({ where:{ id:poLineId }, include:{ purchaseOrder:true } });
    const poVersion = [po.purchaseOrder.revisionNo, po.purchaseOrder.updatedAt.toISOString(), po.updatedAt.toISOString()].join('/');
    const receiptVersion = [gr.createdAt.toISOString(), gr.goodsReceipt.updatedAt.toISOString(), gr.goodsReceipt.postedAt.toISOString(), '-'].join('/');

    // Supplier facts are fixed independent inputs. Database rows supply identity
    // and version pins only. The supplier rate and quantity are never copied from the PO or GR.
    const supplierDocument = 'SYN-ACC02 supplier invoice\nLine 1: 2 EA x THB 12.00 = THB 24.00\nLine 2: 3 EA x THB 12.00 = THB 36.00\n';
    const correctedDocument = 'SYN-ACC02 supplier correction\nLine 1: 2 EA x THB 12.00 = THB 24.00\n';
    const lineValues = [{ quantity:'2', netAmount:'24.00' }, { quantity:'3', netAmount:'36.00' }];
    const createInvoice = (reference, values) => finance.createInvoice({ auth:f.store.auth }, projectId, {
      supplierId:f.supplier.id, supplierReference:reference, invoiceDate:new Date('2026-12-06'), createKey:randomUUID(),
      lines:values.map(({netAmount}) => ({ description:'Synthetic supplier evidence', amount:new Prisma.Decimal(netAmount), purchaseOrderLineId:poLineId, goodsReceiptItemId:gr.id })),
    });
    const factsFor = async (invoiceId, values, document) => {
      const invoice = await db.supplierInvoice.findUniqueOrThrow({ where:{ id:invoiceId }, include:{ items:{ orderBy:{lineNo:'asc'} } } });
      const documentSha256 = createHash('sha256').update(document).digest('hex');
      return {
        companyId:f.company.id, projectId, supplierId:f.supplier.id, invoiceId,
        invoiceVersion:invoice.updatedAt.toISOString(), syntheticOnly:true, currencyCode:'THB', basis:'NET_EXCLUSIVE',
        lines:invoice.items.map((item,i) => ({
          invoiceLineId:item.id, invoiceLineVersion:item.updatedAt.toISOString(), poLineId, poVersion,
          receiptItemId:gr.id, receiptVersion, documentSha256, documentLineRef:String(i+1), uomId:f.uom.id,
          unitPrice:'12.00', tax:'0.00', discount:'0', freight:'0', otherAdjustment:'0', ...values[i],
        })),
      };
    };
    const read = async (id, facts) => (await readCanonicalAp(db, f.access, checker, projectId, id, false, facts)).syntheticMatch;
    const invoice = await createInvoice('SYN-ACC02', lineValues);
    const over = await factsFor(invoice.id, lineValues, supplierDocument);
    assert.equal((await read(invoice.id, over)).reason, 'CUMULATIVE_CAPACITY_EXCEEDED');
    await finance.deleteLine({ auth:f.store.auth }, over.lines[1].invoiceLineId);
    assert.equal((await read(invoice.id, over)).reason, 'STALE_OR_FOREIGN_INVOICE_FACTS');
    const exact = await factsFor(invoice.id, lineValues.slice(0,1), correctedDocument);
    assert.notEqual(exact.lines[0].documentSha256, over.lines[0].documentSha256);
    const positive = await read(invoice.id, exact);
    assert.equal(positive.state, 'EXACT_SYNTHETIC_MATCH');
    assert.deepEqual(positive.quantityReadback.receiptItems,[{id:gr.id,sourceQuantity:'4.0000',currentInvoiceQuantity:'2.0000',sourceMinusCurrentInvoiceQuantity:'2.0000',invoiceLineCount:1,poLineId}]);
    assert.deepEqual(positive.quantityReadback.poLines,[{id:poLineId,sourceQuantity:po.quantity.toFixed(4),currentInvoiceQuantity:'2.0000',sourceMinusCurrentInvoiceQuantity:po.quantity.minus(2).toFixed(4),invoiceLineCount:1}]);
    assert.equal(positive.quantityReadback.capacityReserved,false);
    assert.equal(positive.quantityReadback.availableToInvoiceDetermined,false);
    for (const flag of ['matchApproved','capacityReserved','liabilityRecognized','journalPosted','sourceCompletenessVerified']) assert.equal(positive[flag], false);
    assert.deepEqual(await read(invoice.id, exact), positive);
    const evidence=await readCanonicalAp(db,f.access,checker,projectId,invoice.id,false,exact);
    assert.match(evidence.syntheticMatch.independentFactsSha256,/^[a-f0-9]{64}$/);
    assert.deepEqual(await recheckCanonicalSyntheticAp(db,f.access,checker,projectId,invoice.id,evidence,exact),evidence);
    const changedDocument={...exact,lines:[{...exact.lines[0],documentSha256:createHash('sha256').update('different synthetic supplier source').digest('hex')}]};
    assert.equal((await read(invoice.id,changedDocument)).state,'EXACT_SYNTHETIC_MATCH');
    await assert.rejects(recheckCanonicalSyntheticAp(db,f.access,checker,projectId,invoice.id,evidence,changedDocument),/EVIDENCE_CHANGED/);
    await assert.rejects(recheckCanonicalSyntheticAp(db,f.access,outsider,projectId,invoice.id,evidence,exact),e=>e.getResponse?.()?.code==='PROJECT_ACCESS_DENIED');
    await assert.rejects(readCanonicalAp(db, f.access, outsider, projectId, invoice.id, false, exact), e => e.getResponse?.()?.code === 'PROJECT_ACCESS_DENIED');
    for (const [change,reason] of [[{unitPrice:'11.99'},'EXACT_PRICE_OR_AMOUNT_MISMATCH'], [{uomId:randomUUID()},'UOM_MISMATCH'], [{netAmount:'24.01'},'EXACT_PRICE_OR_AMOUNT_MISMATCH']]) {
      assert.equal((await read(invoice.id, {...exact, lines:[{...exact.lines[0],...change}]})).reason, reason);
    }
    const audit = await db.auditLog.findMany({ where:{ entityId:invoice.id, entityType:'SUPPLIER_INVOICE' }, select:{action:true} });
    assert.equal(audit.filter(row => row.action === 'CREATE_DRAFT').length, 1);
    assert.equal(audit.filter(row => row.action === 'DELETE_LINE').length, 1);
    assert.equal(await db.glJournal.count(), 0);
    assert.equal(await db.glJournalDraft.count(), 0);
    assert.equal(await db.payment.count(), 0);
    assert.equal(await db.supplierPaymentAllocation.count(), 0);
    assert.equal(await db.stockTransaction.count({ where:{ goodsReceiptId:receipt.id } }), 1);
    console.log('ACC02_EXACT_SYNTHETIC_POSTGRES_PASS');
  } finally {
    await app.close();
  }
});
