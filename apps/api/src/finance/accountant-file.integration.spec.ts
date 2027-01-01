import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { inflateRawSync } from 'node:zlib';

import { NestFactory } from '@nestjs/core';
import { Prisma } from '@prisma/client';

import { AppModule } from '../app.module';
import { SessionService } from '../auth/session.service';
import { DocumentStorage } from '../documents/document-storage';
import { PrismaService } from '../prisma/prisma.service';
import { ClientInvoiceService } from './client-invoice.service';
import { FinanceService } from './finance.service';
import { PaymentService } from './payment.service';

test('ACC01.2 the accountant gets one complete, unchanged file per month', async () => {
  const root = await mkdtemp(join(tmpdir(), 'erp-accountant-')); process.env.STORAGE_ROOT = root;
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl(), db = app.get(PrismaService), sessions = app.get(SessionService);
    const finance = app.get(FinanceService), payments = app.get(PaymentService), clients = app.get(ClientInvoiceService), storage = app.get(DocumentStorage), tag = randomUUID().slice(0, 8).toUpperCase();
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
    const porn = await actor('ACCOUNTING', [pay + 'view', pay + 'create', pay + 'edit', pay + 'submit', pay + 'cancel', bills + 'view', bills + 'create', bills + 'edit', bills + 'submit', sales + 'view', sales + 'edit', sales + 'create', sales + 'submit', 'finance.bank_reconciliation.view', 'documents.document.view', 'projects.access_all'], a.id);
    const nancy = await actor('APPROVER', [pay + 'view', pay + 'approve', pay + 'cancel', bills + 'view', bills + 'approve', sales + 'view', sales + 'approve', 'finance.bank_reconciliation.view', 'documents.document.view'], a.id);
    const outsider = await actor('OUTSIDER', [pay + 'view', pay + 'submit', bills + 'view', bills + 'edit'], b.id), nobody = await actor('NOBODY', ['finance.ap.view'], a.id);
    const cashbox = 'finance.petty_cash.', chief = await actor('CHIEF', [pay + 'view', bills + 'view', sales + 'view', cashbox + 'view', cashbox + 'request', cashbox + 'approve', cashbox + 'view_central', 'finance.reimbursement.view', 'finance.reimbursement.approve', 'finance.other_income.view', 'finance.borrowing.view', 'finance.bank_reconciliation.view', 'finance.bank_reconciliation.prepare', 'documents.document.view', 'projects.access_all'], a.id);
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
    const file = async (targets: [string, string][], content: string, extra = {}) => { const bytes = Buffer.from(content), stored = await storage.put(bytes); return (await db.document.create({ data: { companyId: company.id, documentTypeId: type.id, fileName: 'paper.pdf', ...stored, mimeType: 'application/pdf', fileSizeBytes: bytes.length,
      uploadedByUserId: porn.user.id, checksum: createHash('sha256').update(bytes).digest('hex'), links: { create: [['PROJECT', a.id], ...targets].map(([entityType, entityId]) => ({ entityType: entityType!, entityId: entityId!, linkedByUserId: porn.user.id })) }, ...extra } })).id; };
    const paid = async (target: string, amount: string, on: string) => { const row = await payments.createAllocated({ auth: porn.auth }, a.id, { direction: 'OUTBOUND', supplierId: supplier.id, paymentDate: new Date(on), amount: new Prisma.Decimal(amount), paymentMethod: 'Bank transfer', createKey: randomUUID() }, { targetType: 'SUPPLIER_INVOICE', targetId: target });
      await payments.submit({ auth: porn.auth }, row.id, paymentFlow, randomUUID()); await payments.approve({ auth: nancy.auth }, row.id, randomUUID(), 'Synthetic'); return row.id; };
    const open = (month: string, who: Actor | null = porn, status?: number) => call('accountant-file?month=' + month, who, undefined, status), of = (view: any, key: string) => view.sheets.find((row: any) => row.key === key).rows as string[][], gap = (view: any, key: string) => view.gaps.find((row: any) => row.key === key)?.count ?? 0;
    const download = async (path: string, who: Actor = porn) => { const response = await fetch(base + '/finance/accountant-file/' + path, { headers: { cookie: 'erp_session=' + who.issued.sessionToken } }); return { status: response.status, type: response.headers.get('content-type'), bytes: Buffer.from(await response.arrayBuffer()) }; };
    const downloads = () => db.auditLog.count({ where: { companyId: company.id, entityType: 'ACCOUNTANT_FILE' } });

    // One bill of January paid half in January and half in February, one draft bill, one sale, and papers on them.
    const one = await bill('1070.00'), two = await bill('50.00'); await draft('9.00');
    const january = await paid(one, '535.00', '2026-01-20'), february = await paid(one, '535.00', '2026-02-03');
    const sale = await clients.create({ auth: porn.auth }, a.id, { customerId: a.customerId!, invoiceDate: new Date('2026-01-10'), createKey: randomUUID(), lines: [{ description: 'Synthetic', amount: new Prisma.Decimal('200.00') }] } as never);
    await clients.submit({ auth: porn.auth }, sale.id, await workflow('CLIENT_INVOICE'), randomUUID()); await clients.approve({ auth: nancy.auth }, sale.id, randomUUID(), 'Synthetic');
    const shared = await file([['SUPPLIER_INVOICE', one], ['PAYMENT', january]], 'shared paper'); await file([['CLIENT_INVOICE', sale.id]], 'sale paper'); await file([['SUPPLIER_INVOICE', one]], 'old paper', { isActive: false }); await file([['PAYMENT', february]], 'february paper'); await file([], 'project paper');
    await call('tax-records/input-vat/' + one + '/record', porn, { requestKey: randomUUID(), expectedVersion: 0, applies: true, documentNumber: 'IV-1', documentDate: '2026-01-02', reportMonth: '2026-01', base: '1000.00', tax: '70.00', untaxed: '0', evidence: [{ kind: 'TAX_INVOICE', documentId: shared }] });
    // Another Company in the same month must never appear.
    const foreign = await db.company.create({ data: { companyCode: 'FOR' + tag, companyName: 'Other company' } }), foreignUser = await db.user.create({ data: { companyId: foreign.id, email: 'f' + tag + '@example.invalid', displayName: 'F', passwordHash: 'synthetic-not-a-login' } });
    await db.auditLog.create({ data: { companyId: foreign.id, entityType: 'ACCOUNTANT_FILE', entityId: foreign.id, action: 'DOWNLOAD_WORKBOOK', actorUserId: foreignUser.id, newValues: { month: '2026-01', digest: 'x' } } });

    await open('2026-01', null, 401); for (const who of [nancy, outsider, nobody]) { await open('2026-01', who, 403); assert.equal((await download('workbook?month=2026-01&digest=' + '0'.repeat(64), who)).status, 403); } await open('2026-13', porn, 422);
    const view = await open('2026-01'), number = async (id: string) => (await db.supplierInvoice.findUniqueOrThrow({ where: { id } })).supplierInvoiceNumber;
    assert.deepEqual([of(view, 'purchases').map(row => row.at(-1)).sort(), of(view, 'sales').map(row => row.at(-1)), of(view, 'payments').map(row => [row[7], row.at(-1)]), of(view, 'receipts')], [['1070.00', '50.00'], ['200.00'], [[await number(one), '535.00']], []]);
    // Balances are as they stood on 31 January, so the February payment does not count yet.
    assert.deepEqual([of(view, 'payables').map(row => row.slice(5)).sort(), of(view, 'receivables').map(row => row.slice(5))], [[['1070.00', '535.00', '535.00'], ['50.00', '0.00', '50.00']], [['200.00', '0.00', '200.00']]]);
    assert.deepEqual(of(await open('2026-02'), 'payables').map(row => row.slice(5)), [['50.00', '0.00', '50.00']]); assert.deepEqual(of(await open('2025-12'), 'payables'), []);
    assert.deepEqual([of(view, 'input-vat').map(row => [row[1], row.at(-3), row.at(-2)]), gap(view, 'undecided-input-vat'), gap(view, 'waiting-purchases'), gap(view, 'bank-missing'), gap(view, 'no-paper')], [[['IV-1', '1000.00', '70.00']], 1, 1, 1, 1]);
    assert.deepEqual([view.papers.count, view.papers.parts, view.omitted, view.changed, view.history, view.company, view.monthEnded], [2, [2], ['petty-cash', 'reimbursements', 'other-income', 'borrowing'], false, [], 'Synthetic tax company', true]);

    const key = '?month=2026-01&digest=' + view.digest, book = await download('workbook' + key), zip = await download('papers' + key + '&part=1');
    assert.deepEqual([book.status, book.bytes.subarray(0, 2).toString(), zip.status, zip.type], [200, 'PK', 200, 'application/zip']); if (process.env.ACCOUNTANT_SAMPLE) { await writeFile(process.env.ACCOUNTANT_SAMPLE + '.xlsx', book.bytes); await writeFile(process.env.ACCOUNTANT_SAMPLE + '.zip', zip.bytes); }
    assert.deepEqual(['shared paper', 'sale paper', 'old paper', 'february paper', 'project paper'].map(content => zip.bytes.toString('latin1').split(content).length - 1), [1, 1, 0, 0, 0]);
    assert.deepEqual([(await download('papers' + key + '&part=2')).status, (await download('papers' + key + '&part=0')).status, (await download('workbook?month=2026-01')).status, await downloads()], [404, 422, 422, 2]);
    assert.deepEqual((await open('2026-01')).history.map((row: any) => [row.action, row.by]), [['DOWNLOAD_PAPERS', 'ACCOUNTING'], ['DOWNLOAD_WORKBOOK', 'ACCOUNTING']]);

    // A later correction is noticed, an old page cannot be downloaded, and a damaged paper stops the whole part.
    await bill('30.00'); const later = await open('2026-01'); assert.deepEqual([later.changed, (await download('workbook' + key)).status, (await download('papers' + key + '&part=1')).status], [true, 409, 409]);
    await db.document.update({ where: { id: shared }, data: { checksum: '0'.repeat(64) } }); const damaged = await open('2026-01'), refused = await download('papers?month=2026-01&part=1&digest=' + damaged.digest);
    assert.deepEqual([refused.status, JSON.parse(refused.bytes.toString()).code, await downloads()], [409, 'ACCOUNTANT_FILE_PAPER_DAMAGED', 2]);

    // Bank lines show what they were matched to. Cash and reimbursements appear for a person who may see them.
    const account = { bankName: 'Synthetic Bank', accountNumber: '1234567890', openingBalance: '600.00', closingBalance: '60.00' }, slip = (direction: string, amount: string, extra: object) => ({ date: '2026-01-21', direction, amount, reference: null, description: null, explanation: null, paymentIds: [], ...extra });
    const statement = await call('bank-reconciliations', chief, { requestKey: randomUUID(), month: '2026-01', ...account });
    await call('bank-reconciliations/' + statement.id + '/save', chief, { requestKey: randomUUID(), expectedVersion: statement.version, openingBalance: account.openingBalance, closingBalance: account.closingBalance, lines: [slip('OUTBOUND', '535.00', { paymentIds: [january] }), slip('OUTBOUND', '5.00', { explanation: 'Bank fee' })] });
    const claim = await db.$transaction(async tx => { const row = await tx.employeeReimbursement.create({ data: { companyId: company.id, projectId: a.id, claimantUserId: porn.user.id, amount: '30.00', spentOn: new Date('2026-01-02'), description: 'Nails', advanceReason: 'Synthetic', receiptChecksum: 'c'.repeat(64), needsReview: false } });
      await tx.employeeReimbursementEvent.create({ data: { companyId: company.id, projectId: a.id, reimbursementId: row.id, version: 1, actorUserId: porn.user.id, requestKey: randomUUID(), bodyDigest: 'x', action: 'SUBMIT', state: 'SUBMITTED', evidence: [] } }); return row; });
    const move = (version: number, action: string, state: string, data: Prisma.EmployeeReimbursementUncheckedUpdateInput) => db.$transaction([db.employeeReimbursement.update({ where: { id: claim.id }, data: { ...data, state, version } }),
      db.employeeReimbursementEvent.create({ data: { companyId: company.id, projectId: a.id, reimbursementId: claim.id, version, actorUserId: chief.user.id, requestKey: randomUUID(), bodyDigest: 'x', action, state, evidence: [] } })]);
    await move(2, 'APPROVE', 'APPROVED', { approvedByUserId: chief.user.id }); assert.deepEqual(of(await open('2026-01', chief), 'reimbursements'), []); await move(3, 'PAY', 'PAID', { paymentMethod: 'TRANSFER', paidOn: new Date('2026-01-08'), paymentReference: 'SYN' });
    const whole = await open('2026-01', chief); assert.deepEqual([of(whole, 'bank').map(row => [row[2], row[4], row[5], row[8]]), of(whole, 'reimbursements').map(row => [row[0], row[1], row[3], row[7]]), of(whole, 'petty-cash'), whole.omitted, gap(whole, 'bank-missing'), gap(whole, 'bank-unchecked')],
      [[['DRAFT', null, '535.00', of(whole, 'payments')[0]![1]], ['DRAFT', null, '5.00', 'Bank fee']], [['2026-01-08', 'ACCOUNTING', 'Nails', '30.00']], [], [], 0, 1]);
    const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10), fund = await call('petty-cash/funds', chief, { requestKey: randomUUID(), kind: 'MAIN', custodianUserId: chief.user.id });
    const ask = (kind: string, amount: string, extra = {}) => call('petty-cash/funds/' + fund.id + '/requests', chief, { requestKey: randomUUID(), kind, amount, description: 'Synthetic ' + kind, ...extra }), act = (row: any, action: string, extra = {}) => call('petty-cash/requests/' + row.id + '/' + action, chief, { requestKey: randomUUID(), expectedVersion: row.version, ...extra });
    await act(await ask('LIMIT', '500.00'), 'approve'); await act(await act(await ask('TOP_UP', '500.00'), 'approve'), 'receive', { date: today });
    await act(await act(await ask('EXPENSE', '20.00', { projectId: a.id }), 'approve'), 'pay', { date: today, amount: '20.00', recipientName: 'Shop', receiptMissingReason: 'Lost', evidence: [{ kind: 'SIGNED_VOUCHER', documentId: await file([], 'voucher') }, { kind: 'EXPENSE_CERTIFICATE', documentId: await file([], 'certificate') }] });
    assert.deepEqual(of(await open(today.slice(0, 7), chief), 'petty-cash').map(row => [row[0], row[1], row[4], row[6], row[7], row[8]]), [[today, 'MAIN', 'TOP_UP', null, null, '500.00'], [today, 'MAIN', 'EXPENSE', 'Shop', 'Lost', '-20.00']]);
    // F7-01: viewing reimbursements alone shows a person only their own claims, here as on the reimbursement screen.
    const inside = (book: Buffer) => { let at = 0, all = ''; while (book.readUInt32LE(at) === 0x04034b50) { const size = book.readUInt32LE(at + 18), from = at + 30 + book.readUInt16LE(at + 26), data = book.subarray(from, from + size); all += (book.readUInt16LE(at + 8) === 8 ? inflateRawSync(data) : data).toString('utf8'); at = from + size; } return all; };
    const rights = [pay + 'view', bills + 'view', sales + 'view', 'finance.bank_reconciliation.view', 'documents.document.view', 'projects.access_all'];
    const reader = await actor('READER', [...rights, 'finance.reimbursement.view'], a.id);
    assert.deepEqual(await call('projects/' + a.id + '/reimbursements', reader), []);
    const own = await open('2026-01', reader), ownBook = await download('workbook?month=2026-01&digest=' + own.digest, reader);
    assert.deepEqual([own.omitted.includes('reimbursements'), own.sheets.some((row: any) => row.key === 'reimbursements'), ownBook.status], [true, false, 200]);
    for (const text of [JSON.stringify(own), inside(ownBook.bytes)]) assert.ok(!text.includes('Nails'));
    for (const right of ['review', 'pay']) { const handler = await actor('HANDLER_' + right, [...rights, 'finance.reimbursement.view', 'finance.reimbursement.' + right], a.id); assert.equal(of(await open('2026-01', handler), 'reimbursements').length, 1, right); }

    // F7-06: every list left out is named in the workbook.
    const short = await open('2026-01'), words = inside((await download('workbook?month=2026-01&digest=' + short.digest)).bytes);
    assert.deepEqual(short.omitted, ['petty-cash', 'reimbursements', 'other-income', 'borrowing']);
    assert.ok(!words.includes('undefined'));
    for (const name of ['petty cash', 'reimbursements', 'other income', 'company borrowing']) assert.ok(words.includes(name), name);

    // F7-02: a tax record reported in a later month brings the paper it was recorded from.
    const late = await bill('1070.00'), original = await file([['SUPPLIER_INVOICE', late]], 'late original');
    const tax = { applies: true, documentNumber: 'LATE-IV', documentDate: '2026-01-02', reportMonth: '2026-05', base: '1000.00', tax: '70.00', untaxed: '0', evidence: [{ kind: 'TAX_INVOICE', documentId: original }] };
    await call('tax-records/input-vat/' + late + '/record', porn, { requestKey: randomUUID(), expectedVersion: 0, ...tax });
    const has = async (month: string, content: string) => { const view = await open(month); if (!view.papers.count) return false; const zip = await download('papers?month=' + month + '&part=1&digest=' + view.digest); assert.equal(zip.status, 200); return zip.bytes.toString('latin1').includes(content); };
    const may = await open('2026-05');
    assert.deepEqual([of(may, 'input-vat').map(row => row[1]), may.papers.count, gap(may, 'tax-paper'), await has('2026-05', 'late original')], [['LATE-IV'], 1, 0, true]);
    await call('tax-records/input-vat/' + late + '/correct', porn, { requestKey: randomUUID(), expectedVersion: 1, note: 'Later month', ...tax, reportMonth: '2026-06' });
    assert.deepEqual([(await open('2026-05')).papers.count, (await download('papers?month=2026-05&part=1&digest=' + may.digest)).status, await has('2026-06', 'late original')], [0, 409, true]);
    const certificate = await file([['PAYMENT', january]], 'late certificate');
    await call('tax-records/wht-paid/' + january + '/record', porn, { requestKey: randomUUID(), expectedVersion: 0, applies: true, documentNumber: 'WT-9', documentDate: '2026-01-20', reportMonth: '2026-06', form: 'PND53', lines: [{ incomeType: 'Services', base: '500.00', tax: '15.00' }], evidence: [{ kind: 'SIGNED_CERTIFICATE', documentId: certificate }] });
    const june = await open('2026-06');
    assert.deepEqual([june.papers.count, gap(june, 'tax-paper'), await has('2026-06', 'late certificate')], [2, 0, true]);
    await db.document.update({ where: { id: certificate }, data: { isActive: false } });
    const gone = await open('2026-06'); assert.deepEqual([gone.papers.count, gap(gone, 'tax-paper'), (await download('workbook?month=2026-06&digest=' + june.digest)).status], [1, 1, 409]);
    await db.document.update({ where: { id: certificate }, data: { isActive: true, checksum: '0'.repeat(64) } });
    assert.equal(gap(await open('2026-06'), 'tax-paper'), 1);
    const boq = await db.boq.create({ data: { companyId: company.id, projectId: a.id } });
    await db.documentLink.create({ data: { documentId: original, entityType: 'BOQ', entityId: boq.id, linkedByUserId: porn.user.id } });
    const closed = await open('2026-06'); assert.deepEqual([closed.papers.count, gap(closed, 'hidden-paper'), JSON.stringify(closed).includes(original)], [0, 1, false]);
    console.log('ACCOUNTANT_FILE_NATIVE_PASS');
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});
