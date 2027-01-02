import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';

import { NestFactory } from '@nestjs/core';
import { Prisma } from '@prisma/client';

import { AppModule } from '../app.module';
import { AuditService } from '../audit/audit.service';
import { SessionService } from '../auth/session.service';
import { ClientBillingConfirmationService } from '../finance/client-billing-confirmation.service';
import { ClientBillingIssuanceService } from '../finance/client-billing-issuance.service';
import { ClientInvoiceService } from '../finance/client-invoice.service';
import { FinanceService } from '../finance/finance.service';
import { PaymentService } from '../finance/payment.service';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { OperationalAccountingHeldModule } from './operational-accounting-held.module';

test('ACC-05 tax records, approved documents, papers and the sealed ledger are compared to the satang', async () => {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false }), held = await NestFactory.create(OperationalAccountingHeldModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1'); await held.listen(0, '127.0.0.1');
  const db = app.get(PrismaService), sessions = app.get(SessionService), tag = randomUUID().slice(0, 8).toUpperCase(), key = () => randomUUID(), companies: string[] = [], added: string[] = [];
  try {
    const finance = app.get(FinanceService), payments = app.get(PaymentService), sales = app.get(ClientInvoiceService), main = await app.getUrl(), ledger = await held.getUrl();
    const bills = 'finance.supplier_invoice.', ar = 'finance.client_invoice.', pay = 'finance.payment.', income = 'finance.other_income.', op = 'accounting.operational.', entry = 'accounting.entry.';
    // Disposable database only. Rights that no migration defines are removed again at the end.
    for (const code of [op + 'preview', op + 'post', op + 'rule.prepare', op + 'rule.review', op + 'rule.approve', op + 'tax.review', op + 'invoice.rule.prepare', op + 'invoice.rule.review', op + 'invoice.rule.approve', op + 'invoice.validate', 'finance.ap.view', 'finance.ar.view', 'finance.client_billing.confirm', 'finance.client_billing.issue', 'documents.document.view', 'budget.cost.full_view'])
      if (!await db.permission.findUnique({ where: { permissionCode: code } })) { await db.permission.create({ data: { permissionCode: code, moduleCode: 'SYNTHETIC_ACCOUNTING' } }); added.push(code); }
    const newCompany = async (code: string) => { const row = await db.company.create({ data: { companyCode: code + tag, companyName: 'Synthetic ' + code + ' company' } }); companies.push(row.id); return row; };
    const company = await newCompany('REC'), other = await newCompany('RECX');
    const customer = await db.customer.create({ data: { companyId: company.id, customerCode: 'C' + tag, customerName: 'Synthetic customer' } });
    const project = await db.project.create({ data: { companyId: company.id, customerId: customer.id, projectCode: 'P' + tag, projectName: 'Synthetic project', contractValue: '100000.00', plannedStartDate: new Date('2026-01-01'), plannedCompletionDate: new Date('2027-12-31') } });
    const actor = async (label: string, codes: string[], roleCode = 'SYN_' + label, companyId = company.id) => {
      const employee = await db.employee.create({ data: { companyId, employeeCode: label, employeeName: label } });
      const user = await db.user.create({ data: { companyId, employeeId: employee.id, email: label + tag + '@example.invalid', displayName: label, passwordHash: 'synthetic-not-a-login' } });
      const role = await db.role.create({ data: { companyId, roleCode, roleName: label } }), permissions = await db.permission.findMany({ where: { permissionCode: { in: codes } } });
      assert.equal(permissions.length, codes.length, label);
      await db.rolePermission.createMany({ data: permissions.map(row => ({ roleId: role.id, permissionId: row.id })) });
      await db.userRole.create({ data: { companyId, userId: user.id, roleId: role.id } });
      if (companyId === company.id) await db.projectMember.create({ data: { projectId: project.id, employeeId: employee.id, projectRole: label } });
      const issued = await sessions.create(user), auth = await sessions.resolve(issued.sessionToken); assert.ok(auth);
      return { user, role, auth, issued };
    };
    type Actor = Awaited<ReturnType<typeof actor>>;
    const read = [entry + 'view', 'projects.access_all', bills + 'view', ar + 'view', pay + 'view', income + 'view'];
    const porn = await actor('PORN', [bills + 'view', bills + 'create', bills + 'edit', bills + 'submit', ar + 'view', ar + 'create', ar + 'edit', ar + 'submit', pay + 'view', pay + 'create', pay + 'edit', pay + 'submit', income + 'view', income + 'prepare', income + 'receive', 'documents.document.view']);
    const nancy = await actor('NANCY', [bills + 'view', bills + 'approve', ar + 'view', ar + 'approve', pay + 'view', pay + 'approve', income + 'view', income + 'approve']);
    const mapper = await actor('MAPPER', [op + 'preview', op + 'rule.prepare', op + 'invoice.rule.prepare', op + 'tax.review', 'finance.ap.view', 'finance.ar.view', bills + 'view', ar + 'view', pay + 'view']);
    const checker = await actor('CHECKER', [op + 'preview', op + 'rule.review', op + 'rule.approve', op + 'invoice.rule.review', op + 'invoice.rule.approve', op + 'tax.review', 'finance.ap.view', 'finance.ar.view', bills + 'view', ar + 'view', pay + 'view']);
    const poster = await actor('POSTER', [op + 'preview', op + 'post', op + 'invoice.rule.review', op + 'invoice.validate', op + 'tax.review', 'finance.ap.view', 'finance.ar.view', bills + 'view', ar + 'view', pay + 'view']);
    const office = await actor('OFFICE', ['projects.access_all', entry + 'view', entry + 'prepare']), officeCheck = await actor('OFFICECHECK', ['projects.access_all', entry + 'view', entry + 'approve']);
    const viewer = await actor('VIEWER', read), partial = await actor('PARTIAL', read.slice(0, -1)), foreign = await actor('FOREIGN', read, 'SYN_FOREIGN', other.id);
    const confirmer = await actor('CONFIRMER', ['finance.client_billing.confirm', ar + 'view', 'documents.document.view', 'budget.cost.full_view'], 'MANAGEMENT'), issuer = await actor('ISSUER', ['finance.client_billing.issue', ar + 'view'], 'FINANCE_OFFICER');

    const send = async (url: string, who: Actor | null, body?: unknown, expected?: number) => {
      const response = await fetch(url, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...(who ? { cookie: 'erp_session=' + who.issued.sessionToken, 'x-csrf-token': who.issued.csrfToken } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const result = await response.json() as any;
      if (expected === undefined) assert.ok(response.ok, url + ' ' + JSON.stringify(result).slice(0, 300)); else assert.equal(response.status, expected, url + ' ' + JSON.stringify(result).slice(0, 300));
      return result.data ?? result;
    };
    const workflow = async (entityType: string) => {
      const row = await db.approvalWorkflow.create({ data: { companyId: company.id, workflowCode: 'SYN_' + entityType, workflowName: entityType, entityType } });
      const step = await db.approvalStep.create({ data: { approvalWorkflowId: row.id, stepNo: 1, stepName: 'Synthetic', requiredApprovals: 1 } });
      await db.approvalStepRole.create({ data: { approvalStepId: step.id, roleId: nancy.role.id } });
      return row.workflowCode;
    };
    const billFlow = await workflow('SUPPLIER_INVOICE'), payFlow = await workflow('PAYMENT'), saleFlow = await workflow('CLIENT_INVOICE');
    const supplier = await db.supplier.create({ data: { companyId: company.id, supplierCode: 'S' + tag, supplierName: 'Synthetic supplier' } });
    const bill = async (amount: string) => {
      const id = (await finance.createInvoice({ auth: porn.auth }, project.id, { supplierId: supplier.id, supplierReference: key(), invoiceDate: new Date('2026-04-03'), createKey: key(), lines: [{ description: 'Synthetic', amount: new Prisma.Decimal(amount) }] })).id;
      await finance.submit({ auth: porn.auth }, id, billFlow, key()); await finance.approve({ auth: nancy.auth }, id, key(), 'Synthetic'); return id;
    };
    const type = await db.documentType.create({ data: { companyId: company.id, documentTypeCode: 'D' + tag, documentTypeName: 'Synthetic evidence' } });
    const paper = async (...links: Array<[string, string]>) => (await db.document.create({ data: { companyId: company.id, documentTypeId: type.id, fileName: 'paper.pdf', storageProvider: 'LOCAL', storageKey: key(), mimeType: 'application/pdf', fileSizeBytes: 1, uploadedByUserId: porn.user.id, checksum: randomUUID().replaceAll('-', '').repeat(2),
      links: { create: [['PROJECT', project.id] as [string, string], ...links].map(([entityType, entityId]) => ({ entityType, entityId, linkedByUserId: porn.user.id })) } } })).id;
    const account = async (code: string, accountType: string) => (await db.glAccount.create({ data: { companyId: company.id, code, name: 'Synthetic ' + code, accountType } })).id;
    const [bank, vatIn, payable, receivable, vatOut, revenue, taxHeld, cost] = [await account('1000', 'ASSET'), await account('1150', 'ASSET'), await account('2000', 'LIABILITY'), await account('1200', 'ASSET'), await account('2150', 'LIABILITY'), await account('4000', 'REVENUE'), await account('1160', 'ASSET'), await account('5000', 'EXPENSE')];
    const today = new Date().toISOString().slice(0, 10), thisMonth = today.slice(0, 7), monthStart = thisMonth + '-01', monthEnd = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const april = await db.glPeriod.create({ data: { companyId: company.id, startDate: new Date('2026-04-01'), endDate: new Date('2026-04-30') } });
    await db.glPeriod.create({ data: { companyId: company.id, startDate: new Date(monthStart), endDate: new Date(monthEnd) } });
    const scope = { companyId: company.id, projectId: project.id };
    const accounting = (path: string, who: Actor, body: unknown) => send(ledger + '/accounting/operational/' + path, who, body);
    const invoiceRule = async (kind: 'AP' | 'AR', from: string, through: string, debit: string, credit: string, vatAccount: string, dateBasis: string) => {
      const proposal = { revisionId: key(), kind, ruleCode: 'SYN_' + kind + '_VAT', version: 1, effectiveFrom: from, effectiveThrough: through, dateBasis, eventTimezone: dateBasis === 'INVOICE_DATE' ? null : 'UTC', debitAccountId: debit, creditAccountId: credit, taxPolicyReference: 'Synthetic reference', vatAllocation: { treatment: kind === 'AP' ? 'VAT_INPUT' : 'VAT_OUTPUT', accountId: vatAccount } };
      const prepared = await accounting('invoices/rules/prepare', mapper, { scope, proposal });
      await accounting('invoices/rules/approve', checker, { scope, revisionId: proposal.revisionId, expectedProposalPin: prepared.proposalPin, reference: 'Synthetic approval' });
      return proposal.revisionId;
    };
    const post = async (kind: 'AP' | 'AR', invoiceId: string, revisionId: string, documentReference: string, documentDate: string, base: string, tax: string) => {
      const selection = { ...scope, invoiceId, kind, revisionId }, evidence = { documentReference, documentDate, base, tax };
      const preview = await accounting('invoices/vat/preview', poster, { selection, evidence });
      return accounting('invoices/vat/validate-and-post', poster, { selection, evidence, expectedTaxReviewPin: preview.taxReviewPin, accountingEvidenceReference: 'Synthetic check', taxDisposition: 'DECLARED_VAT_SEPARATE_LINES' });
    };
    const record = (kind: string, id: string, body: object) => send(main + '/finance/tax-records/' + kind + '/' + id + '/record', porn, { requestKey: key(), expectedVersion: 0, ...body });
    const vatPaper = async (kind: 'input-vat' | 'output-vat', id: string, documentNumber: string, documentDate: string, reportMonth: string, base: string, tax: string) => {
      const documentId = await paper([kind === 'input-vat' ? 'SUPPLIER_INVOICE' : 'CLIENT_INVOICE', id]);
      await record(kind, id, { applies: true, documentNumber, documentDate, reportMonth, base, tax, untaxed: '0', evidence: [{ kind: 'TAX_INVOICE', documentId }] });
      return documentId;
    };

    // Purchases: one that agrees and one of each way of differing.
    const apRule = await invoiceRule('AP', '2026-04-01', '2026-04-30', cost, payable, vatIn, 'INVOICE_DATE');
    const agree = await bill('1070.00'), differs = await bill('1070.00'), unposted = await bill('107.00'), nothing = await bill('50.00'), unrecorded = await bill('214.00'), changed = await bill('107.00'), none = await bill('107.00');
    await post('AP', agree, apRule, 'IV-A', '2026-04-03', '1000.00', '70.00'); await vatPaper('input-vat', agree, 'IV-A', '2026-04-03', '2026-04', '1000.00', '70.00');
    await post('AP', differs, apRule, 'IV-B', '2026-04-03', '1000.00', '70.00'); await vatPaper('input-vat', differs, 'IV-B', '2026-04-03', '2026-04', '1000.01', '69.99');
    await vatPaper('input-vat', unposted, 'IV-B', '2026-04-03', '2026-04', '100.00', '7.00');
    await post('AP', unrecorded, apRule, 'IV-E', '2026-04-03', '200.00', '14.00');
    await post('AP', changed, apRule, 'IV-F', '2026-04-03', '100.00', '7.00'); const lost = await vatPaper('input-vat', changed, 'IV-F', '2026-04-03', '2026-04', '100.00', '7.00');
    await post('AP', none, apRule, 'IV-G', '2026-04-03', '100.00', '7.00'); await record('input-vat', none, { applies: false, note: 'Synthetic decision' });

    // Sales: one issued and posted, one approved but never posted.
    const sale = async (amount: string) => {
      const row = await sales.create({ auth: porn.auth }, project.id, { customerId: customer.id, invoiceDate: new Date(monthStart), createKey: key(), lines: [{ description: 'Synthetic', amount: new Prisma.Decimal(amount) }] } as never);
      return row.id;
    };
    const issued = await sale('2140.00'), approvedOnly = await sale('107.00');
    await sales.submit({ auth: porn.auth }, approvedOnly, saleFlow, key()); await sales.approve({ auth: nancy.auth }, approvedOnly, key(), 'Synthetic');
    const source = await paper(), confirmation = new ClientBillingConfirmationService(db, app.get(ProjectAccessService), app.get(AuditService)), issuance = new ClientBillingIssuanceService(db, app.get(ProjectAccessService), app.get(AuditService));
    const chosen = { projectId: project.id, invoiceId: issued, sourceDocumentIds: [source] }, shown = await confirmation.preview({ auth: confirmer.auth }, chosen);
    const confirmed = await confirmation.confirm({ auth: confirmer.auth }, { ...chosen, expectedSnapshotHash: shown.snapshotHash, requestKey: key() });
    await issuance.issue({ auth: issuer.auth }, { projectId: project.id, invoiceId: issued, confirmationId: confirmed.id, expectedSnapshotHash: confirmed.snapshotHash, requestKey: key() });
    const arRule = await invoiceRule('AR', monthStart, monthEnd, receivable, revenue, vatOut, 'ISSUANCE_DATE');
    await post('AR', issued, arRule, 'OV-1', today, '2000.00', '140.00'); await vatPaper('output-vat', issued, 'OV-1', today, thisMonth, '2000.00', '140.00');
    await vatPaper('output-vat', approvedOnly, 'OV-2', today, thisMonth, '100.00', '7.00');

    // Payments: one with its certificate and posted, one with neither.
    const paid = async (target: string, amount: string) => {
      const row = await payments.createAllocated({ auth: porn.auth }, project.id, { direction: 'OUTBOUND', supplierId: supplier.id, paymentDate: new Date('2026-04-20'), amount: new Prisma.Decimal(amount), paymentMethod: 'Bank transfer', createKey: key() }, { targetType: 'SUPPLIER_INVOICE', targetId: target });
      await payments.submit({ auth: porn.auth }, row.id, payFlow, key()); await payments.approve({ auth: nancy.auth }, row.id, key(), 'Synthetic'); return row.id;
    };
    const withCertificate = await paid(agree, '535.00'), bare = await paid(differs, '100.00');
    await record('wht-paid', withCertificate, { applies: true, documentNumber: 'WT-1', documentDate: '2026-04-20', reportMonth: '2026-04', form: 'PND53', lines: [{ incomeType: 'Services', base: '500.00', tax: '15.00' }], evidence: [] });
    const paymentRule = { direction: 'OUTBOUND', revisionId: key(), ruleCode: 'SYN_PAYMENT', version: 1, effectiveFrom: '2026-04-01', effectiveThrough: '2026-04-30', debitAccountId: payable, creditAccountId: bank };
    const preparedRule = await accounting('rules/prepare', mapper, { scope, proposal: paymentRule });
    await accounting('rules/approve', checker, { scope, revisionId: paymentRule.revisionId, expectedProposalPin: preparedRule.proposalPin, reference: 'Synthetic approval' });
    const selection = { ...scope, paymentId: withCertificate, direction: 'OUTBOUND' }, paymentPreview = await accounting('payments/preview', poster, { selection });
    await accounting('payments/post', poster, { selection, expectedReviewPin: paymentPreview.reviewPin });

    // Other income with tax kept back: one with its certificate, one without.
    const finish = (path: string, who: Actor, body: object) => send(main + '/finance/' + path, who, body);
    const received = async (withheld: string, certificate: boolean) => {
      let row = await finish('projects/' + project.id + '/other-income', porn, { requestKey: key(), kind: 'SCRAP', payerName: 'Synthetic buyer', description: 'Offcuts', amount: '1000.00', agreedOn: '2026-04-01', evidence: [{ kind: 'AGREEMENT', documentId: await paper() }] });
      row = await finish('other-income/' + row.id + '/approve', nancy, { requestKey: key(), expectedVersion: row.version });
      await finish('other-income/' + row.id + '/receive', porn, { requestKey: key(), expectedVersion: row.version, method: 'TRANSFER', date: '2026-04-10', reference: 'IN-' + withheld, withheld, evidence: [{ kind: 'TRANSFER_SLIP', documentId: await paper() }, ...(certificate ? [{ kind: 'WHT_CERTIFICATE', documentId: await paper() }] : [])] });
    };
    await received('30.00', true); await received('20.00', false);

    const compare = (month: string, who: Actor | null = viewer, status?: number) => send(ledger + '/accounting/tax-reconciliation?month=' + month, who, undefined, status);
    await compare('2026-04', null, 401); await compare('2026-04', partial, 403); await compare('2026-13', viewer, 422);
    let view = await compare('2026-04');
    const issues = (rows: any[], id: string) => rows.find(row => row.id === id)?.issues, [input] = view.vat;
    assert.deepEqual([agree, differs, unposted, nothing, unrecorded, changed, none].map(id => issues(input.rows, id)), [[], ['DUPLICATE_DOCUMENT', 'TAX_DIFFERS', 'BASE_DIFFERS'], ['DUPLICATE_DOCUMENT', 'NOT_POSTED'], ['NO_TAX_RECORD', 'NOT_POSTED'], ['NO_TAX_RECORD'], [], ['VAT_POSTED_RECORDED_AS_NONE']]);
    assert.deepEqual(input.bridge, { register: '153.99', ledger: '168.00', difference: '-14.01', notPosted: '7.00', postedInAnotherMonth: '0.00', recordedInAnotherMonth: '0.00', notRecorded: '21.00', amountDifference: '-0.01' });
    assert.deepEqual([issues(view.withholding.paid.rows, withCertificate), issues(view.withholding.paid.rows, bare), view.withholding.paid.recordedTax], [[], ['NO_TAX_RECORD', 'PAYMENT_NOT_POSTED'], '15.00']);
    assert.deepEqual([view.otherIncome.rows.map((row: any) => row.issues.join()).sort(), view.otherIncome.withheld, view.otherIncome.posted], [['NO_CERTIFICATE,WHT_NOT_POSTED', 'WHT_NOT_POSTED'], '50.00', '0.00']);
    const inputAccount = () => view.accounts.find((row: any) => row.accountId === vatIn);
    assert.deepEqual([inputAccount().debit, inputAccount().invoiceDebit, inputAccount().otherCredit], ['168.00', '168.00', '0.00']);

    // Sales in the month they were issued and posted.
    const sold = await compare(thisMonth), output = sold.vat[1], outputAccount = sold.accounts.find((row: any) => row.accountId === vatOut);
    assert.deepEqual([outputAccount.credit, outputAccount.invoiceCredit, outputAccount.invoiceDebit], ['140.00', '140.00', '0.00']);
    assert.deepEqual([issues(output.rows, issued), issues(output.rows, approvedOnly), output.bridge.register, output.bridge.ledger, output.bridge.notPosted], [[], ['NOT_POSTED'], '147.00', '140.00', '7.00']);

    // Another Company sees none of it.
    const elsewhere = await compare('2026-04', foreign);
    assert.deepEqual([elsewhere.companyId, elsewhere.issues, elsewhere.vat[0].rows.length, elsewhere.withholding.paid.rows.length, elsewhere.otherIncome.rows.length, elsewhere.accounts.length], [other.id, 0, 0, 0, 0, 0]);

    // The withheld tax reaches the ledger through its own entry sheet; then both amounts agree.
    const ledgerEntry = (path: string, who: Actor, body?: unknown) => send(ledger + '/accounting/entries/' + path, who, body);
    for (const [kind, debit] of [['INCOME_SCRAP_BANK', bank], ['INCOME_SCRAP_TAX', taxHeld]] as const) { const id = key(); await ledgerEntry('rules', office, { id, kind, effectiveFrom: '2026-01-01', debitAccountId: debit, creditAccountId: revenue, reference: 'Synthetic letter' }); await ledgerEntry('rules/' + id + '/decision', officeCheck, { accept: true }); }
    const batch = { id: key(), digest: (await ledgerEntry('periods/' + april.id, office)).digest };
    await ledgerEntry('periods/' + april.id + '/sheets', office, batch); await ledgerEntry('sheets/' + batch.id + '/decision', officeCheck, { accept: true, digest: batch.digest });
    view = await compare('2026-04');
    assert.deepEqual([view.otherIncome.rows.map((row: any) => row.issues.join()).sort(), view.otherIncome.posted, view.otherIncome.difference], [['', 'NO_CERTIFICATE'], '50.00', '0.00']);

    // A later entry on the VAT account and a withdrawn paper both show, and make the earlier figures out of date.
    const before = view.digest, rule = await db.glRuleRevision.create({ data: { companyId: company.id, ruleCode: 'SYNTHETIC', version: 1, sourceType: 'SYNTHETIC_TEST', evidenceReference: 'x' } });
    await db.$transaction(async tx => {
      const journalId = key(), line = { companyId: company.id, journalId, amountSatang: 123n };
      await tx.glJournal.create({ data: { id: journalId, companyId: company.id, periodId: april.id, ruleRevisionId: rule.id, sourceType: 'SYNTHETIC_TEST', sourceEventKey: 'SYNTHETIC:' + journalId, postingDate: new Date('2026-04-28'), actorUserId: porn.user.id } });
      await tx.glJournalLine.createMany({ data: [{ ...line, lineNo: 1, accountId: cost, side: 'DEBIT' }, { ...line, lineNo: 2, accountId: vatIn, side: 'CREDIT' }] }); await tx.glJournal.update({ where: { id: journalId }, data: { sealedAt: new Date() } });
    });
    await db.document.update({ where: { id: lost }, data: { isActive: false } });
    view = await compare('2026-04');
    assert.deepEqual([issues(view.vat[0].rows, changed), inputAccount().otherCredit, inputAccount().invoiceDebit, inputAccount().other.map((line: any) => line.amount)], [['PAPER_CHANGED'], '1.23', '168.00', ['1.23']]);
    assert.notEqual(view.digest, before);

    // Excel: only for the figures on screen, and each download is recorded.
    const file = (digest: string, who: Actor = viewer) => fetch(ledger + '/accounting/tax-reconciliation/workbook?month=2026-04&digest=' + digest, { headers: { cookie: 'erp_session=' + who.issued.sessionToken } });
    const stale = await file(before); assert.deepEqual([stale.status, ((await stale.json()) as any).code], [409, 'TAX_LEDGER_STALE']);
    assert.equal((await file(view.digest, partial)).status, 403); assert.equal((await file('x')).status, 422);
    const response = await file(view.digest), bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(response.status, 200); assert.match(response.headers.get('content-disposition')!, /filename="tax-ledger-2026-04\.xlsx"/); assert.equal(bytes.readUInt32LE(0), 0x04034b50);
    const log = await db.auditLog.findMany({ where: { companyId: company.id, entityType: 'TAX_LEDGER_RECONCILIATION' } });
    assert.deepEqual(log.map(row => [row.action, row.actorUserId, (row.newValues as any).sha256]), [['DOWNLOAD', viewer.user.id, createHash('sha256').update(bytes).digest('hex')]]);
    console.log('TAX_LEDGER_RECONCILIATION_NATIVE_PASS');
  } finally {
    // Other tests check that no role holds these rights by default.
    await db.rolePermission.deleteMany({ where: { role: { companyId: { in: companies } } } });
    await db.permission.deleteMany({ where: { permissionCode: { in: added } } });
    await held.close(); await app.close();
  }
});
