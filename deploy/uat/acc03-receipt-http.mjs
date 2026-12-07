// Invoked only by the existing fresh ACC03 native fixture after its rollback delta.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function verifyReceiptHttp({ db, f, target, require }) {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.ACC03_NATIVE_TEST, 'YES');
  assert.match(target.identity, /^[a-f0-9]{32}$/);
  assert.equal(target.db, 'erp_billing_issue_r5_' + target.identity);
  assert.equal(process.env.DATABASE_URL, process.env.ACC03_FIXTURE_DATABASE_URL);
  assert.ok(!process.env.DIRECT_URL && !process.env.XP_MIGRATION_DATABASE_URL);
  assert.equal(f.company.companyCode, 'SYN_ACC03');
  const admit = async client => {
    const rows = await client.$queryRaw`SELECT current_database() AS db, host(inet_server_addr()) AS address,
      current_setting('acc03_fixture.identity',true) AS identity, current_setting('server_version_num') AS version,
      current_setting('acc03_fixture.podman_addr',true) AS pinned`;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].db, target.db);
    assert.equal(rows[0].address, target.address);
    assert.equal(rows[0].identity, target.identity);
    assert.equal(rows[0].version, '170011');
    if (target.address !== '127.0.0.1') assert.equal(rows[0].pinned, target.address);
    assert.equal(await client.company.count(), 2);
    assert.equal(await client.user.count(), 3);
    assert.equal(await client.payment.count(), 0);
    assert.equal(await client.clientReceiptAllocation.count(), 0);
    assert.equal(await client.clientBillingIssuance.count(), 1);
    assert.equal(await client.glJournal.count(), 0);
    const invoice = await client.clientInvoice.findUniqueOrThrow({ where: { id: f.invoice.id } });
    assert.equal(invoice.companyId, f.company.id);
    assert.equal(invoice.projectId, f.project.id);
    assert.equal(invoice.state, 'ISSUED');
  };
  await admit(db);
  const temp = await mkdtemp(join(tmpdir(), 'acc03-http-'));
  const envKeys = ['STORAGE_ROOT', 'DOCUMENT_UPLOAD_TEMP_ROOT'];
  const previous = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  let app;
  try {
    process.env.STORAGE_ROOT = join(temp, 'docs');
    process.env.DOCUMENT_UPLOAD_TEMP_ROOT = join(temp, 'uploads');
    const { NestFactory } = require('@nestjs/core');
    const { AppModule } = require('./dist/app.module.js');
    const { PrismaService } = require('./dist/prisma/prisma.service.js');
    const { SessionService } = require('./dist/auth/session.service.js');
    const { ProblemDetailsFilter } = require('./dist/common/problem-details.filter.js');
    app = await NestFactory.create(AppModule, { logger: ['error'], abortOnError: false });
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new ProblemDetailsFilter());
    await app.listen(0, '127.0.0.1');
    const client = app.get(PrismaService), sessions = app.get(SessionService);
    await admit(client);
    const workflowCode = 'SYN_ACC03_HTTP';
    const grantPaymentFixturePermissions = () => client.$transaction(async tx => {
      const rows = await tx.$queryRaw`SELECT public.xp_authority_epoch_advance(${f.company.id}::uuid) AS epoch`;
      assert.equal(rows.length, 1);
      assert.equal(typeof rows[0].epoch, 'bigint');
      for (const [roleCode, codes] of [
        ['FINANCE_OFFICER', ['finance.payment.view', 'finance.payment.create', 'finance.payment.edit', 'finance.payment.submit']],
        ['MANAGEMENT', ['finance.payment.view', 'finance.payment.approve']],
      ]) {
        const role = await tx.role.findFirstOrThrow({ where: { companyId: f.company.id, roleCode } });
        for (const permissionCode of codes) {
          const permission = await tx.permission.findUniqueOrThrow({ where: { permissionCode } });
          await tx.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
        }
        if (roleCode === 'MANAGEMENT') await tx.approvalWorkflow.create({ data: {
          companyId: f.company.id, workflowCode, entityType: 'PAYMENT', workflowName: 'Synthetic HTTP receipt checker',
          steps: { create: { stepNo: 1, stepName: 'Synthetic checker', requiredApprovals: 1, stepRoles: { create: { roleId: role.id } } } },
        } });
      }
    }, { isolationLevel: 'Serializable' });
    const credentials = async auth => {
      const user = await client.user.findUniqueOrThrow({ where: { id: auth.userId } });
      assert.equal(user.companyId, f.company.id);
      return sessions.create({ id: user.id, companyId: user.companyId, email: user.email, passwordHash: user.passwordHash });
    };
    const maker = await credentials(f.issuerAuth), checker = await credentials(f.auth);
    const base = 'http://127.0.0.1:' + app.getHttpServer().address().port + '/api/v1';
    async function call(actor, path, { body, status = body === undefined ? 200 : 201, code, csrf = true, privateRead = false } = {}) {
      const method = body === undefined ? 'GET' : 'POST';
      const response = await fetch(base + path, { method, redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { Cookie: 'erp_session=' + actor.sessionToken, ...(csrf ? { 'X-CSRF-Token': actor.csrfToken } : {}),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      assert.equal(response.status, status, method + ' ' + path + ' unexpected status');
      const payload = await response.json();
      if (status >= 400) { assert.equal(payload.code, code); assert.ok(!Object.hasOwn(payload, 'data')); return; }
      if (privateRead) assert.equal(response.headers.get('cache-control'), 'private, no-store');
      return payload.data;
    }
    const path = '/finance/projects/' + f.project.id, ar = path + '/accounts-receivable';
    const receiptPath = path + '/client-invoices/' + f.invoice.id + '/receipt-evidence';
    const amount = '90071992547409.94';
    await call(checker, receiptPath, { status: 403, code: 'PERMISSION_DENIED' });
    await grantPaymentFixturePermissions();
    await call(maker, receiptPath, { status: 403, code: 'PERMISSION_DENIED' });
    await call(checker, '/finance/projects/' + f.unassigned.id + '/client-invoices/' + f.invoice.id + '/receipt-evidence',
      { status: 403, code: 'PROJECT_ACCESS_DENIED' });
    await call(checker, path + '/client-invoices/' + randomUUID() + '/receipt-evidence',
      { status: 404, code: 'CLIENT_INVOICE_NOT_FOUND' });
    const readReceipt = () => call(checker, receiptPath, { privateRead: true });
    const unallocated = await readReceipt();
    assert.deepEqual(unallocated, {
      invoiceId: f.invoice.id, projectId: f.project.id, currencyCode: 'THB', invoiceAmount: amount,
      approvedAllocated: '0.00', pendingAllocated: '0.00', outstandingAmount: amount, unreservedAmount: amount,
      rows: [], bankSettlementVerified: false,
    });
    const options = await call(maker, path + '/payment-options');
    assert.equal(options.clientInvoices.length, 1);
    assert.equal(options.clientInvoices[0].id, f.invoice.id);
    assert.equal(options.clientInvoices[0].totalAmount, amount);
    await call(maker, '/finance/projects/' + f.unassigned.id + '/payment-options', { status: 403, code: 'PROJECT_ACCESS_DENIED' });
    const draft = { direction: 'INBOUND', paymentDate: '2026-12-03', customerId: f.customer.id,
      amount, createKey: randomUUID(), targetType: 'CLIENT_INVOICE', targetId: f.invoice.id };
    const allocated = path + '/payments/allocated-draft';
    await call(maker, allocated, { body: draft, csrf: false, status: 403, code: 'CSRF_TOKEN_INVALID' });
    await call(checker, allocated, { body: draft, status: 403, code: 'PERMISSION_DENIED' });
    assert.equal(await client.payment.count(), 0);
    const created = await call(maker, allocated, { body: draft });
    assert.equal(created.state, 'DRAFT');
    assert.equal(created.amount, amount);
    assert.equal((await call(maker, allocated, { body: draft })).id, created.id);
    assert.equal(await client.payment.count(), 1);
    assert.equal(await client.clientReceiptAllocation.count(), 1);
    const reserved = await readReceipt();
    assert.equal(reserved.approvedAllocated, '0.00');
    assert.equal(reserved.pendingAllocated, amount);
    assert.equal(reserved.outstandingAmount, amount);
    assert.equal(reserved.unreservedAmount, '0.00');
    assert.equal(reserved.rows[0].state, 'DRAFT');
    assert.equal(reserved.rows[0].paymentId, created.id);
    const payment = '/finance/payments/' + created.id;
    const review = await call(maker, payment);
    assert.match(review.reviewPin, /^[a-f0-9]{64}$/);
    const submit = { workflowCode, actionKey: randomUUID(), expectedReviewPin: review.reviewPin };
    await call(maker, payment + '/submit', { body: { ...submit, expectedReviewPin: '0'.repeat(64) }, status: 409, code: 'PAYMENT_REVIEW_STALE' });
    const submitted = await call(maker, payment + '/submit', { body: submit });
    assert.equal(submitted.state, 'SUBMITTED');
    assert.equal((await call(maker, payment + '/submit', { body: submit })).approvalInstanceId, submitted.approvalInstanceId);
    assert.deepEqual(await readReceipt(), { ...reserved, rows: [{ ...reserved.rows[0], state: 'SUBMITTED' }] });
    const reviewed = await call(checker, payment);
    assert.match(reviewed.reviewPin, /^[a-f0-9]{64}$/);
    const approve = { actionKey: randomUUID(), expectedReviewPin: reviewed.reviewPin, comment: 'Synthetic HTTP receipt' };
    await call(maker, payment + '/approve', { body: approve, status: 403, code: 'PERMISSION_DENIED' });
    const approved = await call(checker, payment + '/approve', { body: approve });
    assert.equal(approved.state, 'APPROVED');
    assert.equal((await call(checker, payment + '/approve', { body: approve })).id, created.id);
    const settled = await call(checker, ar);
    assert.equal(settled.length, 1);
    assert.equal(settled[0].id, f.invoice.id);
    assert.equal(settled[0].allocatedAmount, amount);
    assert.equal(settled[0].outstandingAmount, '0');
    const retained = await client.payment.findUniqueOrThrow({ where: { id: created.id } });
    assert.equal(retained.createdByUserId, f.issuerAuth.userId);
    assert.equal(retained.approvedByUserId, f.auth.userId);
    assert.equal(retained.state, 'APPROVED');
    const allocation = await client.clientReceiptAllocation.findFirstOrThrow({ where: { paymentId: created.id } });
    assert.equal(allocation.clientInvoiceId, f.invoice.id);
    assert.equal(allocation.allocatedAmount.toFixed(2), amount);
    assert.deepEqual(await readReceipt(), {
      ...reserved, approvedAllocated: settled[0].allocatedAmount, pendingAllocated: '0.00',
      outstandingAmount: '0.00', rows: [{ ...reserved.rows[0], state: 'APPROVED', allocationId: allocation.id }],
    });
    const audits = await client.auditLog.findMany({ where: { companyId: f.company.id, entityType: 'PAYMENT', entityId: created.id }, select: { action: true, actorUserId: true } });
    assert.deepEqual(audits.map(row => row.action).sort(), ['ADD_ALLOCATION', 'APPROVE', 'CREATE_DRAFT', 'SUBMIT']);
    for (const row of audits) assert.equal(row.actorUserId, row.action === 'APPROVE' ? f.auth.userId : f.issuerAuth.userId);
    assert.equal(await client.glJournal.count(), 0);
    assert.equal(await client.payment.count(), 1);
    assert.equal(await client.clientReceiptAllocation.count(), 1);
    await sessions.revoke(await sessions.resolve(maker.sessionToken));
    await call(maker, payment, { status: 401, code: 'INVALID_SESSION' });
    await sessions.revoke(await sessions.resolve(checker.sessionToken));
    await call(checker, receiptPath, { status: 401, code: 'INVALID_SESSION' });
    console.log('ACC03_RECEIPT_ALLOCATION_READBACK_PASS: exact AR balances, two-permission check, scoped and revoked denials, no mutation');
    console.log('ACC03_EXISTING_RECEIPT_HTTP_JOURNEY_PASS: synthetic allocated draft, review, submit, approval, replay, AR and denial');
  } finally {
    try { if (app) await app.close(); }
    finally {
      for (const key of envKeys) {
        if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
      }
      await rm(temp, { recursive: true, force: true });
    }
  }
}
