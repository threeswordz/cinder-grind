import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { NestFactory } from '@nestjs/core';

import { AppModule } from '../app.module';
import { securityHeadersMiddleware } from '../common/security-headers';
import { ProblemDetailsFilter } from '../common/problem-details.filter';
import { PrismaService } from '../prisma/prisma.service';
import { materialRequestFixture } from './material-request-test-fixture';

// Owner decision D14 (#590 R3-1): the Storekeeper records a posted delivery for a recipient who has left.
test('a departed recipient delivery is recorded by the Storekeeper without restoring that person', async () => {
    const oldStorage = process.env.STORAGE_ROOT, storage = await mkdtemp(path.join(tmpdir(), 'erp-material-behalf-'));
    process.env.STORAGE_ROOT = storage;
    const db = new PrismaService();
    await db.$connect();
    const app = await NestFactory.create(AppModule, { logger: false });
    app.setGlobalPrefix('api/v1');
    app.use(securityHeadersMiddleware(false));
    app.useGlobalFilters(new ProblemDetailsFilter());
    await app.listen(0, '127.0.0.1');
    try {
        const f = await materialRequestFixture(db), base = await app.getUrl() + '/api/v1', root = '/inventory/material-requests';
        type Actor = typeof f.store;
        const raw = async (actor: Actor, url: string, body?: unknown) => {
            const r = await fetch(base + url, { method: body === undefined ? 'GET' : 'POST', headers: { Cookie: 'erp_session=' + actor.session.sessionToken, 'x-csrf-token': actor.session.csrfToken, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
            return { status: r.status, body: await r.json() as any };
        };
        const call = async (actor: Actor, url: string, status = 200, body?: unknown) => {
            const r = await raw(actor, url, body);
            assert.equal(r.status, status, url + ' ' + JSON.stringify(r.body).slice(0, 400));
            return r.body.data ?? r.body;
        };
        const effects = async () => ({ stock: await db.stockTransaction.count(), payments: await db.payment.count(), directCosts: await db.directCostPosting.count(), issues: await db.materialIssue.count() });
        const created = await call(f.store, root, 201, f.input()), requestId = created.id, url = root + '/' + requestId;
        const view = () => call(f.store, url);
        const lineId = (await view()).lines[0].id;
        const links: string[] = [];
        for (const quantity of ['6', '2']) {
            const issue = await f.issue(quantity);
            await call(f.store, url + '/issue-links', 201, { requestKey: randomUUID(), expectedVersion: (await view()).version, requestLineId: lineId, materialIssueItemId: issue.items[0]!.id, reason: 'Posted issue' });
        }
        for (const link of (await view()).lines[0].issueLinks) links.push(link.id);
        const documentId = (await f.upload(requestId)).id;
        const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date());
        const lastDay = new Date(Date.parse(today + 'T00:00:00Z') - 86_400_000).toISOString().slice(0, 10);
        const receipt = async (issueLinkId: string, extra = {}) => ({ requestKey: randomUUID(), expectedVersion: (await view()).version, issueLinkId, recipientEmployeeId: f.foreman.employee.id, issuerEmployeeId: f.store.employee.id,
            receivedAt: lastDay + 'T03:00:00.000Z', documentId, signedEvidenceConfirmed: true, supersedesReceiptId: null, reason: 'Recipient left before signing in ERP', onBehalf: true, ...extra });
        const receipts = url + '/receipts', first = links[0]!, second = links[1]!;

        // While the recipient is still on the Project the ordinary record applies.
        const storekeeper = await db.role.create({ data: { companyId: f.company.id, roleCode: 'STOREKEEPER', roleName: 'Synthetic Storekeeper' } });
        await db.userRole.create({ data: { companyId: f.company.id, userId: f.store.user.id, roleId: storekeeper.id } });
        assert.equal((await call(f.store, receipts, 422, await receipt(first))).code, 'MATERIAL_REQUEST_RECIPIENT_CURRENT');
        const membership = await db.projectMember.findFirstOrThrow({ where: { projectId: f.project.id, employeeId: f.foreman.employee.id } });
        await db.projectMember.update({ where: { id: membership.id }, data: { endDate: new Date(lastDay) } });
        const sessionsBefore = await db.userSession.count({ where: { userId: f.foreman.user.id } });
        const offered = async (actor: Actor) => (await call(actor, url)).lines[0].issueLinks.map((x: any) => x.departedRecipient?.id ?? null);
        assert.deepEqual(await offered(f.store), [f.foreman.employee.id, f.foreman.employee.id]);
        // The defect: after the last day nobody could record it.
        await call(f.store, receipts, 422, await receipt(first, { onBehalf: undefined }));

        // Only the Storekeeper, only for the addressed recipient, only up to the last day, only with the evidence.
        await db.userRole.deleteMany({ where: { userId: f.store.user.id, roleId: storekeeper.id } });
        await call(f.store, receipts, 403, await receipt(first));
        assert.deepEqual(await offered(f.store), [null, null], 'only the Storekeeper is offered the absent person');
        await db.userRole.create({ data: { companyId: f.company.id, userId: f.store.user.id, roleId: storekeeper.id } });
        await call(f.outsider, receipts, 403, await receipt(first));
        await call(f.foreman, receipts, 403, await receipt(first));
        await call(f.store, receipts, 422, await receipt(first, { recipientEmployeeId: f.store.employee.id }));
        await call(f.store, receipts, 422, await receipt(first, { receivedAt: new Date(Date.parse(today + 'T00:00:00+07:00')).toISOString() }));
        await call(f.store, receipts, 422, await receipt(first, { signedEvidenceConfirmed: false }));
        await call(f.store, receipts, 422, await receipt(first, { reason: ' ' }));
        await call(f.store, receipts, 422, await receipt(first, { onBehalf: 'yes' }));
        await call(f.store, receipts, 422, await receipt(first, { issuerEmployeeId: f.foreman.employee.id }));
        const before = await effects(), body = await receipt(first), result = await call(f.store, receipts, 201, body);
        assert.deepEqual(await call(f.store, receipts, 201, body), result);
        await call(f.store, receipts, 409, { ...body, requestKey: randomUUID(), expectedVersion: (await view()).version });
        assert.deepEqual(await effects(), before, 'recording a receipt never moves stock or money');
        const detail = await view(), link = detail.lines[0].issueLinks.find((x: any) => x.id === first), recorded = link.receipts[0];
        assert.deepEqual([recorded.onBehalf, recorded.recipientEmployeeId, recorded.recipient.employeeName, recorded.recordedBy.displayName, detail.lines[0].acknowledgedQuantity],
            [true, f.foreman.employee.id, f.foreman.employee.employeeName, f.store.user.displayName, '6.0000']);
        // Nothing about the departed person comes back.
        assert.deepEqual(await db.projectMember.findMany({ where: { employeeId: f.foreman.employee.id }, select: { id: true, isActive: true, endDate: true } }), [{ id: membership.id, isActive: true, endDate: new Date(lastDay) }]);
        assert.equal(await db.userSession.count({ where: { userId: f.foreman.user.id } }), sessionsBefore);

        // The database holds the same rule for direct writes.
        const doc = await db.document.findUniqueOrThrow({ where: { id: documentId } });
        const row = (id: string, recordedByUserId = f.store.user.id) => ({ id, requestId, issueLinkId: second, recipientEmployeeId: f.foreman.employee.id, issuerEmployeeId: f.store.employee.id, receivedAt: new Date(lastDay + 'T03:00:00Z'),
            documentId, evidenceChecksum: doc.checksum!, signedEvidenceConfirmed: true, reason: 'Direct', recordedByUserId });
        const marker = (receiptId: string, recordedByUserId = f.store.user.id) => ({ receiptId, companyId: f.company.id, recipientEmployeeId: f.foreman.employee.id, recordedByUserId });
        await assert.rejects(db.materialRequestReceipt.create({ data: row(randomUUID()) }), /receipt actor\/source invalid/);
        const other = randomUUID();
        await assert.rejects(db.$transaction([db.materialRequestReceiptBehalf.create({ data: marker(other, f.manager.user.id) }), db.materialRequestReceipt.create({ data: row(other, f.manager.user.id) })]), /receipt actor\/source invalid/);
        const direct = (receivedAt: Date) => { const id = randomUUID(); return db.$transaction([db.materialRequestReceiptBehalf.create({ data: marker(id) }), db.materialRequestReceipt.create({ data: { ...row(id), receivedAt } })]); };
        await assert.rejects(direct(new Date(today + 'T00:00:00+07:00')), /receipt actor\/source invalid/, 'not after the last day');
        await db.projectMember.update({ where: { id: membership.id }, data: { endDate: null } });
        await assert.rejects(direct(new Date(lastDay + 'T03:00:00Z')), /receipt actor\/source invalid/, 'not while the recipient is still on the Project');
        await db.projectMember.update({ where: { id: membership.id }, data: { endDate: new Date(lastDay) } });
        await assert.rejects(db.materialRequestReceiptBehalf.create({ data: marker(randomUUID()) }), /Foreign key|foreign key/);
        await assert.rejects(db.materialRequestReceiptBehalf.create({ data: marker(recorded.id) }), /MATERIAL_REQUEST_BEHALF_IMMUTABLE/);
        await assert.rejects(db.materialRequestReceiptBehalf.update({ where: { receiptId: recorded.id }, data: { recordedByUserId: f.manager.user.id } }), /MATERIAL_REQUEST_BEHALF_IMMUTABLE/);
        await assert.rejects(db.materialRequestReceiptBehalf.delete({ where: { receiptId: recorded.id } }), /MATERIAL_REQUEST_BEHALF_IMMUTABLE/);

        // An employee who was deactivated has also left; two recordings at once keep one.
        await db.projectMember.update({ where: { id: membership.id }, data: { endDate: null } });
        await db.employee.update({ where: { id: f.foreman.employee.id }, data: { isActive: false } });
        const twins = await Promise.all([await receipt(second), await receipt(second)].map(data => raw(f.store, receipts, data)));
        assert.deepEqual(twins.map(x => x.status).sort(), [201, 409]);
        assert.equal(await db.materialRequestReceipt.count({ where: { issueLinkId: second } }), 1);
        assert.equal((await db.employee.findUniqueOrThrow({ where: { id: f.foreman.employee.id } })).isActive, false);
        console.log('MATERIAL_BEHALF_NATIVE_PASS');
    } finally {
        await app.close();
        await db.$disconnect();
        if (oldStorage === undefined) delete process.env.STORAGE_ROOT; else process.env.STORAGE_ROOT = oldStorage;
        await rm(storage, { recursive: true, force: true });
    }
});
