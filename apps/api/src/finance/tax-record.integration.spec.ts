import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { NestFactory } from '@nestjs/core';
import { Prisma } from '@prisma/client';

import { AppModule } from '../app.module';
import { SessionService } from '../auth/session.service';
import { PrismaService } from '../prisma/prisma.service';
import { ClientInvoiceService } from './client-invoice.service';
import { FinanceService } from './finance.service';
import { PaymentService } from './payment.service';

test('ACC01.3 tax papers are kept once, add up to their source, and give one report per month', async () => {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl(), db = app.get(PrismaService), sessions = app.get(SessionService);
    const finance = app.get(FinanceService), payments = app.get(PaymentService), clients = app.get(ClientInvoiceService), tag = randomUUID().slice(0, 8).toUpperCase();
    const company = await db.company.create({ data: { companyCode: 'TAX' + tag, companyName: 'Synthetic tax company' } });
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
    const pay = 'finance.payment.', bills = 'finance.supplier_invoice.';
    const sales = 'finance.client_invoice.';
    const porn = await actor('ACCOUNTING', [pay + 'view', pay + 'create', pay + 'edit', pay + 'submit', pay + 'cancel', bills + 'view', bills + 'create', bills + 'edit', bills + 'submit', sales + 'view', sales + 'edit', sales + 'create', sales + 'submit', 'documents.document.view'], a.id);
    const nancy = await actor('APPROVER', [pay + 'view', pay + 'approve', pay + 'cancel', bills + 'view', bills + 'approve', sales + 'view', sales + 'approve'], a.id);
    const outsider = await actor('OUTSIDER', [pay + 'view', pay + 'submit', bills + 'view', bills + 'edit'], b.id), nobody = await actor('NOBODY', ['finance.ap.view'], a.id);
    type Actor = typeof porn;
    const call = async (path: string, who: Actor | null, body?: unknown, status = body === undefined ? 200 : 201, headers = {}) => {
      const response = await fetch(base + '/finance/' + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json',
        ...(who ? { cookie: 'erp_session=' + who.issued.sessionToken, 'x-csrf-token': who.issued.csrfToken } : {}), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const result = await response.json() as any;
      assert.equal(response.status, status, path + ' ' + JSON.stringify(result).slice(0, 400));
      return result.data ?? result;
    };
    const workflow = async (entityType: string) => {
      const row = await db.approvalWorkflow.create({ data: { companyId: company.id, workflowCode: 'SYN_' + entityType, workflowName: entityType, entityType } });
      const step = await db.approvalStep.create({ data: { approvalWorkflowId: row.id, stepNo: 1, stepName: 'Synthetic', requiredApprovals: 1 } });
      await db.approvalStepRole.create({ data: { approvalStepId: step.id, roleId: nancy.role.id } });
      return row.workflowCode;
    };
    const invoiceFlow = await workflow('SUPPLIER_INVOICE'), paymentFlow = await workflow('PAYMENT');
    const supplier = await db.supplier.create({ data: { companyId: company.id, supplierCode: 'S' + tag, supplierName: 'Synthetic Payee' } });
    const draft = async (amount: string) => (await finance.createInvoice({ auth: porn.auth }, a.id, { supplierId: supplier.id, supplierReference: randomUUID(), invoiceDate: new Date('2026-01-02'),
      createKey: randomUUID(), lines: [{ description: 'Synthetic', amount: new Prisma.Decimal(amount) }] })).id;
    const submit = (id: string) => finance.submit({ auth: porn.auth }, id, invoiceFlow, randomUUID()), approve = (id: string) => finance.approve({ auth: nancy.auth }, id, randomUUID(), 'Synthetic');
    const bill = async (amount: string) => { const id = await draft(amount); await submit(id); await approve(id); return id; };
    const type = await db.documentType.create({ data: { companyId: company.id, documentTypeCode: 'D' + tag, documentTypeName: 'Synthetic evidence' } });
    const file = async (entity: string, id: string, extra = {}) => (await db.document.create({ data: { companyId: company.id, documentTypeId: type.id, fileName: 'paper.pdf', storageProvider: 'LOCAL', storageKey: randomUUID(), mimeType: 'application/pdf', fileSizeBytes: 1,
      uploadedByUserId: porn.user.id, checksum: randomUUID().replaceAll('-', '').repeat(2), links: { create: [['PROJECT', a.id], [entity, id]].map(([entityType, entityId]) => ({ entityType: entityType!, entityId: entityId!, linkedByUserId: porn.user.id })) }, ...extra } })).id;
    const paid = async (target: string, amount: string) => { const row = await payments.createAllocated({ auth: porn.auth }, a.id, { direction: 'OUTBOUND', supplierId: supplier.id, paymentDate: new Date('2026-01-20'),
      amount: new Prisma.Decimal(amount), paymentMethod: 'Bank transfer', createKey: randomUUID() }, { targetType: 'SUPPLIER_INVOICE', targetId: target });
      await payments.submit({ auth: porn.auth }, row.id, paymentFlow, randomUUID()); await payments.approve({ auth: nancy.auth }, row.id, randomUUID(), 'Synthetic'); return row.id; };
    const send = (kind: string, id: string, action: string, who: Actor | null, expectedVersion: number, extra: object, status?: number) => call('tax-records/' + kind + '/' + id + '/' + action, who, { requestKey: randomUUID(), expectedVersion, ...extra }, status);
    const read = (kind: string, id: string, who: Actor = porn, status?: number) => call('tax-records/' + kind + '/' + id, who, undefined, status);
    const report = async (month: string, who: Actor = porn, parts = ['input-vat', 'output-vat', 'withholding']) => { const all = await Promise.all(parts.map(part => call('tax-report/' + part + '?month=' + month, who))), sections = all.flatMap(row => row.sections);
      return { allProjects: all.every(row => row.allProjects), sections, of: (kind: string) => sections.find((row: any) => row.kind === kind) }; };
    const vat = async (entity: string, id: string, number: string) => ({ applies: true, documentNumber: number, documentDate: '2026-01-02', reportMonth: '2026-01', base: '1000.00', tax: '70.00', untaxed: '0', evidence: [{ kind: 'TAX_INVOICE', documentId: await file(entity, id) }] });

    // Input VAT: approved bills only, by the right people, adding up exactly, with a paper attached to that bill.
    const pending = await draft('1070.00'), one = await bill('1070.00'), two = await bill('1070.00'), three = await bill('50.00');
    const paper = await vat('SUPPLIER_INVOICE', one, 'IV-1');
    await send('input-vat', pending, 'record', porn, 0, await vat('SUPPLIER_INVOICE', pending, 'IV-0'), 409);
    await send('input-vat', one, 'record', null, 0, paper, 401); await send('input-vat', one, 'record', nancy, 0, paper, 403); await send('input-vat', one, 'record', outsider, 0, paper, 403); await read('input-vat', one, outsider, 403); await read('input-vat', one, nobody, 403);
    await send('input-vat', randomUUID(), 'record', porn, 0, paper, 404); await send('income', one, 'record', porn, 0, paper, 404); await send('input-vat', one, 'erase', porn, 0, paper, 404); await call('tax-report/input-vat?month=2026-13', porn, undefined, 422); for (const part of ['input-vat', 'output-vat', 'withholding']) await call('tax-report/' + part + '?month=2026-01', nobody, undefined, 403);
    for (const wrong of [{ base: '1000.01' }, { evidence: [] }, { reportMonth: '2025-12' }, { evidence: [{ kind: 'TAX_INVOICE', documentId: await file('SUPPLIER_INVOICE', two) }] }, { evidence: [{ kind: 'TAX_INVOICE', documentId: await file('SUPPLIER_INVOICE', one, { isActive: false }) }] }])
      await send('input-vat', one, 'record', porn, 0, { ...paper, ...wrong }, 422);
    assert.deepEqual((await report('2026-01')).of('input-vat').missing.map((row: any) => row.id).sort(), [one, two, three].sort());
    const body = { requestKey: randomUUID(), expectedVersion: 0, ...paper }, path = 'tax-records/input-vat/' + one + '/record';
    assert.deepEqual([(await call(path, porn, body)).version, (await call(path, porn, body)).version], [1, 1]); assert.equal((await call(path, porn, { ...body, documentNumber: 'IV-9' }, 409)).code, 'IDEMPOTENCY_KEY_REUSED');
    await send('input-vat', one, 'record', porn, 1, paper, 409);
    // A bill without VAT is decided once and leaves the to-do list; the same tax invoice twice is pointed out.
    await send('input-vat', three, 'record', porn, 0, { applies: false }, 422); await send('input-vat', three, 'record', porn, 0, { applies: false, note: 'Seller is not registered' });
    await send('input-vat', two, 'record', porn, 0, await vat('SUPPLIER_INVOICE', two, 'iv-1'));
    let input = (await report('2026-01')).of('input-vat');
    assert.deepEqual([input.totals, input.missingCount, input.rows.map((row: any) => row.repeated)], [{ count: 2, base: '2000.00', tax: '140.00', untaxed: '0.00' }, 0, [true, true]]);
    // A correction moves it to another month and keeps the first figures; removing it brings it back to the list.
    await send('input-vat', two, 'correct', porn, 1, { ...await vat('SUPPLIER_INVOICE', two, 'IV-2'), reportMonth: '2026-02' }, 422);
    const fixed = await send('input-vat', two, 'correct', porn, 1, { ...await vat('SUPPLIER_INVOICE', two, 'IV-2'), base: '900', tax: '63', untaxed: '107', reportMonth: '2026-02', note: 'Wrong number' });
    assert.deepEqual([fixed.version, fixed.events[0].details.documentNumber, fixed.details.documentNumber, (await report('2026-02')).of('input-vat').totals], [2, 'iv-1', 'IV-2', { count: 1, base: '900.00', tax: '63.00', untaxed: '107.00' }]);
    input = (await report('2026-01')).of('input-vat'); assert.deepEqual([input.totals.count, input.rows[0].repeated, input.missingCount], [1, false, 0]);
    await send('input-vat', two, 'remove', porn, 2, {}, 422); await send('input-vat', two, 'remove', porn, 2, { note: 'Sent back to the seller' });
    assert.deepEqual([(await report('2026-02')).of('input-vat').totals.count, (await report('2026-01')).of('input-vat').missing.map((row: any) => row.id), (await read('input-vat', two)).actions], [0, [two], ['record']]);

    // Withholding: our certificate numbers are used once, even when two people save together.
    const first = await paid(one, '535.00'), second = await paid(one, '535.00'), line = { incomeType: 'Services', base: '500.00', tax: '15.00' };
    const slip = { applies: true, documentNumber: 'WT-1', documentDate: '2026-01-20', reportMonth: '2026-01', form: 'PND53', lines: [line], evidence: [] };
    await send('wht-paid', first, 'record', porn, 0, { ...slip, form: 'PND1' }, 422); await send('wht-paid', first, 'record', porn, 0, { ...slip, lines: [{ ...line, base: '551.00' }] }, 422); await read('wht-received', first, porn, 404);
    const race = await Promise.all([first, second].map(id => fetch(base + '/finance/tax-records/wht-paid/' + id + '/record', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'erp_session=' + porn.issued.sessionToken, 'x-csrf-token': porn.issued.csrfToken }, body: JSON.stringify({ requestKey: randomUUID(), expectedVersion: 0, ...slip }) })));
    assert.deepEqual(race.map(x => x.status).sort(), [201, 409]);
    const [winner, loser] = race[0]!.status === 201 ? [first, second] : [second, first];
    assert.equal((await send('wht-paid', loser, 'record', porn, 0, slip, 409)).code, 'TAX_CERTIFICATE_NUMBER_USED');
    await send('wht-paid', loser, 'record', porn, 0, { ...slip, documentNumber: 'WT-2', lines: [line, { ...line, incomeType: 'Rent', base: '20', tax: '1' }] });
    assert.deepEqual((await report('2026-01')).of('wht-paid').totals, { count: 2, base: '1020.00', tax: '31.00', untaxed: null });
    // A cancelled payment stays visible but no longer counts, and its record can only be taken out.
    await payments.cancel({ auth: nancy.auth }, loser, randomUUID(), 'Synthetic');
    const wht = (await report('2026-01')).of('wht-paid');
    assert.deepEqual([wht.totals.count, wht.totals.tax, wht.rows.filter((row: any) => row.cancelled).map((row: any) => row.id), (await read('wht-paid', loser)).actions], [1, '15.00', [loser], ['remove']]);
    await db.systemSetting.create({ data: { companyId: company.id, settingKey: 'finance.company_tax_identity', settingValue: { taxId: '0000000000000', address: 'Synthetic address' } } });
    assert.deepEqual((await read('wht-paid', winner)).company, { name: 'Synthetic tax company', taxId: '0000000000000', address: 'Synthetic address' });
    // Printed vouchers take their heading from the signed-in Company, and name only a Project the person may open.
    assert.deepEqual(await call('document-heading?projectId=' + a.id, porn), { company: { name: 'Synthetic tax company', taxId: '0000000000000', address: 'Synthetic address' }, project: { projectCode: a.projectCode, projectName: a.projectName } });
    assert.equal((await call('document-heading', outsider)).project, null);
    await call('document-heading?projectId=' + a.id, outsider, undefined, 403); await call('document-heading?projectId=x', porn, undefined, 422); await call('document-heading', null, undefined, 401);
    // Any one voucher screen is enough; another finance permission is not.
    for (const code of ['payment', 'petty_cash', 'reimbursement']) {
      const permissionCode = 'finance.' + code + '.view';
      const printer = await actor('PRINT_' + code.toUpperCase(), [permissionCode], a.id);
      const heading = await call('document-heading', printer);
      assert.equal(heading.company.taxId, '0000000000000');
      assert.deepEqual(heading, { company: { name: 'Synthetic tax company', taxId: '0000000000000', address: 'Synthetic address' }, project: null });
      assert.deepEqual(await call('document-heading?projectId=' + a.id, printer), { company: heading.company, project: { projectCode: a.projectCode, projectName: a.projectName } });
      await call('document-heading?projectId=' + b.id, printer, undefined, 403);
      const response = await fetch(base + '/finance/document-heading', { headers: { cookie: 'erp_session=' + printer.issued.sessionToken } });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      assert.deepEqual((await response.json() as any).data, heading);
      assert.equal((await db.rolePermission.deleteMany({ where: { roleId: printer.role.id, permission: { permissionCode } } })).count, 1);
      await call('document-heading', printer, undefined, 403);
      await call('document-heading?projectId=' + a.id, printer, undefined, 403);
    }
    const allProjectsOnly = await actor('ALL_PROJECTS_ONLY', ['projects.access_all'], a.id);
    await call('document-heading', allProjectsOnly, undefined, 403);
    await call('document-heading?projectId=' + a.id, allProjectsOnly, undefined, 403);
    await call('document-heading', nobody, undefined, 403); await call('document-heading?projectId=' + a.id, nobody, undefined, 403);

    // Customer side: output VAT on an issued invoice, and tax the customer withheld needs the certificate.
    const sale = await clients.create({ auth: porn.auth }, a.id, { customerId: a.customerId!, invoiceDate: new Date('2026-01-10'), createKey: randomUUID(), lines: [{ description: 'Synthetic', amount: new Prisma.Decimal('1070.00') }] } as never);
    await send('output-vat', sale.id, 'record', porn, 0, await vat('CLIENT_INVOICE', sale.id, 'CI-1'), 409);
    await clients.submit({ auth: porn.auth }, sale.id, await workflow('CLIENT_INVOICE'), randomUUID()); await clients.approve({ auth: nancy.auth }, sale.id, randomUUID(), 'Synthetic');
    await send('output-vat', sale.id, 'record', porn, 0, await vat('CLIENT_INVOICE', sale.id, 'CI-1')); await read('output-vat', sale.id, outsider, 403);
    assert.equal((await report('2026-01')).of('output-vat').totals.tax, '70.00'); await call('tax-report/output-vat?month=2026-01', outsider, undefined, 403);
    const receipt = await payments.create({ auth: porn.auth }, a.id, { direction: 'INBOUND', customerId: a.customerId!, paymentDate: new Date('2026-01-25'), amount: new Prisma.Decimal('1040.00'), paymentMethod: 'Bank transfer', createKey: randomUUID() });
    await payments.submit({ auth: porn.auth }, receipt.id, paymentFlow, randomUUID()); await payments.approve({ auth: nancy.auth }, receipt.id, randomUUID(), 'Synthetic');
    const theirs = { applies: true, documentNumber: 'C-9', documentDate: '2026-01-25', reportMonth: '2026-01', lines: [{ ...line, base: '1000', tax: '30' }] };
    await send('wht-received', receipt.id, 'record', porn, 0, { ...theirs, evidence: [] }, 422); await send('wht-received', receipt.id, 'record', porn, 0, { ...theirs, evidence: [{ kind: 'WHT_CERTIFICATE', documentId: await file('PAYMENT', receipt.id) }] });
    // Someone from another project sees neither these figures nor the to-do list, and is told that projects are missing.
    const elsewhere = await report('2026-01', outsider, ['input-vat', 'withholding']);
    assert.deepEqual([elsewhere.allProjects, elsewhere.sections.every((row: any) => row.totals.count === 0 && row.missingCount === 0)], [false, true]);
    // F7-04: a certificate number stays with the payment that once carried it, also after removal or a change.
    const usedNumber = async (id: string, action: string, version: number, number: string) => assert.equal((await send('wht-paid', id, action, porn, version, { ...slip, documentNumber: number, note: 'Synthetic' }, 409)).code, 'TAX_CERTIFICATE_NUMBER_USED');
    await send('wht-paid', loser, 'remove', porn, 1, { note: 'Cancelled payment' });
    await usedNumber(winner, 'correct', 1, 'wt-2');
    await send('wht-paid', winner, 'correct', porn, 1, { ...slip, documentNumber: 'WT-3', note: 'Changed number' });
    const later = await bill('1070.00'), third = await paid(later, '535.00'), fourth = await paid(later, '535.00');
    await usedNumber(third, 'record', 0, 'Wt-1');
    const old = await Promise.all([third, fourth].map(id => fetch(base + '/finance/tax-records/wht-paid/' + id + '/record', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'erp_session=' + porn.issued.sessionToken, 'x-csrf-token': porn.issued.csrfToken }, body: JSON.stringify({ requestKey: randomUUID(), expectedVersion: 0, ...slip, documentNumber: 'WT-2' }) })));
    assert.deepEqual(old.map(row => row.status), [409, 409]);
    // The payment that carried a number may take it back.
    assert.equal((await send('wht-paid', winner, 'correct', porn, 2, { ...slip, note: 'Back to the first number' })).details.documentNumber, 'WT-1');

    // F7-03: papers are chosen and read back only by someone who may open them.
    const rights = [pay + 'view', pay + 'submit', bills + 'view', bills + 'edit'];
    const blind = await actor('NODOCS', rights, a.id), revoked = await actor('REVOKED', [...rights, 'documents.document.view'], a.id);
    const four = await bill('1070.00'), five = await bill('1070.00'), secret = await file('SUPPLIER_INVOICE', four, { fileName: 'synthetic-private-paper.pdf' });
    const held = { ...await vat('SUPPLIER_INVOICE', five, 'IV-4'), evidence: [{ kind: 'TAX_INVOICE', documentId: secret }] };
    const chosen = (documentId: string) => ({ ...held, evidence: [{ kind: 'TAX_INVOICE', documentId }] });
    const noTrace = (row: unknown, ...ids: string[]) => { const text = JSON.stringify(row); for (const id of [...ids, 'synthetic-private-paper']) assert.ok(!text.includes(id), id); };
    noTrace(await send('input-vat', four, 'record', blind, 0, chosen(secret), 403), secret);
    const request = { requestKey: randomUUID(), expectedVersion: 0, ...chosen(secret) }, address = 'tax-records/input-vat/' + four + '/record';
    assert.deepEqual((await call(address, revoked, request)).events[0].evidence.map((row: any) => row.documentId), [secret]);
    noTrace(await read('input-vat', four, blind), secret);
    await send('input-vat', four, 'correct', blind, 1, { applies: false, note: 'Synthetic' }, 403);
    await db.rolePermission.deleteMany({ where: { roleId: revoked.role.id, permission: { permissionCode: 'documents.document.view' } } });
    noTrace(await call(address, revoked, request), secret); noTrace(await read('input-vat', four, revoked), secret);
    assert.equal((await read('input-vat', four)).events[0].evidence[0].fileName, 'synthetic-private-paper.pdf');
    // Every source a paper is linked to has to allow it: private staff files, another record type, another project, another Company.
    const linked = async (entityType: string, entityId: string) => { const id = await file('SUPPLIER_INVOICE', five); await db.documentLink.create({ data: { documentId: id, entityType, entityId, linkedByUserId: porn.user.id } }); return id; };
    const boq = await db.boq.create({ data: { companyId: company.id, projectId: a.id } });
    await send('input-vat', five, 'record', porn, 0, chosen(await linked('BOQ', boq.id)), 422);
    await send('input-vat', five, 'record', porn, 0, chosen(await linked('PROJECT', b.id)), 422);
    const clerk = await actor('BILLSONLY', [bills + 'view', bills + 'edit', 'documents.document.view'], a.id);
    await send('input-vat', five, 'record', clerk, 0, chosen(await linked('PAYMENT', third)), 422);
    const foreign = await db.company.create({ data: { companyCode: 'FOR' + tag, companyName: 'Other company' } });
    const foreignCustomer = await db.customer.create({ data: { companyId: foreign.id, customerCode: 'FOR' + tag, customerName: 'Foreign customer' } });
    const foreignProject = await db.project.create({ data: { companyId: foreign.id, customerId: foreignCustomer.id, projectCode: 'FOR' + tag, projectName: 'Foreign project', contractValue: '1000.00', plannedStartDate: new Date('2026-01-01'), plannedCompletionDate: new Date('2026-12-31') } });
    await db.systemSetting.create({ data: { companyId: foreign.id, settingKey: 'finance.company_tax_identity', settingValue: { taxId: '9999999999999', address: 'Foreign address' } } });
    const foreignHeading = await call('document-heading?projectId=' + foreignProject.id, porn, undefined, 404);
    assert.equal(foreignHeading.code, 'PROJECT_NOT_FOUND');
    assert.ok(!JSON.stringify(foreignHeading).includes('Foreign project'));
    assert.deepEqual(await call('document-heading?companyId=' + foreign.id, porn), { company: { name: 'Synthetic tax company', taxId: '0000000000000', address: 'Synthetic address' }, project: null });
    const theirPaper = await db.document.create({ data: { companyId: foreign.id, documentTypeId: type.id, fileName: 'paper.pdf', storageProvider: 'LOCAL', storageKey: randomUUID(), mimeType: 'application/pdf', fileSizeBytes: 1, uploadedByUserId: porn.user.id, checksum: '0'.repeat(64) } });
    await send('input-vat', five, 'record', porn, 0, chosen(theirPaper.id), 422);
    await db.documentLink.create({ data: { documentId: secret, entityType: 'BOQ', entityId: boq.id, linkedByUserId: porn.user.id } });
    noTrace(await read('input-vat', four), secret);
    console.log('TAX_RECORD_NATIVE_PASS');
  } finally { await app.close(); }
});
