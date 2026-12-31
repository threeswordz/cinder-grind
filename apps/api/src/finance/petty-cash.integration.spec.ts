import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { NestFactory } from '@nestjs/core';

import { AppModule } from '../app.module';
import { SessionService } from '../auth/session.service';
import { PrismaService } from '../prisma/prisma.service';
import { chequeToday } from './payment-cheque-contract';

test('Petty cash funds, claims and top-ups over HTTP keep the balance, limit and approval route', async () => {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl(), db = app.get(PrismaService), sessions = app.get(SessionService), tag = randomUUID().slice(0, 8).toUpperCase();
    const company = await db.company.create({ data: { companyCode: 'PC' + tag, companyName: 'Synthetic petty cash company' } });
    // Other tests may share this database, so compare rather than expect none. The release contract proves the upgrade grants nothing.
    const othersHolding = () => db.rolePermission.count({ where: { permission: { permissionCode: { startsWith: 'finance.petty_cash.' } }, role: { companyId: { not: company.id } } } }), heldBefore = await othersHolding();
    const project = async (code: string) => {
      const customer = await db.customer.create({ data: { companyId: company.id, customerCode: code, customerName: 'Synthetic customer' } });
      return db.project.create({ data: { companyId: company.id, customerId: customer.id, projectCode: code, projectName: 'Synthetic project',
        contractValue: '1000.00', plannedStartDate: new Date('2026-01-01'), plannedCompletionDate: new Date('2026-12-31') } });
    };
    const a = await project('A' + tag), b = await project('B' + tag), p = 'finance.petty_cash.';
    const actor = async (label: string, codes: string[], projects: string[]) => {
      const employee = await db.employee.create({ data: { companyId: company.id, employeeCode: label, employeeName: label } });
      const user = await db.user.create({ data: { companyId: company.id, employeeId: employee.id, email: label + tag + '@example.invalid', displayName: label, passwordHash: 'synthetic-not-a-login' } });
      const role = await db.role.create({ data: { companyId: company.id, roleCode: 'SYN_' + label, roleName: label } });
      const permissions = await db.permission.findMany({ where: { permissionCode: { in: codes } } });
      assert.equal(permissions.length, codes.length);
      await db.rolePermission.createMany({ data: permissions.map(row => ({ roleId: role.id, permissionId: row.id })) });
      await db.userRole.create({ data: { companyId: company.id, userId: user.id, roleId: role.id } });
      for (const projectId of projects) await db.projectMember.create({ data: { projectId, employeeId: employee.id, projectRole: label } });
      return { user, role, issued: await sessions.create(user) };
    };
    const store = await actor('STORE', ['documents.document.view', p + 'view', p + 'request', 'finance.reimbursement.view'], [a.id]);
    const storeNoDocuments = await actor('STORE_NO_DOCUMENTS', [p + 'view', p + 'request'], [a.id]);
    const otherStore = await actor('OTHERSTORE', ['documents.document.view', p + 'view', p + 'request'], [b.id]);
    const manager = await actor('MANAGER', ['documents.document.view', p + 'view', p + 'request', p + 'review'], [a.id, b.id]);
    const nancy = await actor('APPROVER', [p + 'view', p + 'request', p + 'approve', 'documents.document.upload', 'documents.document.view'], [a.id, b.id]);
    const deputy = await actor('REVIEWAPPROVE', ['documents.document.view', p + 'view', p + 'review', p + 'approve'], [a.id]);
    const porn = await actor('ACCOUNTS', [p + 'view', p + 'view_central'], [a.id]);
    type Actor = typeof store;
    const raw = (path: string, who: Actor, body?: unknown) => fetch(base + '/finance/petty-cash/' + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', cookie: 'erp_session=' + who.issued.sessionToken, 'x-csrf-token': who.issued.csrfToken },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const call = async (path: string, who: Actor, body?: unknown, expected: number | string = body === undefined ? 200 : 201) => {
      const response = await raw(path, who, body), result = await response.json() as any;
      if (typeof expected === 'string') assert.equal(result.code, expected, path + ' ' + JSON.stringify(result).slice(0, 300));
      else assert.equal(response.status, expected, path + ' ' + JSON.stringify(result).slice(0, 300));
      return result.data ?? result;
    };
    const type = await db.documentType.create({ data: { companyId: company.id, documentTypeCode: 'P' + tag, documentTypeName: 'Synthetic evidence' } });
    const file = async (projectId = a.id) => (await db.document.create({ data: { companyId: company.id, documentTypeId: type.id, fileName: 'voucher.pdf',
      storageProvider: 'LOCAL', storageKey: randomUUID(), mimeType: 'application/pdf', fileSizeBytes: 1, uploadedByUserId: store.user.id, checksum: randomUUID().replaceAll('-', '').repeat(2),
      links: { create: { entityType: 'PROJECT', entityId: projectId, linkedByUserId: store.user.id } } } })).id;
    const today = chequeToday(), key = () => randomUUID();
    const act = (row: { id: string; version: number }, action: string, who: Actor, extra = {}, expected?: number | string) =>
      call('requests/' + row.id + '/' + action, who, { requestKey: key(), expectedVersion: row.version, ...extra }, expected);
    const ask = (fund: { id: string }, who: Actor, kind: string, amount: string, extra = {}, expected?: number | string) =>
      call('funds/' + fund.id + '/requests', who, { requestKey: key(), kind, amount, description: 'Synthetic ' + kind, ...extra }, expected);
    const claim = (fund: { id: string }, who: Actor, amount: string, projectId = a.id, expected?: number | string) => ask(fund, who, 'EXPENSE', amount, { projectId }, expected);
    const paid = async (amount: string, projectId = a.id) => ({ amount, date: today, recipientName: 'Synthetic shop',
      evidence: [{ kind: 'SIGNED_VOUCHER', documentId: await file(projectId) }, { kind: 'RECIPIENT_RECEIPT', documentId: await file(projectId) }] });
    const detail = (fund: { id: string }, who: Actor) => call('funds/' + fund.id, who);

    // Opening funds: approver only, one per scope, no invented limit or cash.
    const site = { requestKey: key(), kind: 'SITE', projectId: a.id, custodianUserId: store.user.id };
    await call('funds', store, site, 403);
    await call('funds', nancy, { ...site, custodianUserId: otherStore.user.id }, 422);
    await call('funds', nancy, { ...site, balance: '100' }, 422);
    const fund = await call('funds', nancy, site);
    assert.deepEqual([fund.limitAmount, Number(fund.balance)], [null, 0]);
    assert.equal((await call('funds', nancy, site)).id, fund.id);
    await call('funds', nancy, { ...site, requestKey: key() }, 'PETTY_CASH_DUPLICATE');
    const main = await call('funds', nancy, { requestKey: key(), kind: 'MAIN', custodianUserId: nancy.user.id });
    const field = await call('funds', nancy, { requestKey: key(), kind: 'FIELD', custodianUserId: manager.user.id });
    await call('funds', nancy, { requestKey: key(), kind: 'FIELD', custodianUserId: manager.user.id }, 'PETTY_CASH_DUPLICATE');

    // Visibility: site funds by Project, central funds by custody or named access.
    const seen = async (who: Actor) => (await call('funds', who)).map((row: { kind: string }) => row.kind).sort().join();
    assert.deepEqual(await Promise.all([store, otherStore, manager, nancy, porn].map(seen)), ['SITE', '', 'FIELD,SITE', 'FIELD,MAIN,SITE', 'FIELD,MAIN,SITE']);
    await call('funds/' + fund.id, otherStore, undefined, 404);
    await call('funds/' + main.id, store, undefined, 404);

    // A site fund is unusable until the manager proposes and the approver agrees a limit.
    await claim(fund, store, '10.00', a.id, 'PETTY_CASH_LIMIT_MISSING');
    await ask(fund, store, 'TOP_UP', '10.00', {}, 'PETTY_CASH_LIMIT_MISSING');
    await ask(fund, store, 'LIMIT', '100.00', {}, 'PETTY_CASH_REQUESTER_INVALID');
    const limit = await ask(fund, manager, 'LIMIT', '100.00');
    await ask(fund, manager, 'LIMIT', '120.00', {}, 'PETTY_CASH_DUPLICATE');
    await act(limit, 'approve', manager, {}, 403);
    await act(limit, 'approve', nancy);
    assert.equal(Number((await detail(fund, porn)).limitAmount), 100);

    // First funding, never above the limit; cash moves only when received.
    await ask(fund, store, 'TOP_UP', '100.01', {}, 'PETTY_CASH_LIMIT_EXCEEDED');
    let top = await ask(fund, store, 'TOP_UP', '100.00');
    await act(top, 'receive', store, { date: today }, 'PETTY_CASH_STALE');
    top = await act(top, 'approve', nancy);
    assert.equal(Number((await detail(fund, store)).balance), 0);
    await act(top, 'receive', nancy, { date: today }, 'PETTY_CASH_CUSTODIAN_ONLY');
    // The main fund supplies other funds, so it must hold the cash first.
    await act(top, 'receive', store, { date: today }, 'PETTY_CASH_MAIN_INSUFFICIENT');
    await act(await ask(main, nancy, 'LIMIT', '500.00'), 'approve', nancy);
    const mainTop = await act(await ask(main, nancy, 'TOP_UP', '500.00'), 'approve', nancy);
    // Receiving without the matching main-fund deduction cannot be committed.
    await assert.rejects(db.$transaction([
      db.pettyCashRequest.update({ where: { id: top.id }, data: { state: 'RECEIVED', version: top.version + 1, settledAmount: '100.00', settledOn: new Date(today) } }),
      db.pettyCashFund.update({ where: { id: fund.id }, data: { version: { increment: 1 }, balance: '100.00' } }),
      db.pettyCashEvent.create({ data: { companyId: company.id, fundId: fund.id, fundVersion: (await db.pettyCashFund.findUniqueOrThrow({ where: { id: fund.id } })).version + 1, requestId: top.id,
        requestVersion: top.version + 1, actorUserId: store.user.id, requestKey: key(), bodyDigest: 'a'.repeat(64), action: 'RECEIVE', state: 'RECEIVED', cashDelta: '100.00', balanceAfter: '100.00', evidence: [] } }),
    ]), /PETTY_CASH_INCOMPLETE/);
    await act(mainTop, 'receive', nancy, { date: today });
    const receive = { requestKey: key(), expectedVersion: top.version, date: today };
    await call('requests/' + top.id + '/receive', store, receive);
    await call('requests/' + top.id + '/receive', store, receive);
    await call('requests/' + top.id + '/receive', store, { ...receive, date: '2026-01-01' }, 'IDEMPOTENCY_KEY_REUSED');
    assert.equal(Number((await detail(fund, store)).balance), 100);
    const supplied = await detail(main, nancy);
    assert.deepEqual([Number(supplied.balance), Number(supplied.handedToOtherFunds.amount), supplied.handedToOtherFunds.transfers.length], [400, 100, 1]);
    // Access that has ended hides the project's name, and an exact replay no longer returns the request.
    const member = async (who: Actor, projectId: string, isActive: boolean) => db.projectMember.updateMany({ where: { projectId, employee: { user: { is: { id: who.user.id } } } }, data: { isActive } });
    await member(porn, a.id, false);
    const unnamed = (await detail(main, porn)).handedToOtherFunds;
    assert.deepEqual([Number(unnamed.amount), unnamed.transfers[0].transferRequest.fund.project], [100, null]);
    await member(porn, a.id, true);
    assert.equal((await detail(main, porn)).handedToOtherFunds.transfers[0].transferRequest.fund.project.id, a.id);
    await member(store, a.id, false);
    await call('requests/' + top.id + '/receive', store, receive, 'PETTY_CASH_NOT_FOUND');
    await member(store, a.id, true);

    // Store -> manager -> approver, then the custodian pays with evidence.
    await claim(fund, manager, '30.00', a.id, 'PETTY_CASH_REQUESTER_INVALID');
    await claim(fund, store, '30.00', b.id, 422);
    await claim(fund, store, '0', a.id, 422);
    let c1 = await claim(fund, store, '30.00');
    await act(c1, 'approve', nancy, {}, 'PETTY_CASH_REVIEW_REQUIRED');
    await act(c1, 'review', store, {}, 403);
    await act(c1, 'pay', store, await paid('30.00'), 'PETTY_CASH_STALE');
    const reviewed = await act(c1, 'review', deputy);
    await act(reviewed, 'approve', deputy, {}, 'PETTY_CASH_REVIEWER_APPROVAL');
    await act(c1, 'approve', nancy, {}, 'PETTY_CASH_STALE');
    c1 = await act(reviewed, 'approve', nancy);
    await act(c1, 'pay', nancy, await paid('30.00'), 'PETTY_CASH_CUSTODIAN_ONLY');
    await act(c1, 'pay', store, await paid('30.01'), 422);
    await act(c1, 'pay', store, { ...await paid('25.00'), evidence: [] }, 422);
    await act(c1, 'pay', store, await paid('25.00', b.id), 422);
    await act(c1, 'pay', store, { ...await paid('25.00'), date: '2026-01-01' }, 422);
    await act(c1, 'pay', store, { ...await paid('25.00'), receiptMissingReason: 'No receipt' }, 422);
    const mixed = await paid('25.00');
    await assert.rejects(db.documentLink.create({ data: { documentId: mixed.evidence[0]!.documentId, entityType: 'HR_PRIVATE', entityId: randomUUID(), linkedByUserId: store.user.id } }), /Unsupported Document Link entity type/);
    const beforeMixed = await detail(fund, store);
    const deniedDocView = await db.permission.findUniqueOrThrow({ where: { permissionCode: 'documents.document.view' } });
    await db.rolePermission.deleteMany({ where: { roleId: store.role.id, permissionId: deniedDocView.id } });
    await act(c1, 'pay', store, mixed, 422);
    await db.rolePermission.create({ data: { roleId: store.role.id, permissionId: deniedDocView.id } });
    assert.equal((await detail(fund, store)).balance, beforeMixed.balance);
    const firstPaid = await paid('25.00');
    c1 = await act(c1, 'pay', store, firstPaid);
    assert.deepEqual([c1.state, Number(c1.settledAmount), Number((await detail(fund, store)).balance)], ['PAID', 25, 75]);
    let c2 = await act(await act(await claim(fund, store, '70.00'), 'review', manager), 'approve', nancy);
    let c3 = await act(await act(await claim(fund, store, '60.00'), 'review', manager), 'approve', nancy);
    // One receipt pays one claim, through petty cash or reimbursement.
    const cash = async (documentId: string) => ({ amount: '70.00', date: today, recipientName: 'Synthetic', evidence: [{ kind: 'SIGNED_VOUCHER', documentId: await file() }, { kind: 'RECIPIENT_RECEIPT', documentId }] });
    await act(c2, 'pay', store, await cash(firstPaid.evidence[1]!.documentId), 'REIMBURSEMENT_RECEIPT_USED');
    const reimburse = async (receipt: string) => fetch(base + '/finance/projects/' + a.id + '/reimbursements', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'erp_session=' + store.issued.sessionToken, 'x-csrf-token': store.issued.csrfToken },
      body: JSON.stringify({ requestKey: key(), amount: '5.00', spentOn: today, description: 'Synthetic fuel', advanceReason: 'Cash only', evidence: [{ kind: 'RECEIPT', documentId: receipt }, { kind: 'PAYMENT_PROOF', documentId: await file() }] }) });
    const supporting = (documentId: string) => ({ projectId: a.id, evidence: [{ kind: 'SUPPORTING', documentId }] });
    const claimed = await file(), mine = ((await (await reimburse(claimed)).json()) as any).data;
    await act(c2, 'pay', store, await cash(claimed), 'REIMBURSEMENT_RECEIPT_USED');
    await ask(fund, store, 'EXPENSE', '5.00', supporting(claimed), 'REIMBURSEMENT_RECEIPT_USED');
    assert.equal((await fetch(base + '/finance/reimbursements/' + mine.id + '/cancel', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'erp_session=' + store.issued.sessionToken, 'x-csrf-token': store.issued.csrfToken },
      body: JSON.stringify({ requestKey: key(), expectedVersion: mine.version, reason: 'Paying from petty cash instead' }) })).status, 201);
    await act(await ask(fund, store, 'EXPENSE', '5.00', supporting(claimed)), 'cancel', store, { reason: 'Synthetic' });
    const contested = await file();
    const both = await Promise.all([reimburse(contested), raw('funds/' + fund.id + '/requests', store, { requestKey: key(), kind: 'EXPENSE', amount: '5.00', description: 'Synthetic race', ...supporting(contested) })]);
    assert.deepEqual(both.map(r => r.status).sort(), [201, 409]);
    if (both[1]!.status === 201) await act(((await both[1]!.json()) as any).data, 'cancel', store, { reason: 'Synthetic' });
    c2 = await act(c2, 'pay', store, { amount: '70.00', date: today, recipientName: 'Synthetic', receiptMissingReason: 'Street vendor gives none',
      evidence: [{ kind: 'SIGNED_VOUCHER', documentId: await file() }, { kind: 'EXPENSE_CERTIFICATE', documentId: await file() }] });
    await act(c3, 'pay', store, await paid('60.00'), 'PETTY_CASH_INSUFFICIENT');

    // A refused top-up releases its receipts; a received one keeps them.
    let refill = await ask(fund, store, 'TOP_UP', '95.00');
    assert.equal(refill.coveredExpenses.length, 2);
    await ask(fund, store, 'TOP_UP', '1.00', {}, 'PETTY_CASH_DUPLICATE');
    await act(refill, 'reject', store, { reason: 'x' }, 'PETTY_CASH_REJECT_DENIED');
    refill = await act(refill, 'reject', nancy, { reason: 'Fix the total' });
    assert.equal(refill.coveredExpenses.length, 0);
    refill = await act(await ask(fund, store, 'TOP_UP', '95.00'), 'approve', nancy);
    refill = await act(refill, 'receive', store, { date: today });
    const after = await detail(fund, store);
    assert.deepEqual([Number(after.balance), refill.coveredExpenses.length, after.receiptsAwaitingTopUp.count], [100, 2, 0]);
    // Two payments compete for the same cash: the fund can never go negative.
    let c4 = await act(await act(await claim(fund, store, '60.00'), 'review', manager), 'approve', nancy);
    const evidence = [await paid('60.00'), await paid('60.00')];
    const race = await Promise.all([c3, c4].map((row, i) => raw('requests/' + row.id + '/pay', store, { requestKey: key(), expectedVersion: row.version, ...evidence[i] })));
    assert.equal(race.filter(r => r.status === 201).length, 1);
    assert.equal(Number((await detail(fund, store)).balance), 40);

    // A lower limit blocks further top-ups but never rewrites cash already held.
    await act(await ask(fund, manager, 'LIMIT', '30.00'), 'approve', nancy);
    await ask(fund, store, 'TOP_UP', '1.00', {}, 'PETTY_CASH_LIMIT_EXCEEDED');

    // Central funds: the manager's own claim goes straight to the approver; only the main holder self-approves.
    await act(await ask(field, manager, 'LIMIT', '50.00'), 'approve', nancy);
    await act(await act(await ask(field, manager, 'TOP_UP', '50.00'), 'approve', nancy), 'receive', manager, { date: today });
    const ownBody = { requestKey: key(), kind: 'EXPENSE', amount: '20.00', description: 'Synthetic other project', projectId: b.id };
    const own = await call('funds/' + field.id + '/requests', manager, ownBody);
    assert.equal(own.needsReview, false);
    await act(own, 'review', deputy, {}, 'PROJECT_ACCESS_DENIED');
    await act(await act(own, 'approve', nancy), 'pay', manager, await paid('20.00', b.id));
    const shown = async (who: Actor) => (await detail(field, who)).requests.some((r: any) => r.id === own.id);
    assert.deepEqual([await shown(porn), await shown(nancy), await shown(manager)], [false, true, true]);
    await member(manager, b.id, false);
    await call('funds/' + field.id + '/requests', manager, ownBody, 'PROJECT_ACCESS_DENIED');
    assert.equal(await shown(manager), false);
    await member(manager, b.id, true);
    await act(await act(await claim(main, nancy, '40.00'), 'approve', nancy), 'pay', nancy, await paid('40.00'));
    assert.deepEqual([Number((await detail(main, porn)).balance), Number((await detail(field, porn)).balance)], [215, 30]);

    // Office costs without a project: main fund only, with their own private documents.
    await ask(field, manager, 'EXPENSE', '5.00', {}, 422);
    await ask(fund, store, 'EXPENSE', '5.00', {}, 422);
    let office = await ask(main, nancy, 'EXPENSE', '15.00');
    const send = async (row: { id: string }, who: Actor, expected: number, bytes = 'synthetic receipt') => {
      const form = new FormData();
      form.append('documentTypeId', type.id);
      form.append('file', new Blob([bytes], { type: 'application/pdf' }), 'office receipt.pdf');
      const response = await fetch(base + '/finance/petty-cash/requests/' + row.id + '/files', { method: 'POST', body: form,
        headers: { cookie: 'erp_session=' + who.issued.sessionToken, 'x-csrf-token': who.issued.csrfToken } });
      const result = await response.json() as any;
      assert.equal(response.status, expected, JSON.stringify(result).slice(0, 300));
      return result.data?.id as string;
    };
    await send(office, porn, 403);
    await send(own, nancy, 403);
    const voucher = await send(office, nancy, 201), receipt = await send(office, nancy, 201);
    office = await act(office, 'approve', nancy);
    const officePay = (documentId: string) => ({ amount: '15.00', date: today, recipientName: 'Synthetic office shop',
      evidence: [{ kind: 'SIGNED_VOUCHER', documentId: voucher }, { kind: 'RECIPIENT_RECEIPT', documentId }] });
    await act(office, 'pay', nancy, officePay(await file()), 422);
    await act(office, 'pay', nancy, officePay(receipt));
    assert.equal(Number((await detail(main, nancy)).balance), 200);
    await send(office, nancy, 409);
    const download = (who: Actor, request: { id: string }, id: string) => raw('requests/' + request.id + '/files/' + id + '/download', who);
    const bytes = await download(nancy, office, receipt);
    assert.deepEqual([bytes.status, await bytes.text()], [200, 'synthetic receipt']);
    assert.equal((await download(storeNoDocuments, office, receipt)).status, 403);
    assert.equal((await download(store, office, receipt)).status, 404);
    assert.equal((await download(nancy, own, receipt)).status, 404);
    assert.equal(await db.documentLink.count({ where: { documentId: receipt } }), 0);
    await assert.rejects(db.pettyCashFile.delete({ where: { documentId: receipt } }), /PETTY_CASH_HISTORY_IMMUTABLE/);
    await assert.rejects(db.pettyCashFile.create({ data: { documentId: await file(), companyId: company.id, requestId: office.id } }), /PETTY_CASH_FILE_INVALID/);
    const dropped = await claim(main, nancy, '5.00');
    assert.equal((await act(dropped, 'cancel', nancy, { reason: 'Not needed' })).state, 'CANCELLED');
    // Elsewhere an approver who also holds the fund cannot approve their own request.
    const siteB = await call('funds', nancy, { requestKey: key(), kind: 'SITE', projectId: b.id, custodianUserId: nancy.user.id });
    await act(await ask(siteB, manager, 'LIMIT', '10.00'), 'approve', nancy);
    await act(await ask(siteB, nancy, 'TOP_UP', '10.00'), 'approve', nancy, {}, 'PETTY_CASH_SELF_APPROVAL');

    // Two funds asking for the main fund's last cash cannot both receive it.
    await act(await ask(field, manager, 'LIMIT', '230.00'), 'approve', nancy);
    const last = await act(await ask(field, manager, 'TOP_UP', '200.00'), 'approve', nancy), small = await act(await claim(main, nancy, '10.00'), 'approve', nancy);
    const smallPaid = await paid('10.00');
    const rivals = await Promise.all([raw('requests/' + last.id + '/receive', manager, { requestKey: key(), expectedVersion: last.version, date: today }),
      raw('requests/' + small.id + '/pay', nancy, { requestKey: key(), expectedVersion: small.version, ...smallPaid })]);
    assert.equal(rivals.filter(r => r.status === 201).length, 1);
    const covers = async (who: Actor) => (await detail(field, who)).requests.find((r: any) => r.id === last.id).coveredExpenses.some((e: any) => e.id === own.id);
    assert.deepEqual([await covers(porn), await covers(nancy)], [false, true]);

    // Unused cash goes back only when the main fund's holder confirms it; both balances move together.
    const held = async (row: { id: string }) => Number((await db.pettyCashFund.findUniqueOrThrow({ where: { id: row.id } })).balance);
    const mainBefore = await held(main);
    await ask(fund, store, 'RETURN', '40.01', {}, 'PETTY_CASH_INSUFFICIENT'); await ask(fund, manager, 'RETURN', '1.00', {}, 'PETTY_CASH_REQUESTER_INVALID');
    let back = await ask(fund, store, 'RETURN', '40.00');
    await ask(fund, store, 'RETURN', '1.00', {}, 'PETTY_CASH_DUPLICATE');
    await act(back, 'approve', nancy, {}, 'PETTY_CASH_STALE'); await act(back, 'receive', store, { date: today }, 'PETTY_CASH_SELF_APPROVAL'); await act(back, 'receive', manager, { date: today }, 'PETTY_CASH_CUSTODIAN_ONLY');
    await act(back, 'receive', nancy, { date: '2026-01-01' }, 422);
    await assert.rejects(db.pettyCashRequest.update({ where: { id: back.id }, data: { state: 'RECEIVED', version: 2, settledAmount: '40.00', settledOn: new Date(today), approvedByUserId: manager.user.id, approvedAt: new Date() } }), /PETTY_CASH_TRANSITION_INVALID/);
    await assert.rejects(db.pettyCashRequest.update({ where: { id: back.id }, data: { state: 'RECEIVED', version: 2, settledAmount: '40.00', settledOn: new Date(today), approvedByUserId: nancy.user.id, approvedAt: new Date() } }), /PETTY_CASH_INCOMPLETE/);
    const confirm = { requestKey: key(), expectedVersion: back.version, date: today };
    back = await call('requests/' + back.id + '/receive', nancy, confirm); await call('requests/' + back.id + '/receive', nancy, confirm);
    assert.deepEqual([back.state, back.approvedBy.id, await held(fund), await held(main)], ['RECEIVED', nancy.user.id, 0, mainBefore + 40]);

    // An empty fund with nothing open gets a new holder from the approver.
    const change = async (extra = {}) => ({ requestKey: key(), expectedVersion: (await db.pettyCashFund.findUniqueOrThrow({ where: { id: fund.id } })).version, custodianUserId: deputy.user.id, reason: 'Store keeper moved site', ...extra });
    await call('funds/' + fund.id + '/custodian', manager, await change(), 403); await call('funds/' + fund.id + '/custodian', nancy, await change(), 'PETTY_CASH_HANDOVER_OPEN');
    for (const row of (await detail(fund, store)).requests.filter((r: any) => r.state === 'APPROVED' && r.kind !== 'LIMIT')) await act(row, 'cancel', store, { reason: 'Fund closing' });
    await call('funds/' + fund.id + '/custodian', nancy, await change({ custodianUserId: otherStore.user.id }), 422); await call('funds/' + fund.id + '/custodian', nancy, await change({ custodianUserId: store.user.id }), 422); await call('funds/' + fund.id + '/custodian', nancy, await change({ expectedVersion: 1 }), 'PETTY_CASH_STALE');
    await call('funds/' + main.id + '/custodian', nancy, await change({ expectedVersion: (await db.pettyCashFund.findUniqueOrThrow({ where: { id: main.id } })).version }), 'PETTY_CASH_HANDOVER_CASH');
    await assert.rejects(db.pettyCashFund.update({ where: { id: main.id }, data: { version: { increment: 1 }, custodianUserId: manager.user.id } }), /PETTY_CASH_HANDOVER_INVALID/);
    await assert.rejects(db.pettyCashFund.update({ where: { id: fund.id }, data: { version: { increment: 1 }, custodianUserId: manager.user.id } }), /PETTY_CASH_INCOMPLETE/);
    // Temporary cover that has ended can no longer hold the site's cash.
    const cover = { where: { projectId: a.id, employee: { user: { is: { id: deputy.user.id } } } } };
    await db.projectMember.updateMany({ ...cover, data: { endDate: new Date('2026-01-31') } });
    await call('funds/' + fund.id + '/custodian', nancy, await change(), 422);
    assert.equal((await call('custodians?projectId=' + a.id, nancy)).custodians.some((x: any) => x.id === deputy.user.id), false);
    await db.projectMember.updateMany({ ...cover, data: { endDate: null } });
    const swap = await change(), moved = await call('funds/' + fund.id + '/custodian', nancy, swap); await call('funds/' + fund.id + '/custodian', nancy, swap);
    const holder = await detail(fund, nancy);
    assert.deepEqual([moved.custodian.id, holder.handovers.length, holder.handovers[0].evidence[0].toUserId, holder.holdsMainFund], [deputy.user.id, 1, deputy.user.id, true]);
    await ask(fund, store, 'TOP_UP', '1.00', {}, 'PETTY_CASH_REQUESTER_INVALID');

    // The ledger reproduces every balance, and direct writes cannot change it.
    for (const row of await db.pettyCashFund.findMany({ where: { companyId: company.id } })) {
      const sum = await db.pettyCashEvent.aggregate({ where: { fundId: row.id }, _sum: { cashDelta: true }, _count: true });
      assert.deepEqual([sum._sum.cashDelta!.toFixed(2), sum._count], [row.balance.toFixed(2), row.version]);
    }
    const now = await db.pettyCashFund.findUniqueOrThrow({ where: { id: main.id } }), where = { id: main.id }, version = now.version + 1;
    await assert.rejects(db.pettyCashFund.update({ where, data: { version, balance: now.balance.plus(2) } }), /PETTY_CASH_INCOMPLETE/);
    await assert.rejects(db.pettyCashFund.update({ where, data: { version, limitAmount: '900.00' } }), /PETTY_CASH_INCOMPLETE/);
    await assert.rejects(db.pettyCashFund.update({ where, data: { version, balance: '500.01' } }), /PETTY_CASH_LIMIT_EXCEEDED/);
    await assert.rejects(db.pettyCashFund.delete({ where }), /PETTY_CASH_HISTORY_IMMUTABLE/);
    await assert.rejects(db.pettyCashEvent.updateMany({ where: { fundId: main.id }, data: { note: 'x' } }), /PETTY_CASH_HISTORY_IMMUTABLE/);
    await assert.rejects(db.pettyCashRequest.update({ where: { id: c2.id }, data: { settledAmount: '1.00' } }), /PETTY_CASH_TRANSITION_INVALID/);
    await assert.rejects(db.pettyCashRequest.update({ where: { id: c2.id }, data: { topUpId: null } }), /PETTY_CASH_TRANSITION_INVALID/);
    const forged = { companyId: company.id, fundId: main.id, actorUserId: nancy.user.id, requestKey: key(), bodyDigest: 'a'.repeat(64), evidence: [] };
    await assert.rejects(db.$transaction([db.pettyCashFund.update({ where, data: { version, balance: now.balance.plus(1) } }),
      db.pettyCashEvent.create({ data: { ...forged, fundVersion: version, action: 'OPEN', state: 'OPEN', cashDelta: '1.00', balanceAfter: now.balance.plus(1) } })]), /PETTY_CASH_INCOMPLETE/);
    assert.equal(await othersHolding(), heldBefore);
    // Surplus main-fund cash goes into the bank; the emptied main fund can then change holder.
    const surplus = (await db.pettyCashFund.findUniqueOrThrow({ where: { id: main.id } })).balance.toFixed(2);
    let banked = await ask(main, nancy, 'RETURN', surplus);
    await call('requests/' + banked.id + '/receive', manager, { requestKey: key(), expectedVersion: banked.version, date: '2099-01-01' }, 422);
    await call('requests/' + banked.id + '/receive', manager, { requestKey: key(), expectedVersion: banked.version, date: today }, 'PETTY_CASH_NOT_FOUND');
    banked = await call('requests/' + banked.id + '/receive', nancy, { requestKey: key(), expectedVersion: banked.version, date: today, note: 'Deposit slip 1' });
    assert.deepEqual([banked.state, (await db.pettyCashFund.findUniqueOrThrow({ where: { id: main.id } })).balance.toFixed(2)], ['RECEIVED', '0.00']);

    // The bank statement shows cash drawn for the main fund and surplus cash paid in; other funds never touch the bank.
    const { roleId } = await db.userRole.findFirstOrThrow({ where: { userId: nancy.user.id } }), bankCodes = ['finance.bank_reconciliation.view', 'finance.bank_reconciliation.prepare', 'finance.payment.view', 'projects.access_all'], owned = await db.rolePermission.findMany({ where: { roleId }, select: { permission: { select: { permissionCode: true } } } });
    await db.rolePermission.createMany({ data: (await db.permission.findMany({ where: { permissionCode: { in: bankCodes.filter(c => !owned.some(h => h.permission.permissionCode === c)) } } })).map(row => ({ roleId, permissionId: row.id })) });
    const bank = async (path: string, body: unknown, status = 201) => { const response = await fetch(base + '/finance/bank-reconciliations' + path, { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'erp_session=' + nancy.issued.sessionToken, 'x-csrf-token': nancy.issued.csrfToken }, body: JSON.stringify(body) }), result = await response.json() as any; assert.equal(response.status, status, JSON.stringify(result).slice(0, 300)); return result.data ?? result; };
    let month = await bank('', { requestKey: key(), bankName: 'Synthetic Bank', accountNumber: '1234567890', month: today.slice(0, 7), openingBalance: '0.00', closingBalance: '0.00' });
    const drawn = await db.pettyCashRequest.findMany({ where: { companyId: company.id, fundId: main.id, kind: 'TOP_UP', state: 'RECEIVED' } }), items = month.payments.map((x: any) => [x.supplier.supplierName, x.paymentDirection, Number(x.amount)]);
    assert.deepEqual(items.sort(), [...drawn.map(x => ['Cash for the main fund', 'OUTBOUND', Number(x.settledAmount)]), ['Surplus paid into the bank', 'INBOUND', Number(surplus)]].sort());
    const entry = (x: any, direction = x.paymentDirection) => ({ date: today, direction, amount: Number(x.amount).toFixed(2), reference: null, description: null, explanation: null, paymentIds: [x.id] }), net = month.payments.reduce((sum: number, x: any) => sum + (x.paymentDirection === 'INBOUND' ? 1 : -1) * Math.round(Number(x.amount) * 100), 0) / 100;
    const statement = (lines: unknown[]) => ({ requestKey: key(), expectedVersion: month.version, openingBalance: '0.00', closingBalance: net.toFixed(2), lines }), slip = month.payments.find((x: any) => x.paymentDirection === 'INBOUND');
    await bank('/' + month.id + '/save', statement([entry(slip, 'OUTBOUND')]), 422);
    month = await bank('/' + month.id + '/save', statement(month.payments.map((x: any) => entry(x))));
    assert.deepEqual([month.unresolvedLines, Number(month.difference), month.payments], [[], 0, []]);
    // The database accepts the balanced month at commit.
    await db.$transaction(async tx => {
      await tx.bankReconciliationEvent.create({ data: { companyId: company.id, reconciliationId: month.id, version: month.version + 1, actorUserId: nancy.user.id, requestKey: key(), bodyDigest: 'x', action: 'SUBMIT', state: 'SUBMITTED', snapshot: {} } });
      await tx.bankReconciliation.update({ where: { id: month.id }, data: { state: 'SUBMITTED', version: month.version + 1 } });
    });
    await assert.rejects(db.bankStatementCash.deleteMany({ where: { reconciliationId: month.id } }), /BANK_STATEMENT_LOCKED/);
    // F6-06: a claim paper cannot be given a Project link afterwards.
    const privatePaper = await db.pettyCashFile.findFirstOrThrow({ where: { companyId: company.id }, include: { document: { select: { uploadedByUserId: true } } } });
    await assert.rejects(db.documentLink.create({ data: { documentId: privatePaper.documentId, entityType: 'PROJECT', entityId: a.id, linkedByUserId: privatePaper.document.uploadedByUserId } }), /PRIVATE_FILE_NOT_LINKABLE/);
    console.log('PETTY_CASH_NATIVE_PASS');
  } finally { await app.close(); }
});
