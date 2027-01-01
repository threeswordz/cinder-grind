import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';

import { NestFactory } from '@nestjs/core';

import { AppModule } from '../app.module';
import { SessionService } from '../auth/session.service';
import { PrismaService } from '../prisma/prisma.service';

// Owner decisions D6, D10 and D7 on #590 findings F2-7, F2-3 and F2-5.
test('payroll rate decisions, run cancellation and payment reversal keep two people and every record', async () => {
  process.env.HR_PRIVATE_KEYS = JSON.stringify({ test1: randomBytes(32).toString('base64') });
  process.env.HR_PRIVATE_ACTIVE_KEY_ID = 'test1';
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl(), db = app.get(PrismaService), sessions = app.get(SessionService);
    const tag = randomUUID().slice(0, 8).toUpperCase();
    const company = await db.company.create({ data: { companyCode: 'PPC' + tag, companyName: 'Synthetic payroll corrections' } });
    const { HrPrivateCrypto } = await import('../hr/hr-private-crypto');
    const crypto = new HrPrivateCrypto();
    const actor = async (label: string, rights: string[]) => {
      const employee = await db.employee.create({ data: { companyId: company.id, employeeCode: label, employeeName: label } });
      const user = await db.user.create({ data: { companyId: company.id, employeeId: employee.id, email: label + tag + '@example.invalid', displayName: label, passwordHash: 'synthetic-not-a-login' } });
      const role = await db.role.create({ data: { companyId: company.id, roleCode: 'SYN_' + label, roleName: label } });
      const permissions = await db.permission.findMany({ where: { permissionCode: { in: rights.map(x => 'hr.payroll.' + x) } } });
      assert.equal(permissions.length, rights.length);
      await db.rolePermission.createMany({ data: permissions.map(p => ({ roleId: role.id, permissionId: p.id })) });
      await db.userRole.create({ data: { companyId: company.id, userId: user.id, roleId: role.id } });
      return { user, role, employee, issued: await sessions.create(user) };
    };
    const koh = await actor('HR', ['view', 'prepare']), ben = await actor('MANAGER', ['view', 'rates']), nancy = await actor('FINANCE', ['view', 'approve']), second = await actor('FINANCE2', ['view', 'approve']);
    const porn = await actor('ACCOUNTS', ['view', 'transfer']), both = await actor('BOTH', ['view', 'rates', 'approve']);
    for (const who of [koh, ben, nancy, second, porn, both]) await db.hrCompanyAccess.create({ data: { companyId: company.id, userId: who.user.id, category: 'payroll', reasonCode: 'OWNER_APPROVED_SCOPE', updatedByUserId: porn.user.id === who.user.id ? koh.user.id : porn.user.id } });
    type Actor = typeof koh;
    const raw = async (path: string, who: Actor, body?: unknown) => {
      const response = await fetch(base + '/hr/payroll/companies/' + company.id + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json',
        cookie: 'erp_session=' + who.issued.sessionToken, 'x-csrf-token': who.issued.csrfToken }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, body: await response.json() as any };
    };
    const call = async (path: string, who: Actor, body?: unknown, status = body === undefined ? 200 : 201) => {
      const result = await raw(path, who, body);
      assert.equal(result.status, status, path + ' ' + JSON.stringify(result.body).slice(0, 400));
      return result.body.data ?? result.body;
    };
    const key = () => ({ requestId: randomUUID() });
    const hire = async (employeeId: string, endDate: string | null = null) => {
      await db.$transaction(async tx => {
        const employment = await tx.hrEmployment.create({ data: { companyId: company.id, employeeId } });
        await tx.hrEmploymentRevision.create({ data: { companyId: company.id, employmentId: employment.id, version: 1, payBasis: 'MONTHLY', employmentForm: 'PERMANENT', siteKind: 'OFFICE', startDate: new Date('2025-01-01'), endDate: endDate ? new Date(endDate) : null, ciphertext: '{}', actorUserId: koh.user.id } });
        await tx.hrEmployment.update({ where: { id: employment.id }, data: { currentVersion: 1 } });
      });
      const id = randomUUID(), bytes = Buffer.from(JSON.stringify({ values: { bankName: 'Synthetic Bank', accountNumber: '1234567890', accountHolder: 'Synthetic' } }));
      await db.hrPrivateRevision.create({ data: { id, companyId: company.id, employeeId, category: 'bank', version: 1, actorUserId: koh.user.id, ciphertext: crypto.seal(bytes, { companyId: company.id, employeeId, category: 'bank', recordId: id, version: 1 }) } });
      return employeeId;
    };
    const worker = async (code: string, endDate: string | null = null) => hire((await db.employee.create({ data: { companyId: company.id, employeeCode: code, employeeName: code } })).id, endDate);
    const t1 = await worker('T1'), t2 = await worker('T2'), gone = await worker('T9', '2025-06-30');
    await hire(both.employee.id); await hire(nancy.employee.id);
    const rates = (baseRate: string) => ({ ...key(), expectedVersion: 0, effectiveFrom: '2025-01-01', baseRate, position: '0', housingFood: '0', telephone: '0', vehicleCare: '0', fundOpeningEmployee: null, fundOpeningCompany: null });
    const rate = (employeeId: string, amount: string) => call('/employees/' + employeeId + '/rates', koh, rates(amount)) as Promise<{ id: string }>;
    const decide = (id: string, who: Actor, decision: string, status?: number, extra = {}) => call('/rates/' + id + '/decision', who, { ...key(), decision, ...extra }, status);

    // D6: two different people, neither of them the person whose pay it is.
    const one = await rate(t1, '30000'), two = await rate(t2, '24000'), own = await rate(both.employee.id, '40000'), mine = await rate(nancy.employee.id, '50000'), past = await rate(gone, '10000');
    await decide(one.id, both, 'APPROVE');
    assert.equal((await decide(one.id, both, 'ACKNOWLEDGE', 403)).code, 'PAY_RATES_SAME_PERSON');
    await decide(one.id, nancy, 'ACKNOWLEDGE');
    for (const decision of ['APPROVE', 'REJECT']) assert.equal((await decide(own.id, both, decision, 403, decision === 'REJECT' ? { reason: 'x' } : {})).code, 'PAY_RATES_OWN_PAY');
    await decide(own.id, ben, 'APPROVE');
    assert.equal((await decide(own.id, both, 'ACKNOWLEDGE', 403)).code, 'PAY_RATES_OWN_PAY');
    await decide(own.id, nancy, 'ACKNOWLEDGE');
    await decide(mine.id, ben, 'APPROVE');
    assert.equal((await decide(mine.id, nancy, 'ACKNOWLEDGE', 403)).code, 'PAY_RATES_OWN_PAY');
    // The database refuses the same things when the service is bypassed.
    const acknowledge = (id: string, userId: string) => db.hrPayProfile.update({ where: { id }, data: { state: 'ACKNOWLEDGED', acknowledgedByUserId: userId } });
    await assert.rejects(acknowledge(mine.id, nancy.user.id), /PAY_RATES_OWN_PAY/);
    await assert.rejects(acknowledge(mine.id, ben.user.id), /PAY_RATES_SAME_PERSON/);
    await assert.rejects(acknowledge(mine.id, koh.user.id), /PAY_RATES_SAME_PERSON/);
    await decide(mine.id, second, 'ACKNOWLEDGE');
    await assert.rejects(db.hrPayProfile.update({ where: { id: two.id }, data: { state: 'APPROVED', approvedByUserId: (await db.user.create({ data: { companyId: company.id, employeeId: t2, email: 't2' + tag + '@example.invalid', displayName: 'T2', passwordHash: 'synthetic-not-a-login' } })).id } }), /PAY_RATES_OWN_PAY/);
    await decide(two.id, ben, 'APPROVE'); await decide(two.id, nancy, 'ACKNOWLEDGE');
    await decide(past.id, both, 'APPROVE'); await decide(past.id, both, 'ACKNOWLEDGE', 403); await decide(past.id, second, 'ACKNOWLEDGE');

    const setting = await call('/settings', koh, { ...key(), expectedVersion: 0, effectiveFrom: '2025-01-01', accountantReference: 'Synthetic letter', values: { otWorkday: '1.5', workHoliday: '1', otHoliday: '3', ssoEmployeePercent: '5', ssoCompanyPercent: '5', ssoMonthlyCap: '875',
      ssoComponents: ['BASE'], fundEmployeePercent: '1', fundCompanyPercent: '2', fundComponents: ['BASE'] } });
    await call('/settings/' + setting.id + '/decision', nancy, { ...key(), decision: 'APPROVE' });

    type Run = { id: string; version: number; state: string; [name: string]: any };
    const seen = (run: { id: string }, who = koh): Promise<Run> => call('/runs/' + run.id, who);
    const start = async (periodStart: string, status?: number): Promise<Run> => { const made = await call('/runs', koh, { ...key(), periodStart }, status); return status ? made : seen(made); };
    const step = async (run: Run, action: string, who: Actor, extra = {}, status?: number) => {
      const result = await call('/runs/' + run.id + '/' + action, who, { ...key(), expectedVersion: run.version, ...extra }, status);
      return status ? result : Object.assign(run, await seen(run)) as Run;
    };
    const line = (employeeId: string, extra = {}) => ({ employeeId, workedMinutes: null, timeNote: null, time: [], tax: '0', priorSso: null, adjustments: [], ...extra });
    const everyone = [t1, t2, both.employee.id, nancy.employee.id];
    const lines = (run: Run) => everyone.map(id => line(id, String(run.periodStart).slice(8, 10) === '16' ? { priorSso: { employee: '0', company: '0' } } : {}));
    const prepare = async (run: Run) => { await step(run, 'save', koh, { lines: lines(run) }); assert.deepEqual((await seen(run)).employees.flatMap((e: any) => e.problems), []); await step(run, 'review', koh); };

    // D10: a period started by mistake holds every later one back until its preparer cancels it, with a reason.
    let wrong = await start('2025-12-16');
    await step(wrong, 'save', koh, { lines: everyone.map(id => line(id)) });
    const january = await start('2026-01-01');
    await prepare(january);
    assert.equal((await step(january, 'approve', nancy, {}, 409)).code, 'PAYROLL_EARLIER_OPEN');
    await step(wrong, 'cancel', koh, {}, 422);
    await step(wrong, 'cancel', nancy, { reason: 'Not the preparer' }, 404);
    const rows = async (id: string) => [await db.hrPayrollLine.count({ where: { runId: id } }), await db.hrPayrollEvent.count({ where: { runId: id } })];
    const before = await rows(wrong.id);
    const cancel = { ...key(), expectedVersion: wrong.version, reason: 'Wrong month picked' };
    const receipt = await call('/runs/' + wrong.id + '/cancel', koh, cancel);
    assert.deepEqual(await call('/runs/' + wrong.id + '/cancel', koh, cancel), receipt);
    const first = Object.assign(wrong, await seen(wrong));
    assert.equal(first.state, 'CANCELLED');
    for (const [action, extra] of [['cancel', { reason: 'again' }], ['save', { lines: [] }], ['review', {}]] as const) assert.equal((await step(wrong, action, koh, extra, 409)).code, 'PAYROLL_STALE');
    await call('/runs/' + wrong.id + '/transfer-list', porn, undefined, 409);
    assert.deepEqual(await rows(wrong.id), [before[0], before[1]! + 1]);
    assert.deepEqual([first.totalOutstanding, first.employees.map((e: any) => e.paymentState)], ['0.00', everyone.map(() => null)]);
    await assert.rejects(db.hrPayrollRun.update({ where: { id: wrong.id }, data: { state: 'DRAFT', version: wrong.version + 1 } }), /PAYROLL_TRANSITION_INVALID/);
    // The same period can be started again, and cancelled again after it comes back from review; two cancels record one.
    wrong = await start('2025-12-16');
    await start('2025-12-16', 409);
    await prepare(wrong);
    await step(wrong, 'cancel', koh, { reason: 'While it waits for approval' }, 409);
    await step(wrong, 'return', nancy, { reason: 'This month was not wanted' });
    await assert.rejects(db.$transaction(tx => tx.hrPayrollRun.update({ where: { id: wrong.id }, data: { state: 'CANCELLED', version: wrong.version + 1 } })), /PAYROLL_INCOMPLETE/);
    const twins = await Promise.all([0, 1].map(() => raw('/runs/' + wrong.id + '/cancel', koh, { ...key(), expectedVersion: wrong.version, reason: 'Raced' })));
    assert.deepEqual(twins.map(x => x.status).sort(), [201, 409]);
    await step(january, 'approve', nancy);
    // A payroll that was ever approved is never cancelled, also not after it is returned.
    await step(january, 'cancel', koh, { reason: 'x' }, 409);
    await assert.rejects(db.hrPayrollRun.update({ where: { id: january.id }, data: { state: 'CANCELLED', version: january.version + 1 } }), /PAYROLL_TRANSITION_INVALID/);
    await step(january, 'return', nancy, { reason: 'Check again' });
    assert.equal((await step(january, 'cancel', koh, { reason: 'x' }, 409)).code, 'PAYROLL_CANCEL_APPROVED');
    await assert.rejects(db.$transaction(tx => tx.hrPayrollRun.update({ where: { id: january.id }, data: { state: 'CANCELLED', version: january.version + 1 } })), /PAYROLL_TRANSITION_INVALID/);
    await step(january, 'review', koh); await step(january, 'approve', nancy);

    // D7: a recorded transfer is reversed only with bank evidence and a second approver; nothing is rewritten.
    const net = Object.fromEntries((await seen(january)).employees.map((e: any) => [e.employeeId, e.result.net])) as Record<string, string>;
    const pay = (employeeId: string, amount: string, paidOn = '2026-01-20') => ({ employeeId, amount, paidOn, reference: 'SYN-PAY-REF' });
    await step(january, 'pay', nancy, { payments: everyone.map(id => pay(id, net[id]!)) });
    assert.equal(january.state, 'PAID');
    const person = (run: Run, id: string) => run.employees.find((e: any) => e.employeeId === id);
    const paymentOf = async (run: Run, id: string) => person(await seen(run), id).payments.at(-1);
    const evidence = (paymentId: string, extra = {}) => ({ paymentId, reason: 'Bank returned the transfer', evidenceReference: 'SYN-BANK-ADVICE-77', evidenceDate: '2026-01-22', ...extra });
    const t1Payment = await paymentOf(january, t1);
    for (const bad of [{ reason: ' ' }, { evidenceReference: '' }, { evidenceDate: undefined }, { amount: '-1.00' }]) await step(january, 'reverse', nancy, evidence(t1Payment.id, bad), 422);
    await step(january, 'reverse', koh, evidence(t1Payment.id), 404);
    await step(january, 'reverse', porn, evidence(t1Payment.id), 404);
    await step(january, 'reverse', nancy, evidence(randomUUID()), 404);
    for (const evidenceDate of ['2026-01-19', '2999-01-01']) assert.equal((await step(january, 'reverse', nancy, evidence(t1Payment.id, { evidenceDate }), 409)).code, 'PAYROLL_REVERSAL_DATE');
    const request = { ...key(), expectedVersion: january.version, ...evidence(t1Payment.id) };
    const asked = await call('/runs/' + january.id + '/reverse', nancy, request);
    assert.deepEqual(await call('/runs/' + january.id + '/reverse', nancy, request), asked);
    Object.assign(january, await seen(january));
    let shown = person(january, t1).payments[0];
    assert.deepEqual([january.state, person(january, t1).outstanding, shown.reversal.state, shown.reversal.reason, shown.reversal.evidenceReference, shown.reversal.evidenceDate],
      ['PAID', '0.00', 'REQUESTED', 'Bank returned the transfer', 'SYN-BANK-ADVICE-77', '2026-01-22']);
    assert.equal((await step(january, 'reverse', second, evidence(t1Payment.id), 409)).code, 'PAYROLL_REVERSAL_EXISTS');
    const reversal = shown.reversal.id;
    assert.equal((await step(january, 'reversal_approve', nancy, { reversalId: reversal }, 403)).code, 'PAYROLL_REVERSAL_SELF_APPROVAL');
    await step(january, 'reversal_approve', koh, { reversalId: reversal }, 404);
    await step(january, 'reversal_approve', second, { reversalId: randomUUID() }, 404);
    const direct = (decidedBy: string, state = 'APPROVED') => db.$executeRawUnsafe(`UPDATE hr_payroll_payment_reversals SET state='${state}', decided_by_user_id='${decidedBy}', decided_run_version=${january.version + 1}, decided_at=now() WHERE id='${reversal}'`);
    await assert.rejects(direct(nancy.user.id), /PAYROLL_REVERSAL_SELF_APPROVAL/);
    await assert.rejects(direct(second.user.id), /PAYROLL_INCOMPLETE/);
    await assert.rejects(db.hrPayrollRun.update({ where: { id: january.id }, data: { state: 'APPROVED', version: january.version + 1 } }), /PAYROLL_TRANSITION_INVALID/);
    const approvals = await Promise.all([second, both].map(who => raw('/runs/' + january.id + '/reversal_approve', who, { ...key(), expectedVersion: january.version, reversalId: reversal })));
    assert.deepEqual(approvals.map(x => x.status).sort(), [201, 409]);
    Object.assign(january, await seen(january));
    shown = person(january, t1).payments[0];
    assert.deepEqual([january.state, person(january, t1).outstanding, person(january, t1).paymentState, person(january, t1).paidTotal, shown.amount, shown.reversal.state, january.totalOutstanding],
      ['APPROVED', net[t1], 'UNPAID', '0.00', net[t1], 'APPROVED', net[t1]]);
    assert.deepEqual((await call('/runs/' + january.id + '/transfer-list', porn)).rows.map((x: any) => [x.employeeCode, x.amount]), [['T1', net[t1]]]);
    await assert.rejects(db.$executeRawUnsafe(`DELETE FROM hr_payroll_payment_reversals WHERE id='${reversal}'`), /PAYROLL_HISTORY_IMMUTABLE/);
    await assert.rejects(db.$executeRawUnsafe(`UPDATE hr_payroll_payment_reversals SET state='REQUESTED', decided_by_user_id=NULL, decided_run_version=NULL, decided_at=NULL WHERE id='${reversal}'`), /PAYROLL_HISTORY_IMMUTABLE/);
    await assert.rejects(db.hrPayrollRun.update({ where: { id: january.id }, data: { state: 'DRAFT', version: january.version + 1 } }), /PAYROLL_TRANSITION_INVALID/);
    await step(january, 'return', nancy, { reason: 'x' }, 409);

    // The repayment stays inside the approved net and is a new transfer; two at once record one.
    await step(january, 'pay', nancy, { payments: [pay(t1, (Number(net[t1]) + 0.01).toFixed(2), '2026-01-23')] }, 409);
    await step(january, 'pay', nancy, { payments: [pay(t1, '100.00', '2026-01-23')] });
    assert.deepEqual([january.state, person(january, t1).paymentState, person(january, t1).paidTotal], ['APPROVED', 'PARTIAL', '100.00']);
    const rest = (Number(net[t1]) - 100).toFixed(2);
    const repaid = await Promise.all([nancy, second].map(who => raw('/runs/' + january.id + '/pay', who, { ...key(), expectedVersion: january.version, payments: [pay(t1, rest, '2026-01-24')] })));
    assert.deepEqual(repaid.map(x => x.status).sort(), [201, 409]);
    Object.assign(january, await seen(january));
    assert.deepEqual([january.state, person(january, t1).paidTotal, person(january, t1).payments.length], ['PAID', net[t1], 3]);
    const transfers = await db.hrPayrollPayment.findMany({ where: { runId: january.id, employeeId: t1 }, orderBy: { version: 'asc' } });
    assert.equal(new Set(transfers.map(row => row.transferId)).size, 3);

    // A rejected reversal changes no money and can be asked again. The person concerned takes no part.
    const theirs = await paymentOf(january, nancy.employee.id);
    assert.equal((await step(january, 'reverse', nancy, evidence(theirs.id), 403)).code, 'PAYROLL_REVERSAL_OWN_PAY');
    await step(january, 'reverse', second, evidence(theirs.id));
    let pending = person(january, nancy.employee.id).payments[0].reversal.id;
    assert.equal((await step(january, 'reversal_approve', nancy, { reversalId: pending }, 403)).code, 'PAYROLL_REVERSAL_OWN_PAY');
    await step(january, 'reversal_reject', both, { reversalId: pending }, 422);
    await step(january, 'reversal_reject', both, { reversalId: pending, note: 'The bank shows it arrived' });
    assert.deepEqual([january.state, person(january, nancy.employee.id).outstanding, person(january, nancy.employee.id).payments[0].reversal.state], ['PAID', '0.00', 'REJECTED']);
    await step(january, 'reversal_approve', both, { reversalId: pending }, 409);
    // The person who recorded the transfer is not its second approver, whoever asked for the reversal.
    await step(january, 'reverse', both, evidence((await paymentOf(january, t2)).id));
    pending = person(january, t2).payments[0].reversal.id;
    assert.equal((await step(january, 'reversal_approve', nancy, { reversalId: pending }, 403)).code, 'PAYROLL_REVERSAL_SELF_APPROVAL');
    await step(january, 'reversal_reject', second, { reversalId: pending, note: 'Kept' });

    // Amounts, the payment reference and the bank evidence stay encrypted.
    const stored = JSON.stringify([await db.$queryRawUnsafe(`SELECT * FROM hr_payroll_payment_reversals WHERE company_id='${company.id}'`), await db.hrPayrollEvent.findMany({ where: { companyId: company.id } }),
      await db.auditLog.findMany({ where: { companyId: company.id } }), await db.hrReplay.findMany({ where: { companyId: company.id } })]);
    for (const secret of [net[t1]!, 'SYN-PAY-REF', 'SYN-BANK-ADVICE-77', 'Bank returned', 'bank shows']) assert.ok(!stored.includes(secret), secret);

    // Bank totals drop a reversed transfer, so no amount is counted twice.
    const { PayrollBankTransfers } = await import('./payroll-bank-transfers');
    const totals = async () => (await app.get(PayrollBankTransfers, { strict: false }).list(db as any, company.id, new Date('2026-12-31'))).map(row => [row.paidOn.toISOString().slice(0, 10), row.amount.toFixed(2)]).sort();
    const sum = (ids: string[]) => ids.reduce((all, id) => all + Number(net[id]), 0);
    assert.deepEqual(await totals(), [['2026-01-20', sum([t2, both.employee.id, nancy.employee.id]).toFixed(2)], ['2026-01-23', '100.00'], ['2026-01-24', rest]]);
    const live = async (id: string) => (await db.$queryRawUnsafe<Array<{ live: boolean }>>(`SELECT public.bank_source_live('SALARY','${id}') AS live`))[0]!.live;
    assert.deepEqual([await live(transfers[0]!.transferId), await live(transfers[1]!.transferId)], [true, true]);

    // A matched statement line stops matching once a salary in its transfer is reversed.
    const bankActor = async (label: string, last: string) => { const who = await actor(label, []); await db.rolePermission.createMany({ data: (await db.permission.findMany({ where: { permissionCode: { in: ['finance.bank_reconciliation.view', 'finance.bank_reconciliation.' + last, 'finance.payment.view', 'projects.access_all'] } } })).map(p => ({ roleId: who.role.id, permissionId: p.id })) }); return who; };
    const preparer = await bankActor('BANKPREP', 'prepare'), checker = await bankActor('BANKCHECK', 'check');
    const bank = async (path: string, who: Actor, body?: unknown, status = body === undefined ? 200 : 201) => {
      const response = await fetch(base + '/finance/bank-reconciliations' + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', cookie: 'erp_session=' + who.issued.sessionToken, 'x-csrf-token': who.issued.csrfToken },
        ...(body === undefined ? {} : { body: JSON.stringify({ requestKey: randomUUID(), ...body as object }) }) }), result = await response.json() as any;
      assert.equal(response.status, status, JSON.stringify(result).slice(0, 300)); return result.data ?? result;
    };
    const month = async (accountNumber: string, check: boolean) => {
      let statement = await bank('', preparer, { bankName: 'Synthetic Bank', accountNumber, month: '2026-01', openingBalance: '100000.00', closingBalance: (100000 - sum(everyone)).toFixed(2) });
      const lines = statement.payments.filter((x: any) => x.paymentNumber === 'Salaries').map((x: any) => ({ date: x.paymentDate.slice(0, 10), direction: 'OUTBOUND', amount: Number(x.amount).toFixed(2), reference: null, description: null, explanation: null, paymentIds: [x.id] }));
      const closingBalance = lines.reduce((all: number, x: any) => all - Number(x.amount), 100000).toFixed(2);
      statement = await bank('/' + statement.id + '/save', preparer, { expectedVersion: statement.version, openingBalance: '100000.00', closingBalance, lines });
      assert.deepEqual(statement.unresolvedLines, []);
      if (!check) return statement;
      statement = await bank('/' + statement.id + '/submit', preparer, { expectedVersion: statement.version });
      return bank('/' + statement.id + '/check', checker, { expectedVersion: statement.version });
    };
    const checked = await month('1111111111', true);
    const last = await paymentOf(january, t1);
    await step(january, 'reverse', nancy, evidence(last.id, { evidenceDate: '2026-01-25' }));
    await step(january, 'reversal_approve', both, { reversalId: person(january, t1).payments.at(-1).reversal.id });
    assert.equal(await live(transfers[2]!.transferId), false);
    const after = await bank('/' + checked.id, preparer);
    assert.deepEqual(after.lines.map((x: any) => x.matches.map((m: any) => [Number(m.payment.amount).toFixed(2), m.payment.changedSinceCheck])).flat().filter((x: any) => x[1]).length, 1);
    assert.deepEqual(after.lines.length, checked.lines.length);

    // A later period sees the earlier one as unpaid until it is paid again.
    const march = await start('2026-02-01');
    await step(march, 'save', koh, { lines: everyone.map(id => line(id)) });
    let ahead = person(await seen(march), t1);
    assert.deepEqual([ahead.correctable, ahead.unpaidPeriods.map((x: any) => [x.periodStart, x.outstanding])], [[], [['2026-01-01', rest]]]);
    await step(january, 'pay', nancy, { payments: [pay(t1, rest, '2026-01-26')] });
    ahead = person(await seen(march), t1);
    assert.deepEqual([ahead.correctable.map((x: any) => x.periodStart), ahead.unpaidPeriods], [['2026-01-01'], []]);

    // A salary already taken into the accounts is not reversed here: no new posting rule exists for it.
    const { LedgerEntryService } = await import('../accounting/ledger-entry.service'), { AuditService } = await import('../audit/audit.service');
    const ledger = new LedgerEntryService(db, new AuditService(db), app.get(PayrollBankTransfers, { strict: false }));
    const rights = await db.permission.findMany({ where: { permissionCode: { in: ['accounting.entry.view', 'accounting.entry.prepare', 'accounting.entry.approve', 'projects.access_all'] } } });
    const accountant = async (who: Actor) => { await db.rolePermission.createMany({ data: rights.map(row => ({ roleId: who.role.id, permissionId: row.id })), skipDuplicates: true }); return { auth: (await sessions.resolve(who.issued.sessionToken))! }; };
    const [maker, reviewer] = [await accountant(porn), await accountant(both)];
    const [cost, asset] = await Promise.all([['PAY', 'EXPENSE'], ['BANK', 'ASSET']].map(([code, accountType]) => db.glAccount.create({ data: { companyId: company.id, code: code!, name: code!, accountType: accountType! } })));
    const period = await db.glPeriod.create({ data: { companyId: company.id, startDate: new Date('2026-01-01'), endDate: new Date('2026-01-31') } }), rule = randomUUID(), sheet = randomUUID();
    await ledger.proposeRule(maker, { id: rule, kind: 'SALARY_PAID', effectiveFrom: new Date('2026-01-01'), debitAccountId: cost!.id, creditAccountId: asset!.id, reference: 'Synthetic' });
    await ledger.decideRule(reviewer, rule, { accept: true, reason: null, digest: null });
    const page = await ledger.period(maker.auth, period.id);
    assert.deepEqual(page.movements.map(m => m.amount.toFixed(2)).sort(), (await totals()).map(x => x[1]!).sort());
    const posted = await paymentOf(january, t2);
    await step(january, 'reverse', nancy, evidence(posted.id));
    const waiting = person(january, t2).payments.at(-1).reversal.id;
    await ledger.prepare(maker, period.id, { id: sheet, digest: page.digest! });
    assert.equal((await step(january, 'reversal_approve', second, { reversalId: waiting }, 409)).code, 'PAYROLL_REVERSAL_IN_LEDGER');
    await assert.rejects(db.$executeRawUnsafe(`UPDATE hr_payroll_payment_reversals SET state='APPROVED', decided_by_user_id='${second.user.id}', decided_run_version=${january.version + 1}, decided_at=now() WHERE id='${waiting}'`), /PAYROLL_REVERSAL_IN_LEDGER/);
    assert.equal((await step(january, 'reverse', nancy, evidence((await paymentOf(january, both.employee.id)).id), 409)).code, 'PAYROLL_REVERSAL_IN_LEDGER');
    await step(january, 'reversal_reject', second, { reversalId: waiting, note: 'Already in the accounts' });
    await db.rolePermission.deleteMany({ where: { role: { companyId: company.id }, permission: { permissionCode: { startsWith: 'accounting.entry.' } } } });
    console.log('PAYROLL_POLICY_NATIVE_PASS');
  } finally { await app.close(); }
});
