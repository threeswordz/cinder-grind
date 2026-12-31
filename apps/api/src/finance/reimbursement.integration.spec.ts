import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { NestFactory } from '@nestjs/core';

import { AppModule } from '../app.module';
import { SessionService } from '../auth/session.service';
import { PrismaService } from '../prisma/prisma.service';

test('ACC05.1 reimbursements follow the claimant route and keep every payment provable', async () => {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl(), db = app.get(PrismaService), sessions = app.get(SessionService);
    const tag = randomUUID().slice(0, 8).toUpperCase();
    const company = await db.company.create({ data: { companyCode: 'RMB' + tag, companyName: 'Synthetic claims company' } });
    // Other tests may share this database, so compare rather than expect none. The release contract proves the upgrade grants nothing.
    const othersHolding = () => db.rolePermission.count({ where: { permission: { permissionCode: { startsWith: 'finance.reimbursement.' } }, role: { companyId: { not: company.id } } } }), heldBefore = await othersHolding();
    const project = async (code: string) => {
      const customer = await db.customer.create({ data: { companyId: company.id, customerCode: code, customerName: 'Synthetic customer' } });
      return db.project.create({ data: { companyId: company.id, customerId: customer.id, projectCode: code, projectName: 'Synthetic project',
        contractValue: '1000.00', plannedStartDate: new Date('2026-01-01'), plannedCompletionDate: new Date('2026-12-31') } });
    };
    const a = await project('A' + tag), b = await project('B' + tag);
    const actor = async (label: string, codes: string[], projectId: string) => {
      const employee = await db.employee.create({ data: { companyId: company.id, employeeCode: label, employeeName: label } });
      const user = await db.user.create({ data: { companyId: company.id, employeeId: employee.id, email: label + tag + '@example.invalid', displayName: label, passwordHash: 'synthetic-not-a-login' } });
      const role = await db.role.create({ data: { companyId: company.id, roleCode: 'SYN_' + label, roleName: label } });
      const permissions = await db.permission.findMany({ where: { permissionCode: { in: codes } } });
      assert.equal(permissions.length, codes.length);
      await db.rolePermission.createMany({ data: permissions.map(p => ({ roleId: role.id, permissionId: p.id })) });
      await db.userRole.create({ data: { companyId: company.id, userId: user.id, roleId: role.id } });
      await db.projectMember.create({ data: { projectId, employeeId: employee.id, projectRole: label } });
      const issued = await sessions.create(user), auth = await sessions.resolve(issued.sessionToken);
      assert.ok(auth);
      return { user, role, auth, issued };
    };
    const p = 'finance.reimbursement.';
    const store = await actor('SITE', ['documents.document.view', p + 'view'], a.id), office = await actor('OFFICE', ['documents.document.view', p + 'view', p + 'direct'], a.id), khaimook = await actor('MANAGER', ['documents.document.view', p + 'view', p + 'review'], a.id);
    const ben = await actor('APPROVER', ['documents.document.view', p + 'view', p + 'approve'], a.id), second = await actor('APPROVER2', ['documents.document.view', p + 'view', p + 'approve', p + 'review'], a.id);
    const porn = await actor('ACCOUNTS', ['documents.document.view', p + 'view', p + 'pay'], a.id), outsider = await actor('OUTSIDER', [p + 'view', p + 'approve'], b.id), stranger = await actor('STRANGER', ['finance.payment.view'], a.id);
    type Actor = typeof ben;
    const call = async (path: string, who: Actor | null, body?: unknown, status = body === undefined ? 200 : 201, headers = {}) => {
      const response = await fetch(base + '/finance/' + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json',
        ...(who ? { cookie: 'erp_session=' + who.issued.sessionToken, 'x-csrf-token': who.issued.csrfToken } : {}), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const result = await response.json() as any;
      assert.equal(response.status, status, path + ' ' + JSON.stringify(result).slice(0, 400));
      return result.data ?? result;
    };
    const type = await db.documentType.create({ data: { companyId: company.id, documentTypeCode: 'D' + tag, documentTypeName: 'Synthetic evidence' } });
    const file = async (projectId = a.id) => (await db.document.create({ data: { companyId: company.id, documentTypeId: type.id, fileName: 'evidence.pdf', storageProvider: 'LOCAL',
      storageKey: randomUUID(), mimeType: 'application/pdf', fileSizeBytes: 1, uploadedByUserId: store.user.id, checksum: randomUUID().replaceAll('-', '').repeat(2),
      links: { create: { entityType: 'PROJECT', entityId: projectId, linkedByUserId: store.user.id } } } })).id;
    const proof = async (...kinds: string[]) => Promise.all(kinds.map(async kind => ({ kind, documentId: await file() })));
    type Claim = { id: string; version: number; [key: string]: any };
    const path = 'projects/' + a.id + '/reimbursements';
    const form = async (extra = {}) => ({ requestKey: randomUUID(), amount: '120.50', spentOn: '2026-01-03', description: 'Synthetic fuel', advanceReason: 'Shop took cash only', evidence: await proof('RECEIPT', 'PAYMENT_PROOF'), ...extra });
    const claim = async (who: Actor, extra = {}): Promise<Claim> => call(path, who, await form(extra));
    const step = (row: Claim, action: string, who: Actor, extra = {}, status?: number): Promise<Claim> => call('reimbursements/' + row.id + '/' + action, who, { requestKey: randomUUID(), expectedVersion: row.version, ...extra }, status);

    // Evidence, access and safe retries.
    const first = await form();
    await call(path, null, first, 401); await call(path, stranger, first, 403); await call(path, outsider, first, 403);
    await call(path, store, first, 403, { 'x-csrf-token': 'wrong' });
    for (const bad of [{ evidence: await proof('RECEIPT') }, { evidence: [{ kind: 'RECEIPT', documentId: await file(b.id) }, ...await proof('PAYMENT_PROOF')] }, { amount: '0' }, { spentOn: '2999-01-01' }, { advanceReason: ' ' }, { needsReview: false }]) await call(path, store, { ...first, ...bad }, 422);
    const mixed = await form();
    await assert.rejects(db.documentLink.create({ data: { documentId: mixed.evidence[0]!.documentId, entityType: 'HR_PRIVATE', entityId: randomUUID(), linkedByUserId: store.user.id } }), /Unsupported Document Link entity type/);
    const deniedDocView = await db.permission.findUniqueOrThrow({ where: { permissionCode: 'documents.document.view' } });
    await db.rolePermission.deleteMany({ where: { roleId: store.role.id, permissionId: deniedDocView.id } });
    await call(path, store, mixed, 422);
    await db.rolePermission.create({ data: { roleId: store.role.id, permissionId: deniedDocView.id } });
    let one = await call(path, store, first) as Claim;
    assert.equal((await call(path, store, first)).id, one.id);
    await call(path, store, { ...first, amount: '1.00' }, 409);
    assert.equal((await call(path, office, { ...await form(), evidence: first.evidence }, 409)).code, 'REIMBURSEMENT_RECEIPT_USED');

    // A site claim is checked, then approved by someone else, then paid.
    assert.equal(one.needsReview, true);
    await step(one, 'approve', ben, {}, 409); await step(one, 'review', store, {}, 403); await step(one, 'review', porn, {}, 403); await step(one, 'reject', ben, { reason: 'x' }, 403);
    one = await step(one, 'review', second);
    assert.equal((await step(one, 'approve', second, {}, 403)).code, 'REIMBURSEMENT_SELF_DECISION');
    await step(one, 'pay', porn, { method: 'CASH', date: '2026-01-05', evidence: await proof('SIGNED_VOUCHER', 'RECIPIENT_RECEIPT') }, 409);
    one = await step(one, 'approve', ben);
    const transfer = async () => ({ method: 'TRANSFER', date: '2026-01-05', reference: 'SYN-1', evidence: await proof('TRANSFER_SLIP') });
    await step(one, 'pay', ben, await transfer(), 403); await step(one, 'pay', porn, { ...await transfer(), reference: undefined }, 422); await step(one, 'pay', porn, { ...await transfer(), date: '2026-01-02' }, 422);
    const rivals = await Promise.all([1, 2].map(async () => fetch(base + '/finance/reimbursements/' + one.id + '/pay', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'erp_session=' + porn.issued.sessionToken, 'x-csrf-token': porn.issued.csrfToken },
      body: JSON.stringify({ requestKey: randomUUID(), expectedVersion: one.version, ...await transfer() }) })));
    assert.deepEqual(rivals.map(x => x.status).sort(), [201, 409]);
    one = (await call(path, store)).find((x: Claim) => x.id === one.id);
    assert.equal(one.state, 'PAID');

    // A failed transfer is owed again; the claimant confirms the good one.
    await step(one, 'fail', store, { reason: 'x', evidence: await proof('FAILURE_PROOF') }, 403);
    one = await step(one, 'fail', porn, { reason: 'Bank returned it', evidence: await proof('FAILURE_PROOF') });
    assert.deepEqual([one.state, one.paidOn, one.paymentReference], ['APPROVED', null, null]);
    one = await step(one, 'pay', porn, await transfer());
    await step(one, 'receive', porn, {}, 403);
    one = await step(one, 'receive', store);
    assert.equal(one.state, 'RECEIVED');
    await step(one, 'fail', porn, { reason: 'x', evidence: await proof('FAILURE_PROOF') }, 409);

    // Office staff and the site manager go straight to approval; nobody approves their own claim.
    for (const who of [office, khaimook]) {
      let row = await claim(who); assert.equal(row.needsReview, false);
      row = await step(await step(row, 'approve', ben), 'pay', porn, { method: 'CASH', date: '2026-01-05', evidence: await proof('SIGNED_VOUCHER', 'RECIPIENT_RECEIPT') });
      await step(row, 'fail', porn, { reason: 'x', evidence: await proof('FAILURE_PROOF') }, 409);
    }
    const own = await claim(second); assert.equal((await step(own, 'approve', second, {}, 403)).code, 'REIMBURSEMENT_SELF_DECISION');
    await step(own, 'cancel', ben, { reason: 'x' }, 403); await step(own, 'reject', ben, { reason: 'Wrong receipt' });
    await claim(second, { evidence: own.events[0].evidence.map(({ kind, documentId }: any) => ({ kind, documentId })) });

    // Owner decision D5: nobody records the payment of their own claim, whatever rights they also hold.
    const porn2 = await actor('ACCOUNTS2', ['documents.document.view', p + 'view', p + 'pay'], a.id), everything = await actor('ALLRIGHTS', ['documents.document.view', p + 'view', p + 'direct', p + 'review', p + 'approve', p + 'pay'], a.id);
    for (const who of [porn, everything]) {
      let row = await claim(who);
      if (row.needsReview) row = await step(row, 'review', second);
      row = await step(row, 'approve', ben);
      const cash = { method: 'CASH', date: '2026-01-05', evidence: await proof('SIGNED_VOUCHER', 'RECIPIENT_RECEIPT') }, key = randomUUID(), own = { ...await transfer(), requestKey: key };
      assert.equal((await step(row, 'pay', who, cash, 403)).code, 'REIMBURSEMENT_SELF_PAYMENT');
      assert.equal((await step(row, 'pay', who, own, 403)).code, 'REIMBURSEMENT_SELF_PAYMENT');
      assert.equal((await step(row, 'pay', who, own, 403)).code, 'REIMBURSEMENT_SELF_PAYMENT');
      // The database refuses it too: the event that records a payment may not be the claimant's.
      await assert.rejects(db.$transaction(async tx => {
        await tx.employeeReimbursement.update({ where: { id: row.id }, data: { state: 'PAID', version: row.version + 1, paymentMethod: 'CASH', paidOn: new Date('2026-01-05') } });
        await tx.employeeReimbursementEvent.create({ data: { companyId: company.id, projectId: a.id, reimbursementId: row.id, version: row.version + 1, state: 'PAID', actorUserId: who.user.id, requestKey: randomUUID(), bodyDigest: 'x', action: 'PAY', evidence: [] } });
      }), /REIMBURSEMENT_SELF_PAYMENT/);
      await assert.rejects(db.$transaction(async tx => {
        await tx.employeeReimbursement.update({ where: { id: row.id }, data: { state: 'PAID', version: row.version + 1, paymentMethod: 'CASH', paidOn: new Date('2026-01-05') } });
        await tx.employeeReimbursementEvent.create({ data: { companyId: company.id, projectId: a.id, reimbursementId: row.id, version: row.version + 1, state: 'PAID', actorUserId: porn2.user.id, requestKey: randomUUID(), bodyDigest: 'x', action: 'OTHER', evidence: [] } });
      }), /REIMBURSEMENT_SELF_PAYMENT/);
      // The claimant and another payer at the same moment: only the other payer records it.
      const raced = await Promise.all([who, porn2].map(async payer => fetch(base + '/finance/reimbursements/' + row.id + '/pay', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'erp_session=' + payer.issued.sessionToken, 'x-csrf-token': payer.issued.csrfToken },
        body: JSON.stringify({ requestKey: randomUUID(), expectedVersion: row.version, ...await transfer() }) })));
      assert.ok([403, 409].includes(raced[0]!.status), String(raced[0]!.status));
      assert.equal(raced[1]!.status, 201);
      row = (await call(path, porn2)).find((x: Claim) => x.id === row.id);
      assert.deepEqual([row.state, row.events.filter((e: any) => e.action === 'PAY').map((e: any) => e.actor.id)], ['PAID', [porn2.user.id]]);
      row = await step(row, 'fail', porn2, { reason: 'Bank returned it', evidence: await proof('FAILURE_PROOF') });
      assert.equal((await step(row, 'pay', who, await transfer(), 403)).code, 'REIMBURSEMENT_SELF_PAYMENT');
      row = await step(row, 'pay', porn2, await transfer());
      assert.equal((await step(row, 'receive', who)).state, 'RECEIVED');
    }

    // Privacy, history and direct writes.
    assert.deepEqual((await call(path, office)).map((x: Claim) => x.claimant.id), [office.user.id]);
    await step(one, 'cancel', office, { reason: 'x' }, 404); await call(path, outsider, undefined, 403);
    const fresh = await claim(store), write = (data: any) => db.employeeReimbursement.update({ where: { id: fresh.id }, data: { version: 2, ...data } });
    await assert.rejects(write({ state: 'APPROVED', approvedByUserId: ben.user.id }), /facts_check/);
    await assert.rejects(write({ state: 'REVIEWED', reviewedByUserId: store.user.id }), /people_check/);
    await assert.rejects(write({ state: 'REVIEWED', reviewedByUserId: khaimook.user.id }), /REIMBURSEMENT_INCOMPLETE/);
    await assert.rejects(write({ amount: '1.00' }), /REIMBURSEMENT_TRANSITION_INVALID/);
    await assert.rejects(db.employeeReimbursementEvent.deleteMany({ where: { reimbursementId: one.id } }), /FINANCE_HISTORY_IMMUTABLE/);
    assert.equal(await othersHolding(), heldBefore);
    console.log('REIMBURSEMENT_NATIVE_PASS');
  } finally { await app.close(); }
});
