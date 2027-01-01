import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { NestFactory } from '@nestjs/core';

import { AppModule } from '../app.module';
import { SessionService } from '../auth/session.service';
import { PrismaService } from '../prisma/prisma.service';
import { subcontractPhysicalFixture } from '../subcontracts/subcontract-physical-test-fixture';

test('ACC11.2 a subcontractor certificate is paid by its approved instalments', async () => {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl(), db = app.get(PrismaService), sessions = app.get(SessionService), f = await subcontractPhysicalFixture(db);
    const pay = 'finance.payment.', plan = 'finance.payment_plan.';
    await f.grant(f.porn.role.id, ['documents.document.view', pay + 'view', pay + 'create', pay + 'edit', pay + 'submit', plan + 'view', plan + 'manage', 'finance.supplier_invoice.view']);
    await f.grant(f.ben.role.id, [plan + 'view', plan + 'confirm']);
    await f.grant(f.nancy.role.id, [pay + 'view', pay + 'approve', pay + 'reject', pay + 'cancel', plan + 'view', plan + 'approve', 'finance.supplier_invoice.view']);
    type Session = { cookie: string; csrf: string };
    const login = async (actor: typeof f.maker): Promise<Session> => { const issued = await sessions.create(actor.user); return { cookie: 'erp_session=' + issued.sessionToken, csrf: issued.csrfToken }; };
    const [maker, ben, porn, nancy] = await Promise.all([f.maker, f.ben, f.porn, f.nancy].map(login));
    async function call(actor: Session, path: string, status = 200, body?: unknown): Promise<any> {
      const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { cookie: actor.cookie, 'x-csrf-token': actor.csrf, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const result = await response.json() as any;
      assert.equal(response.status, status, path + ' ' + JSON.stringify(result).slice(0, 400));
      return result.data ?? result;
    }
    // A real certificate: claim, physical acceptance, certification and approval. Net THB 95.00 after retention.
    const sc = '/subcontracts', ph = sc + '/physical';
    await call(ben!, ph + '/projects/' + f.project.id + '/enable', 201, { requestKey: randomUUID(), reason: 'New isolated physical fixture only' });
    const claim = await call(maker!, sc + '/agreements/' + f.agreement.id + '/claims', 201, { periodStart: '2026-02-01', periodEnd: '2026-02-20' });
    const claimPath = sc + '/claims/' + claim.id, physicalPath = ph + '/claims/' + claim.id;
    const line = await call(maker!, claimPath + '/lines', 201, { amount: '1000.00' });
    const upload = new FormData(); upload.set('documentTypeId', f.documentType.id); upload.set('file', new Blob(['%PDF-1.4 isolated M6-04 financial evidence'], { type: 'application/pdf' }), 'acceptance.pdf');
    const uploaded = await fetch(base + '/documents/projects/' + f.project.id + '/targets/SUBCONTRACT_CLAIM/' + claim.id, { method: 'POST', headers: { Cookie: maker!.cookie, 'x-csrf-token': maker!.csrf }, body: upload });
    assert.equal(uploaded.status, 201); const documentId = (await uploaded.json() as any).data.id;
    const observationId = randomUUID();
    await call(maker!, physicalPath + '/capture', 201, { requestKey: randomUUID(), expectedVersion: 1, reason: 'Measured work', observations: [{ id: observationId, claimLineId: line.id, basis: 'MEASURED', item: 'Installed work', location: 'Area A', quantity: '10', uomId: f.uom.id, progressPercent: '80', reason: 'Measured fixture', documentIds: [documentId] }] });
    await call(maker!, claimPath + '/submit', 201, { actionKey: randomUUID(), expectedPhysicalVersion: 2 });
    const submitted = await call(ben!, physicalPath);
    await call(ben!, physicalPath + '/decide', 201, { requestKey: randomUUID(), expectedVersion: 2, sourceDigest: submitted.submission.sourceDigest, reason: 'Eight accepted, two held', decisions: [{ observationId, acceptedQuantity: '8', acceptedAmount: '100.00', heldDisposition: 'REWORK', reason: 'Two remain held' }] });
    const cert = await call(porn!, claimPath + '/certifications', 201, { certifiedGross: '100.00' });
    const certPath = sc + '/certifications/' + cert.id;
    await call(porn!, certPath + '/submit', 201, { workflowCode: f.workflow.workflowCode, actionKey: randomUUID() });
    await call(nancy!, certPath + '/approve', 201, { actionKey: randomUUID(), comment: 'Independent fixture approval' });

    const workflow = await db.approvalWorkflow.create({ data: { companyId: f.company.id, entityType: 'PAYMENT', workflowCode: 'PLAN-PAY', workflowName: 'Synthetic', steps: { create: [{ stepNo: 1, stepName: 'Finance', requiredApprovals: 1, stepRoles: { create: [{ roleId: f.nancy.role.id }] } }] } } });
    const path = '/finance/projects/' + f.project.id + '/payment-plans', proof = await db.document.create({ data: { companyId: f.company.id, documentTypeId: f.documentType.id, fileName: 'agreement.pdf', storageProvider: 'LOCAL', storageKey: randomUUID(), mimeType: 'application/pdf',
      fileSizeBytes: 1, uploadedByUserId: f.porn.user.id, checksum: 'b'.repeat(64), links: { create: { entityType: 'PROJECT', entityId: f.project.id, linkedByUserId: f.porn.user.id } } } });
    const form = (amounts: string[], extra = {}) => ({ requestKey: randomUUID(), certificationId: cert.id, conditions: 'Two parts', instalments: amounts.map((amount, i) => ({ amount, dueDate: '2026-0' + (i + 3) + '-10' })),
      evidence: ['CONTRACT', 'CREDITOR_CONFIRMATION'].map(kind => ({ kind, documentId: proof.id })), ...extra });
    const offered = (await call(porn!, path)).bills;
    assert.deepEqual([offered.length, offered[0].kind, offered[0].id, offered[0].party, Number(offered[0].unpaidAmount)], [1, 'SUBCONTRACT', cert.id, 'Synthetic subcontractor', 95]);
    await call(porn!, path, 422, form(['50.00', '45.00'], { supplierInvoiceId: randomUUID() })); await call(porn!, path, 422, form(['50.00', '45.00'], { certificationId: undefined })); await call(porn!, path, 422, form(['50.00', '45.00'], { certificationId: randomUUID() }));
    assert.equal((await call(porn!, path, 409, form(['50.00', '50.00']))).code, 'PAYMENT_PLAN_TOTAL_MISMATCH');
    const step = (row: any, name: string, who: Session, extra = {}, status = 201) => call(who, '/finance/payment-plans/' + row.id + '/' + name, status, { requestKey: randomUUID(), expectedVersion: row.version, ...extra });
    let one = await call(porn!, path, 201, form(['50.00', '45.00']));
    assert.equal((await call(porn!, path, 409, form(['50.00', '45.00']))).code, 'PAYMENT_PLAN_EXISTS');
    one = await step(one, 'confirm', ben!); one = await step(one, 'record', porn!); one = await step(one, 'approve', nancy!);
    assert.deepEqual([one.state, one.bill.kind, one.bill.number], ['APPROVED', 'SUBCONTRACT', cert.certificationNumber]);

    // The certificate cannot be paid around its plan, in the service or directly in the database.
    const outside = await call(porn!, '/finance/projects/' + f.project.id + '/payments', 201, { direction: 'OUTBOUND', paymentDate: '2026-03-10', subcontractorId: f.agreement.subcontractorId, amount: '5.00', createKey: randomUUID() });
    await call(porn!, '/finance/payments/' + outside.id + '/allocations', 201, { targetType: 'SUBCONTRACT_CERTIFICATION', targetId: cert.id, amount: '5.00', actionKey: randomUUID() });
    assert.equal((await call(porn!, '/finance/payments/' + outside.id + '/submit', 409, { workflowCode: workflow.workflowCode, actionKey: randomUUID() })).code, 'PAYMENT_PLAN_APPLIES');
    await assert.rejects(db.payment.update({ where: { id: outside.id }, data: { state: 'SUBMITTED' } }), /PAYMENT_PLAN_APPLIES/);
    const allocation = await db.subcontractPaymentAllocation.findFirstOrThrow({ where: { paymentId: outside.id } });
    await call(porn!, '/finance/payments/' + outside.id + '/allocations/' + allocation.id + '/remove', 201, { targetType: 'SUBCONTRACT_CERTIFICATION', actionKey: randomUUID() });

    // Each instalment is an ordinary subcontractor payment with a fixed amount; its agreed date needs no urgent reason.
    const due = (await call(porn!, '/finance/payment-calendar')).items;
    assert.deepEqual(due.map((x: any) => [x.kind, x.party, x.amount, x.payOn]), [['INSTALMENT', 'Synthetic subcontractor', '50.00', '2026-03-10'], ['INSTALMENT', 'Synthetic subcontractor', '45.00', '2026-04-10']]);
    for (const [i, left] of [[0, 45], [1, 0]] as const) {
      one = await step(one, 'pay', porn!, { instalmentId: one.instalments[i].id, date: '2026-0' + (i + 3) + '-10', paymentMethod: 'Bank transfer' });
      const id = one.instalments[i].payment.id;
      await assert.rejects(db.payment.update({ where: { id }, data: { amount: '60.00' } }), /PAYMENT_PLAN_PAYMENT_INVALID/);
      await call(porn!, '/finance/payments/' + id + '/submit', 201, { workflowCode: workflow.workflowCode, actionKey: randomUUID() });
      await call(nancy!, '/finance/payments/' + id + '/approve', 201, { actionKey: randomUUID() });
      const paid = await db.subcontractPaymentAllocation.aggregate({ where: { subcontractCertificationId: cert.id, payment: { state: 'APPROVED' } }, _sum: { allocatedAmount: true } });
      assert.equal(95 - Number(paid._sum.allocatedAmount), left);
    }
    assert.deepEqual([(await call(porn!, path)).bills.length, (await call(porn!, '/finance/payment-calendar')).items.length], [0, 0]);
    // Each approved subcontractor payment is one ledger movement; the unapproved one is none.
    const moved = await db.$queryRaw<Array<{ kind: string; amount: unknown }>>`SELECT kind,amount FROM public.ledger_movements(${f.company.id}::uuid,'2026-01-01'::date,'2026-12-31'::date) ORDER BY occurred_on`;
    assert.deepEqual(moved.map(row => [row.kind, Number(row.amount)]), [['SUBCONTRACTOR_PAID', 50], ['SUBCONTRACTOR_PAID', 45]]);
    // Owner decision D12: a live payment plan is cancelled before its certificate is reversed.
    for (const item of one.instalments) await call(nancy!, '/finance/payments/' + item.payment.id + '/cancel', 201, { actionKey: randomUUID(), reason: 'Synthetic bounce' });
    assert.equal((await call(porn!, '/finance/payment-calendar')).items.filter((x: any) => x.kind === 'INSTALMENT').length, 2);
    await f.grant(f.nancy.role.id, ['subcontracts.certification.reverse']);
    const reversal = { actionKey: randomUUID(), reason: 'Synthetic wrong measurement' };
    assert.equal((await call(nancy!, certPath + '/reverse', 409, reversal)).code, 'SUBCONTRACT_CERTIFICATION_LIVE_PAYMENT_PLAN');
    await assert.rejects(db.subcontractCertification.update({ where: { id: cert.id }, data: { state: 'REVERSED', reversedByUserId: f.nancy.user.id, reversedAt: new Date(), reversalReason: 'Direct' } }), /SUBCONTRACT_CERTIFICATION_LIVE_PAYMENT_PLAN/);
    assert.deepEqual(await db.subcontractCertification.findUniqueOrThrow({ where: { id: cert.id }, select: { state: true, reversedAt: true } }), { state: 'APPROVED', reversedAt: null });
    assert.equal(await db.auditLog.count({ where: { entityId: cert.id, action: 'REVERSE' } }), 0);
    // Cancelling the plan and reversing at the same moment never leaves a live plan on a reversed certificate.
    const [cancelled, raced] = await Promise.all([
      fetch(base + '/finance/payment-plans/' + one.id + '/cancel', { method: 'POST', headers: { cookie: ben!.cookie, 'x-csrf-token': ben!.csrf, 'content-type': 'application/json' }, body: JSON.stringify({ requestKey: randomUUID(), expectedVersion: one.version, reason: 'Certificate is wrong' }) }),
      fetch(base + certPath + '/reverse', { method: 'POST', headers: { cookie: nancy!.cookie, 'x-csrf-token': nancy!.csrf, 'content-type': 'application/json' }, body: JSON.stringify(reversal) })]);
    assert.equal(cancelled.status, 201);
    assert.ok([201, 409].includes(raced.status), String(raced.status));
    if (raced.status === 409) await call(nancy!, certPath + '/reverse', 201, reversal);
    // The same request again changes nothing.
    await call(nancy!, certPath + '/reverse', 201, reversal);
    assert.equal(await db.auditLog.count({ where: { entityId: cert.id, action: 'REVERSE' } }), 1);
    assert.equal((await db.paymentPlan.findUniqueOrThrow({ where: { id: one.id } })).state, 'CANCELLED');
    assert.deepEqual((await call(porn!, '/finance/payment-calendar')).items, []);
    assert.equal((await call(porn!, path, 422, form(['50.00', '45.00']))).code !== undefined, true);
    await assert.rejects(db.paymentPlan.create({ data: { companyId: f.company.id, projectId: f.project.id, certificationId: cert.id, amount: '10.00', conditions: 'x', preparedByUserId: f.porn.user.id } }), /PAYMENT_PLAN_INVALID/);

    // The corrected certificate takes its own plan; the two are never both owed.
    const again = await call(maker!, claimPath + '/replacements', 201, {}), againPath = sc + '/claims/' + again.id, againPhysical = ph + '/claims/' + again.id;
    const againLine = await call(maker!, againPath + '/lines', 201, { amount: '1000.00' });
    const againUpload = new FormData(); againUpload.set('documentTypeId', f.documentType.id); againUpload.set('file', new Blob(['%PDF-1.4 isolated corrected evidence'], { type: 'application/pdf' }), 'corrected.pdf');
    const againFile = await fetch(base + '/documents/projects/' + f.project.id + '/targets/SUBCONTRACT_CLAIM/' + again.id, { method: 'POST', headers: { Cookie: maker!.cookie, 'x-csrf-token': maker!.csrf }, body: againUpload });
    assert.equal(againFile.status, 201);
    const againObservation = randomUUID(), againVersion = (await call(maker!, againPhysical)).version ?? 1;
    await call(maker!, againPhysical + '/capture', 201, { requestKey: randomUUID(), expectedVersion: againVersion, reason: 'Corrected measurement', observations: [{ id: againObservation, claimLineId: againLine.id, basis: 'MEASURED', item: 'Installed work', location: 'Area A', quantity: '8', uomId: f.uom.id, progressPercent: '80', reason: 'Corrected fixture', documentIds: [(await againFile.json() as any).data.id] }] });
    await call(maker!, againPath + '/submit', 201, { actionKey: randomUUID(), expectedPhysicalVersion: againVersion + 1 });
    const resubmitted = await call(ben!, againPhysical);
    await call(ben!, againPhysical + '/decide', 201, { requestKey: randomUUID(), expectedVersion: againVersion + 1, sourceDigest: resubmitted.submission.sourceDigest, reason: 'Corrected', decisions: [{ observationId: againObservation, acceptedQuantity: '8', acceptedAmount: '80.00', reason: 'All accepted' }] });
    const next = await call(porn!, againPath + '/certifications', 201, { certifiedGross: '80.00' }), nextPath = sc + '/certifications/' + next.id;
    await call(porn!, nextPath + '/submit', 201, { workflowCode: f.workflow.workflowCode, actionKey: randomUUID() });
    await call(nancy!, nextPath + '/approve', 201, { actionKey: randomUUID(), comment: 'Independent fixture approval' });
    const offeredNext = (await call(porn!, path)).bills;
    assert.deepEqual(offeredNext.map((x: any) => [x.id, Number(x.unpaidAmount)]), [[next.id, 76]]);
    let second = await call(porn!, path, 201, form(['40.00', '36.00'], { certificationId: next.id }));
    // A plan that is only prepared also holds the reversal, and reversal against a new plan is serialized.
    assert.equal((await call(nancy!, nextPath + '/reverse', 409, { actionKey: randomUUID(), reason: 'x' })).code, 'SUBCONTRACT_CERTIFICATION_LIVE_PAYMENT_PLAN');
    second = await step(second, 'cancel', porn!, { reason: 'Prepare again' });
    const plans = () => fetch(base + path, { method: 'POST', headers: { cookie: porn!.cookie, 'x-csrf-token': porn!.csrf, 'content-type': 'application/json' }, body: JSON.stringify(form(['40.00', '36.00'], { certificationId: next.id })) });
    const [made, undone] = await Promise.all([plans(), fetch(base + nextPath + '/reverse', { method: 'POST', headers: { cookie: nancy!.cookie, 'x-csrf-token': nancy!.csrf, 'content-type': 'application/json' }, body: JSON.stringify({ actionKey: randomUUID(), reason: 'Raced reversal' }) })]);
    const state = (await db.subcontractCertification.findUniqueOrThrow({ where: { id: next.id } })).state, live = await db.paymentPlan.count({ where: { certificationId: next.id, state: { not: 'CANCELLED' } } });
    assert.ok(state === 'APPROVED' && live === 1 && made.status === 201 && undone.status === 409 || state === 'REVERSED' && live === 0 && undone.status === 201 && made.status >= 409, [state, live, made.status, undone.status].join());
    const scope = { companyId: f.company.id, projectId: f.project.id, amount: '10.00', conditions: 'x', preparedByUserId: f.porn.user.id };
    await assert.rejects(db.paymentPlan.create({ data: scope }), /PAYMENT_PLAN_INVALID|payment_plans_target_check/);
    await assert.rejects(db.paymentPlan.update({ where: { id: one.id }, data: { version: one.version + 2, certificationId: null } }), /PAYMENT_PLAN_TRANSITION_INVALID/);
    // Other tests check that no role holds plan rights by default; drop this test's synthetic grants.
    await db.rolePermission.deleteMany({ where: { role: { companyId: f.company.id }, permission: { permissionCode: { startsWith: plan } } } });
    console.log('CERTIFICATE_PLAN_NATIVE_PASS');
  } finally { await app.close(); }
});
