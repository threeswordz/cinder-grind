import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Prisma, PrismaClient } from '@prisma/client';

import { AppModule } from '../app.module';
import { XpHeldRuntimeModule } from '../authorization/xp-held-runtime.module';
import { ProblemDetailsFilter } from '../common/problem-details.filter';
import { receivingFixture } from '../inventory/receiving-test-fixture';
import { PrismaService } from '../prisma/prisma.service';
import { SchedulingProgressService } from '../scheduling/scheduling-progress.service';
import { withXpAuthorityRead, withXpCheckCredentials } from '../authorization/xp-authority-transaction';
import { currentRequest, requestContext, setRequestActor } from './request-actor';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const until = (moment: Date, extra = 400) => sleep(Math.max(0, moment.getTime() - Date.now()) + extra);
const soon = (ms: number) => new Date(Date.now() + ms);

type Actor = { employeeId: string; userId: string; session: { sessionId: string; sessionToken: string; csrfToken: string } };

// The served application plus the held XP routes, so that every upload route exists.
@Module({ imports: [AppModule, XpHeldRuntimeModule] })
class EveryRoute {}

// DEC-047 clarification (#414 8209088668): an ordinary authenticated change that has not committed by the
// confirmed departure cutoff rolls back, and confirmation serializes against that person's commit in progress.
// Disposable test database only: the connected login creates and drops its own restricted role.
test('F3-2 the departure cutoff holds at commit, through real HTTP with a restricted login', { timeout: 480_000 }, async t => {
  const ownerUrl = process.env.DATABASE_URL!, target = new URL(ownerUrl);
  assert.ok(['localhost', '127.0.0.1'].includes(target.hostname));
  const owner = new PrismaService(), blocker = new PrismaClient();
  await owner.$connect();
  const tag = randomUUID().replaceAll('-', '').slice(0, 12), code = (prefix: string) => (prefix + tag).toUpperCase(), login = 'syn_inflight_' + tag, secret = randomBytes(24).toString('hex');
  const restrictedUrl = new URL(ownerUrl); restrictedUrl.username = login; restrictedUrl.password = secret;
  const relinker = new PrismaClient({ datasourceUrl: restrictedUrl.toString() });
  await owner.$executeRawUnsafe(`CREATE ROLE ${login} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${secret}'`);
  const storage = await mkdtemp(join(tmpdir(), 'cutoff-inflight-')), previousStorage = process.env.STORAGE_ROOT;
  process.env.STORAGE_ROOT = storage;
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  const logins = [login];
  try {
    for (const grant of [`GRANT USAGE ON SCHEMA public TO ${login}`, `GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ${login}`,
      `GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO ${login}`,
      `GRANT EXECUTE ON FUNCTION public.xp_authority_epoch_shared(uuid), public.xp_authority_epoch_advance(uuid), public.xp_check_security_invalidate(uuid,uuid,uuid,uuid,public.xp_check_security_scope), public.xp_session_effective_expiry(uuid,uuid,uuid) TO ${login}`]) await owner.$executeRawUnsafe(grant);
    const bind = 'public.xp_access_cutoff_bind(uuid,uuid,uuid)';
    if ((await owner.$queryRaw<{ present: boolean }[]>`SELECT to_regprocedure(${bind}) IS NOT NULL AS present`)[0]!.present)
      await owner.$executeRawUnsafe(`GRANT EXECUTE ON FUNCTION ${bind} TO ${login}`);

    const f = await receivingFixture(owner), companyId = f.company.id;
    process.env.DATABASE_URL = restrictedUrl.toString();
    app = await NestFactory.create(EveryRoute, { logger: false });
    app.setGlobalPrefix('api/v1'); app.useGlobalFilters(new ProblemDetailsFilter());
    // A pipe runs after the guards and any multipart parsing, immediately before the handler.
    const reached: (string | undefined)[] = [];
    app.useGlobalPipes({ transform: (value: unknown) => { reached.push(currentRequest()?.actor?.userId); return value; } });
    await app.listen(0, '127.0.0.1');
    process.env.DATABASE_URL = ownerUrl;
    const base = await app.getUrl() + '/api/v1';
    const served = app.get(PrismaService);
    assert.equal((await served.$queryRaw<{ name: string }[]>`SELECT session_user::text AS name`)[0]!.name, login, 'fixture: HTTP runs on the restricted login');

    let serial = 0;
    const actor = async (codes: string[], roleId?: string, member = true): Promise<Actor> => {
      const label = 'L' + (++serial) + tag;
      const employee = await owner.employee.create({ data: { companyId, employeeCode: label, employeeName: label } });
      const user = await owner.user.create({ data: { companyId, employeeId: employee.id, email: label + '@example.invalid', displayName: label, passwordHash: 'synthetic-not-a-login' } });
      if (!roleId) {
        const role = await owner.role.create({ data: { companyId, roleCode: 'SYN_' + label.toUpperCase(), roleName: label } });
        const permissions = await owner.permission.findMany({ where: { permissionCode: { in: codes } } });
        assert.equal(permissions.length, codes.length, codes.join());
        await owner.rolePermission.createMany({ data: permissions.map(p => ({ roleId: role.id, permissionId: p.id })) });
        roleId = role.id;
      }
      await owner.userRole.create({ data: { companyId, userId: user.id, roleId } });
      if (member) await owner.projectMember.create({ data: { projectId: f.project.id, employeeId: employee.id, projectRole: label } });
      return { employeeId: employee.id, userId: user.id, session: await f.sessions.create(user) };
    };
    const maker = await actor(['hr.employment.view']), confirmer = await actor(['hr.departure.access']);

    // The ACCESS step's writes as identity and HR make them: fence, confirmation, then the open sessions.
    const depart = async (who: Actor, endsAt: Date) => {
      const id = randomUUID();
      await owner.hrDeparture.create({ data: { id, companyId, employeeId: who.employeeId, endsAt, reason: 'Synthetic', makerUserId: maker.userId } });
      return id;
    };
    const confirm = (id: string, who: Actor, endsAt: Date, holdSeconds = 0) => owner.$transaction(async tx => {
      await tx.$queryRaw`SELECT public.xp_authority_epoch_advance(${companyId}::uuid) AS epoch`;
      await tx.hrDeparture.update({ where: { id }, data: { version: 2, accessByUserId: confirmer.userId, accessAt: new Date() } });
      await tx.userSession.updateMany({ where: { userId: who.userId, revokedAt: null, expiresAt: { gt: endsAt } }, data: { expiresAt: endsAt } });
      if (holdSeconds) await tx.$executeRawUnsafe(`SELECT pg_sleep(${holdSeconds})`);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000, maxWait: 10_000 });
    const leaving = async (who: Actor, ms: number) => { const endsAt = soon(ms); await confirm(await depart(who, endsAt), who, endsAt); return endsAt; };

    const call = async (who: Actor, path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => {
      const form = body instanceof FormData;
      const response = await fetch(base + path, { method, headers: { Cookie: 'erp_session=' + who.session.sessionToken, 'x-csrf-token': who.session.csrfToken,
        ...(body === undefined || form ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: form ? body : JSON.stringify(body) }) });
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : null };
    };
    const ok = async (who: Actor, path: string, body?: unknown, status = body === undefined ? 200 : 201) => {
      const result = await call(who, path, body);
      assert.equal(result.status, status, path + ' ' + JSON.stringify(result.body));
      return result.body.data;
    };

    // Holds every new audit row, so a request stops inside its own transaction.
    const holdAudit = async () => {
      let release = () => {}, ready = () => {};
      const held = new Promise<void>(resolve => { release = resolve; }), taken = new Promise<void>(resolve => { ready = resolve; });
      const done = blocker.$transaction(async tx => { await tx.$executeRawUnsafe('LOCK TABLE audit_logs IN EXCLUSIVE MODE'); ready(); await held; }, { timeout: 90_000, maxWait: 10_000 });
      await taken;
      return async () => { release(); await done; };
    };
    const waiting = async (event: 'Lock' | 'PgSleep', user = login) => {
      for (let i = 0; i < 250; i++) {
        const [row] = await owner.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename=${user} AND (wait_event_type=${event} OR wait_event=${event})`;
        if (row!.n > 0) return;
        await sleep(20);
      }
      assert.fail('fixture: the request never waited on ' + event);
    };
    const held = async <T>(send: () => Promise<T>, during: () => Promise<unknown>) => {
      const release = await holdAudit();
      let pending: Promise<T> | undefined;
      try { pending = send(); await waiting('Lock'); await during(); }
      finally { await release(); }
      return pending!;
    };
    // A commit that takes this long, as a slow deferred check would.
    const slowCommit = async (seconds: number, run: () => Promise<void>) => {
      const name = 'syn_slow_' + tag;
      await owner.$executeRawUnsafe(`CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(${seconds}); RETURN NULL; END $$`);
      await owner.$executeRawUnsafe(`CREATE CONSTRAINT TRIGGER ${name} AFTER INSERT ON public.audit_logs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.entity_type='ACTIVITY_TYPE') EXECUTE FUNCTION public.${name}()`);
      try { await run(); }
      finally {
        await owner.$executeRawUnsafe(`DROP TRIGGER ${name} ON public.audit_logs`);
        await owner.$executeRawUnsafe(`DROP FUNCTION public.${name}()`);
      }
    };

    const activity = (who: Actor, code: string) => call(who, '/activity-types', { activityTypeCode: code, activityTypeName: 'Synthetic ' + code });
    const activities = async (code: string) => [await owner.activityType.count({ where: { companyId, activityTypeCode: code } }),
      await owner.auditLog.count({ where: { companyId, entityType: 'ACTIVITY_TYPE', newValues: { path: ['activityTypeCode'], equals: code } } })];
    const typist = () => actor(['admin.activity_types.manage']);
    const root = '/inventory/receiving';
    await ok(f.config as unknown as Actor, root + '/projects/' + f.project.id + '/enable', { requestKey: randomUUID(), reason: 'Disposable physical receiving site' });

    const submittedReceipt = async () => {
      const store = f.store as unknown as Actor, jai = f.jai as unknown as Actor;
      const delivery = await ok(store, root + '/deliveries', f.input());
      const detail = () => ok(store, root + '/deliveries/' + delivery.id);
      const command = async (extra = {}) => ({ requestKey: randomUUID(), expectedVersion: (await detail()).version, reason: 'Actual synthetic custody action', ...extra });
      const first = await detail();
      await ok(store, root + '/deliveries/' + delivery.id + '/link-po', await command({ purchaseOrderId: f.po.id, lines: first.lines.map((line: { id: string }) => ({ id: line.id, purchaseOrderLineId: f.po.lines[0]!.id })) }));
      for (const purpose of ['DELIVERY_NOTE', 'RECEIVER_SIGNATURE', 'CONDITION_PHOTO']) {
        const data = new FormData(); data.set('documentTypeId', f.documentType.id);
        data.set('file', new Blob([Buffer.from('%PDF-1.4\nSynthetic ' + purpose)], { type: 'application/pdf' }), purpose + '.pdf');
        const document = await ok(store, '/documents/projects/' + f.project.id + '/targets/RECEIVING_DELIVERY/' + delivery.id, data, 201);
        await ok(store, root + '/deliveries/' + delivery.id + '/evidence', await command({ documentId: document.id, purpose, signedEvidenceConfirmed: purpose === 'RECEIVER_SIGNATURE' }));
      }
      await ok(jai, root + '/deliveries/' + delivery.id + '/check', await command({ decision: 'ACCEPT' }));
      const checked = await detail();
      const receipt = await ok(store, '/inventory/goods-receipts', { projectId: f.project.id, purchaseOrderId: f.po.id, warehouseId: f.warehouse.id, deliveryId: delivery.id, requestKey: randomUUID(), expectedDeliveryVersion: checked.version,
        lines: checked.lines.map((line: { goodQuantity?: string; observedQuantity: string }) => ({ purchaseOrderLineId: f.po.lines[0]!.id, quantity: line.goodQuantity ?? line.observedQuantity })) });
      await ok(store, '/inventory/goods-receipts/' + receipt.id + '/submit', { workflowCode: f.receiptWorkflow.workflowCode });
      return receipt;
    };

    await t.test('a change committed before the cutoff stays', async () => {
      const who = await typist(); await leaving(who, 60_000);
      const result = await held(() => activity(who, code('BEFORE')), () => sleep(200));
      assert.equal(result.status, 201, JSON.stringify(result.body));
      assert.deepEqual(await activities(code('BEFORE')), [1, 1]);
    });

    await t.test('a request begun before the cutoff and finished after it leaves no business or audit row', async () => {
      const who = await typist(), endsAt = await leaving(who, 2_500);
      const result = await held(() => activity(who, code('ACROSS')), () => { assert.ok(Date.now() < endsAt.getTime(), 'fixture: started before the cutoff'); return until(endsAt); });
      assert.equal(result.status, 401, JSON.stringify(result.body));
      assert.deepEqual(await activities(code('ACROSS')), [0, 0]);
    });

    await t.test('a fenced serializable receiving capture that crosses the cutoff leaves nothing', async () => {
      const who = await actor(['inventory.receiving.view', 'inventory.receiving.capture']), endsAt = await leaving(who, 3_000), input = f.input();
      const before = await owner.receivingDelivery.count({ where: { companyId } });
      const result = await held(() => call(who, root + '/deliveries', input), () => { assert.ok(Date.now() < endsAt.getTime(), 'fixture: started before the cutoff'); return until(endsAt); });
      assert.equal(result.status, 401, JSON.stringify(result.body));
      assert.equal(await owner.receivingDelivery.count({ where: { companyId } }), before);
      assert.equal(await owner.auditLog.count({ where: { companyId, actorUserId: who.userId } }), 0);
    });

    await t.test('a receipt approval that crosses the cutoff posts no stock', async () => {
      const receipt = await submittedReceipt();
      const approver = await actor([], f.pm.role.id), endsAt = await leaving(approver, 3_000);
      const stock = () => owner.stockTransaction.count({ where: { companyId } });
      const result = await held(() => call(approver, '/inventory/goods-receipts/' + receipt.id + '/approve', { postKey: randomUUID() }), () => { assert.ok(Date.now() < endsAt.getTime(), 'fixture: started before the cutoff'); return until(endsAt); });
      assert.equal(result.status, 401, JSON.stringify(result.body));
      assert.equal(await stock(), 0);
      const row = await owner.goodsReceipt.findUniqueOrThrow({ where: { id: receipt.id } });
      assert.equal(row.postedAt, null);
      assert.equal(await owner.approvalAction.count({ where: { approvalInstanceId: row.approvalInstanceId!, actionByUserId: approver.userId } }), 0);
      // The same receipt is still approvable by someone who is not leaving.
      await ok(f.pm as unknown as Actor, '/inventory/goods-receipts/' + receipt.id + '/approve', { postKey: randomUUID() });
      assert.ok(await stock() > 0);
    });

    await t.test('a departure confirmed while an unfenced request is open stops that request', async () => {
      const who = await typist(), endsAt = soon(600), id = await depart(who, endsAt);
      const result = await held(() => activity(who, code('DURING')), async () => { await confirm(id, who, endsAt); await until(endsAt); });
      assert.equal(result.status, 401, JSON.stringify(result.body));
      assert.deepEqual(await activities(code('DURING')), [0, 0]);
    });

    await t.test('a departure confirmation waits for that person\'s commit in progress', async () => {
      await slowCommit(3, async () => {
        const who = await typist(), endsAt = soon(20_000), id = await depart(who, endsAt), order: string[] = [];
        const request = activity(who, code('SLOW')).then(result => { order.push('request'); return result; });
        await waiting('PgSleep');
        const confirmation = confirm(id, who, endsAt).then(() => { order.push('confirmation'); });
        const [result] = await Promise.all([request, confirmation]);
        assert.equal(result.status, 201, JSON.stringify(result.body));
        assert.deepEqual(order, ['request', 'confirmation']);
        assert.deepEqual(await activities(code('SLOW')), [1, 1]);
      });
    });

    await t.test('the cutoff reached inside COMMIT aborts it, answers 401 and the pool recovers', async () => {
      await slowCommit(5, async () => {
        const who = await typist(); await leaving(who, 2_500);
        const result = await activity(who, code('COMMIT'));
        assert.equal(result.status, 401, JSON.stringify(result.body));
        assert.deepEqual(await activities(code('COMMIT')), [0, 0]);
      });
      const colleague = await typist();
      for (let i = 0; i < 5; i++) assert.equal((await activity(colleague, code('AFTER' + i))).status, 201);
    });

    await t.test('relinking a signed-in login to a leaver needs the writer fence, caps the session and stops its open request', async () => {
      const leaver = await typist(), loose = await typist(), endsAt = soon(2_500);
      await owner.user.update({ where: { id: leaver.userId }, data: { employeeId: null } });
      await confirm(await depart(leaver, endsAt), leaver, endsAt);
      const relink = (tx: Prisma.TransactionClient) => tx.user.update({ where: { id: loose.userId }, data: { employeeId: leaver.employeeId } });
      await assert.rejects(relink(relinker), /XP_AUTHORITY|25001|42501/);
      const result = await held(() => activity(loose, code('RELINK')), async () => {
        await relinker.$transaction(async tx => { await tx.$queryRaw`SELECT public.xp_authority_epoch_advance(${companyId}::uuid) AS epoch`; await relink(tx); }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        assert.equal((await owner.userSession.findUniqueOrThrow({ where: { id: loose.session.sessionId } })).expiresAt.getTime(), endsAt.getTime());
        await until(endsAt);
      });
      assert.equal(result.status, 401, JSON.stringify(result.body));
      assert.deepEqual(await activities(code('RELINK')), [0, 0]);
    });

    await t.test('a confirmation that wrote no cap changes no session fact; unlinking that leaver stores the confirmed end', async () => {
      const leaver = await typist(), endsAt = soon(60_000), id = await depart(leaver, endsAt);
      const stored = () => owner.userSession.findUniqueOrThrow({ where: { id: leaver.session.sessionId } });
      const before = await stored();
      await owner.hrDeparture.update({ where: { id }, data: { version: 2, accessByUserId: confirmer.userId, accessAt: new Date() } });
      assert.deepEqual(await stored(), before, 'the confirmation only marks the session row as written');
      await owner.user.update({ where: { id: leaver.userId }, data: { employeeId: null } });
      assert.equal((await stored()).expiresAt.getTime(), endsAt.getTime());
    });

    await t.test('a leaver can still sign out and a colleague is untouched', async () => {
      const who = await typist(), colleague = await typist();
      await leaving(who, 60_000);
      const out = await call(who, '/auth/logout', {});
      assert.ok(out.status === 200 || out.status === 201 || out.status === 204, String(out.status));
      assert.equal((await activity(colleague, code('OTHER'))).status, 201);
    });

    const multipart = (field: Record<string, string> = {}, bytes = 3_000_000) => {
      const data = new FormData();
      for (const [name, value] of Object.entries(field)) data.set(name, value);
      data.set('file', new Blob([Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(bytes, 32)])], { type: 'application/pdf' }), 'synthetic.pdf');
      return data;
    };
    const files = async () => (await readdir(storage, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).length;

    await t.test('all eight upload routes still know who is asking after the multipart body is read', async () => {
      const who = await actor(['hr.documents.manage', 'finance.petty_cash.view', 'finance.petty_cash.request', 'finance.borrowing.view', 'documents.document.view', 'documents.document.upload', 'documents.document.link',
        'procurement.po.view', 'procurement.po.edit', 'inventory.receiving.view', 'inventory.receiving.edit', 'inventory.receipt.view', 'site.daily_report.view', 'site.daily_report.edit']);
      const id = randomUUID();
      for (const path of [`/hr/companies/${companyId}/employees/${id}/documents`, `/finance/petty-cash/requests/${id}/files`, '/finance/borrowings/files',
        `/xp/procurement/orders/${id}/dispatch-with-evidence`, `/xp/inventory/roots/${id}/evidence`, `/documents/projects/${f.project.id}`,
        `/documents/projects/${f.project.id}/targets/RECEIVING_DELIVERY/${id}`, `/site-execution/reports/${id}/photos`]) {
        reached.length = 0;
        const result = await call(who, path, multipart({ documentTypeId: f.documentType.id }));
        assert.ok(reached.length > 0, path + ' never reached its handler: ' + result.status + ' ' + JSON.stringify(result.body));
        assert.deepEqual([...new Set(reached)], [who.userId], path);
      }
    });

    await t.test('an upload that crosses the cutoff leaves no record and no stored file', async () => {
      const codes = ['finance.borrowing.view', 'finance.borrowing.prepare', 'documents.document.view', 'documents.document.upload'];
      const stays = await actor(codes), goes = await actor(codes);
      const upload = (who: Actor) => call(who, '/finance/borrowings/files', multipart({ documentTypeId: f.documentType.id }, 200_000));
      const kept = await upload(stays);
      assert.equal(kept.status, 201, JSON.stringify(kept.body));
      const before = [await files(), await owner.document.count({ where: { companyId } }), await owner.borrowingFile.count({ where: { companyId } })];
      const endsAt = await leaving(goes, 3_000);
      const result = await held(() => upload(goes), () => { assert.ok(Date.now() < endsAt.getTime(), 'fixture: started before the cutoff'); return until(endsAt); });
      // The writer lane's own recheck may answer 403 before the commit binding is reached.
      assert.ok(result.status === 401 || result.status === 403, result.status + ' ' + JSON.stringify(result.body));
      assert.deepEqual([await files(), await owner.document.count({ where: { companyId } }), await owner.borrowingFile.count({ where: { companyId } })], before);
    });

    await t.test('sign-in, CSRF rotation and sign-out work over HTTP and record their session changes', async () => {
      const response = await fetch(base + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: f.viewer.user.email, password: f.viewer.password }) });
      assert.ok(response.status === 200 || response.status === 201, String(response.status) + ' ' + await response.clone().text());
      const cookie = response.headers.get('set-cookie')!.split(';')[0]!;
      const csrf = await fetch(base + '/auth/csrf', { headers: { Cookie: cookie } });
      assert.equal(csrf.status, 200, await csrf.clone().text());
      const token = ((await csrf.json()) as { data: { csrfToken: string } }).data.csrfToken;
      const out = await fetch(base + '/auth/logout', { method: 'POST', headers: { Cookie: cookie, 'x-csrf-token': token } });
      assert.ok(out.ok, String(out.status));
      assert.equal((await fetch(base + '/auth/me', { headers: { Cookie: cookie } })).status, 401);
    });

    await t.test('a confirmation already in progress makes the request wait and then refuses it', async () => {
      const who = await typist(), endsAt = soon(800), id = await depart(who, endsAt);
      let confirmation: Promise<unknown> | undefined;
      const result = await held(() => activity(who, code('WAITS')), async () => {
        confirmation = confirm(id, who, endsAt, 2);
        await waiting('PgSleep', decodeURIComponent(target.username)); await until(endsAt, 100);
      });
      await confirmation;
      assert.equal(result.status, 401, JSON.stringify(result.body));
      assert.deepEqual(await activities(code('WAITS')), [0, 0]);
    });

    await t.test('unconfirmed, cancelled and no-employee cases are not stopped', async () => {
      const unconfirmed = await typist(); await depart(unconfirmed, soon(100));
      const cancelled = await typist(), endsAt = soon(60_000), id = await depart(cancelled, endsAt);
      await confirm(id, cancelled, endsAt);
      await owner.hrDeparture.update({ where: { id }, data: { state: 'CANCELLED', decidedByUserId: confirmer.userId, decidedAt: new Date(), note: 'Synthetic', version: 3 } });
      const technical = await typist();
      await owner.user.update({ where: { id: technical.userId }, data: { employeeId: null } });
      await sleep(200);
      for (const [name, who] of [['UNCONFIRMED', unconfirmed], ['CANCELLED', cancelled], ['TECHNICAL', technical]] as const) {
        const result = await activity(who, code(name));
        assert.equal(result.status, 201, name + ' ' + JSON.stringify(result.body));
      }
    });

    // The service's own entry points, on the restricted login, as the request of one person.
    const asRequest = <T>(who: Actor | undefined, work: () => Promise<T>) => new Promise<T>((resolve, reject) => requestContext(null, null, () => {
      if (who) setRequestActor({ companyId, userId: who.userId, sessionId: who.session.sessionId });
      work().then(resolve, reject);
    }));
    const probe = (action: string) => served.$transaction(tx => tx.auditLog.create({ data: { companyId, actorUserId: maker.userId, entityType: 'PROBE', entityId: randomUUID(), action } }));
    const probes = (action: string) => owner.auditLog.count({ where: { companyId, action } });

    await t.test('a request transaction with no identity may read but not write', async () => {
      assert.ok(await asRequest(undefined, () => served.$transaction(tx => tx.company.count())) > 0);
      await assert.rejects(asRequest(undefined, () => probe('NOBODY')), { name: 'ForbiddenException' });
      assert.equal(await probes('NOBODY'), 0);
      await assert.rejects(asRequest(undefined, () => served.$transaction([served.company.count()])), /interactive/);
    });

    await t.test('an older serializable snapshot cannot commit past a confirmation, even after sign-out', async () => {
      for (const signedOut of [false, true]) {
        const who = await typist(), endsAt = soon(60_000), id = await depart(who, endsAt), action = 'STALE_' + signedOut;
        if (signedOut) await owner.userSession.update({ where: { id: who.session.sessionId }, data: { revokedAt: new Date() } });
        await assert.rejects(asRequest(who, () => served.$transaction(async tx => {
          await tx.auditLog.create({ data: { companyId, actorUserId: maker.userId, entityType: 'PROBE', entityId: randomUUID(), action } });
          await confirm(id, who, endsAt);
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })), { code: 'P2034' });
        assert.equal(await probes(action), 0);
      }
    });

    await t.test('the database deadline never weakens a shorter limit, and a read-only transaction is refused only after the cutoff', async () => {
      const who = await typist(), endsAt = await leaving(who, 3_000);
      const timeout = async (tx: Prisma.TransactionClient) => Number((await tx.$queryRaw<{ setting: string }[]>`SELECT setting FROM pg_settings WHERE name='transaction_timeout'`)[0]!.setting);
      const bindAs = (tx: Prisma.TransactionClient) => tx.$queryRaw`SELECT public.xp_access_cutoff_bind(${companyId}::uuid, ${who.userId}::uuid, ${who.session.sessionId}::uuid)::text AS left_ms`;
      await owner.$transaction(async tx => { await bindAs(tx); const armed = await timeout(tx); assert.ok(armed > 0 && armed <= 3_000, String(armed)); });
      await owner.$transaction(async tx => {
        await tx.$executeRawUnsafe(`SET LOCAL transaction_timeout = '1500ms'`);
        await bindAs(tx);
        assert.ok(await timeout(tx) <= 1_500);
      });
      const read = () => owner.$transaction(async tx => { await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY'); await bindAs(tx); return timeout(tx); });
      assert.equal(await read(), 0);
      await until(endsAt);
      await assert.rejects(read(), /HR_ACCESS_ENDED/);
    });

    // The seven decisions whose audit row used to be written after the approval had committed (#414 8209993116).
    const auditRows = (entityId: string) => owner.auditLog.count({ where: { companyId, entityId } });
    const decided = async (instanceId: string, entityId: string) => {
      const instance = await owner.approvalInstance.findUniqueOrThrow({ where: { id: instanceId } });
      return { state: instance.approvalState, step: instance.currentStepNo, actions: await owner.approvalAction.count({ where: { approvalInstanceId: instanceId } }), audits: await auditRows(entityId) };
    };
    const failingAudit = async (entityType: string, action: string, run: () => Promise<void>) => {
      const name = 'syn_fail_' + tag;
      await owner.$executeRawUnsafe(`CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'SYNTHETIC_AUDIT_FAILURE'; END $$`);
      await owner.$executeRawUnsafe(`CREATE TRIGGER ${name} BEFORE INSERT ON public.audit_logs FOR EACH ROW WHEN (NEW.entity_type='${entityType}' AND NEW.action='${action}') EXECUTE FUNCTION public.${name}()`);
      try { await run(); }
      finally {
        await owner.$executeRawUnsafe(`DROP TRIGGER ${name} ON public.audit_logs`);
        await owner.$executeRawUnsafe(`DROP FUNCTION public.${name}()`);
      }
    };
    type Decision = { path: string; entityType: string; action: string; entityId: string; instanceId: string; roleId: string; outcome: string };
    const provesAtomic = async ({ path, entityType, action, entityId, instanceId, roleId, outcome }: Decision) => {
      const decide = (who: Actor) => call(who, path, { comment: 'Synthetic decision' });
      const before = await decided(instanceId, entityId);
      assert.equal(before.state, 'SUBMITTED', path);
      await failingAudit(entityType, action, async () => {
        const result = await decide(await actor([], roleId));
        assert.ok(result.status >= 500, path + ' ' + result.status + ' ' + JSON.stringify(result.body));
      });
      assert.deepEqual(await decided(instanceId, entityId), before, path + ': a failed audit row must undo the decision');
      const leaver = await actor([], roleId), endsAt = await leaving(leaver, 3_000);
      const crossed = await held(() => decide(leaver), () => { assert.ok(Date.now() < endsAt.getTime(), 'fixture: started before the cutoff'); return until(endsAt); });
      assert.equal(crossed.status, 401, path + ' ' + JSON.stringify(crossed.body));
      assert.deepEqual(await decided(instanceId, entityId), before, path + ': nothing after the cutoff');
      const last = await actor([], roleId); await leaving(last, 60_000);
      const result = await decide(last);
      assert.ok(result.status === 200 || result.status === 201, path + ' ' + result.status + ' ' + JSON.stringify(result.body));
      const after = await decided(instanceId, entityId);
      assert.deepEqual([after.state, after.actions], [outcome, before.actions + 1], path);
      assert.equal(await owner.auditLog.count({ where: { companyId, entityId, entityType, action } }), 1, path + ': one matching audit row');
    };

    const later = new Date(Date.now() + 14 * 86_400_000), buyer = { auth: f.buyer.auth };
    const submittedRequest = async (workflowCode = f.prWorkflow.workflowCode) => {
      const request = await f.procurement.createRequest(buyer, f.project.id, 'Synthetic decision source');
      const line = await f.procurement.createLine(buyer, request.id, { lineType: 'MATERIAL', materialId: f.material.id, quantity: new Prisma.Decimal(2), uomId: f.uom.id, wbsId: (await owner.wbsElement.findFirstOrThrow({ where: { projectId: f.project.id } })).id, costCodeId: f.costCode.id, requiredOnSite: later });
      await f.procurement.submitRequest(buyer, request.id, workflowCode);
      const row = await owner.purchaseRequest.findUniqueOrThrow({ where: { id: request.id } });
      return { id: request.id, instanceId: row.approvalInstanceId!, lineId: line.id };
    };
    const submittedOrder = async () => {
      const request = await submittedRequest();
      await f.procurement.approveRequest({ auth: f.buyerChecker.auth }, request.id, 'Synthetic demand checked');
      const rfq = await f.sourcing.createRfq(buyer, f.project.id, { closingDate: later, lines: [{ purchaseRequestLineId: request.lineId, quantity: new Prisma.Decimal(2) }] });
      await f.sourcing.inviteSupplier(buyer, rfq.id, f.supplier.id);
      const quote = await f.sourcing.createQuotation(buyer, rfq.id, f.supplier.id, { quotationDate: new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z'), supplierReference: 'RC-D' });
      const [rfqLine] = (await f.sourcing.getRfq(f.buyer.auth, rfq.id)).lines;
      const quoted = await f.sourcing.upsertQuotationLine(buyer, quote.id, rfqLine!.id, { quantity: new Prisma.Decimal(2), unitPrice: new Prisma.Decimal(12) });
      const award = await f.sourcing.selectAward(buyer, rfqLine!.id, quoted.id, 'Synthetic selection');
      const order = await f.orders.createOrder(buyer, f.project.id, [award.id], 'Synthetic decision PO');
      await f.orders.updateOrder(buyer, order.id, { discountAmount: new Prisma.Decimal(0), freightAmount: new Prisma.Decimal(0), additionalChargeAmount: new Prisma.Decimal(0), vatRatePercent: new Prisma.Decimal(7) });
      await f.orders.submit(buyer, order.id, f.poWorkflow.workflowCode);
      const row = await owner.purchaseOrder.findUniqueOrThrow({ where: { id: order.id } });
      return { id: order.id, instanceId: row.approvalInstanceId! };
    };

    await t.test('purchase request approve and reject commit the decision and its audit row together', async () => {
      for (const [verb, action, outcome] of [['approve', 'APPROVAL_APPROVE', 'APPROVED'], ['reject', 'APPROVAL_REJECT', 'REJECTED']] as const) {
        const request = await submittedRequest();
        await provesAtomic({ path: '/procurement/purchase-requests/' + request.id + '/' + verb, entityType: 'PURCHASE_REQUEST', action, entityId: request.id, instanceId: request.instanceId, roleId: f.buyerChecker.role.id, outcome });
      }
    });

    await t.test('purchase order approve and reject commit the decision, its effects and its audit row together', async () => {
      for (const [verb, action, outcome] of [['approve', 'APPROVAL_APPROVE', 'APPROVED'], ['reject', 'APPROVAL_REJECT', 'REJECTED']] as const) {
        const order = await submittedOrder();
        const effects = () => owner.purchaseOrder.findUniqueOrThrow({ where: { id: order.id }, include: { lines: true } });
        const untouched = await effects();
        const decision = { path: '/procurement/purchase-orders/' + order.id + '/' + verb, entityType: 'PURCHASE_ORDER', action, entityId: order.id, instanceId: order.instanceId, roleId: f.buyerChecker.role.id, outcome };
        await failingAudit('PURCHASE_ORDER', action, async () => { assert.ok((await call(await actor([], decision.roleId), decision.path, {})).status >= 500); });
        assert.deepEqual(await effects(), untouched, verb + ': the final-approval effects roll back too');
        await provesAtomic(decision);
      }
    });

    await t.test('goods receipt reject commits the decision and its audit row together', async () => {
      const receipt = await submittedReceipt();
      const row = await owner.goodsReceipt.findUniqueOrThrow({ where: { id: receipt.id } }), stock = await owner.stockTransaction.count({ where: { companyId } });
      await provesAtomic({ path: '/inventory/goods-receipts/' + receipt.id + '/reject', entityType: 'GOODS_RECEIPT', action: 'REJECT', entityId: receipt.id, instanceId: row.approvalInstanceId!, roleId: f.pm.role.id, outcome: 'REJECTED' });
      assert.equal(await owner.stockTransaction.count({ where: { companyId } }), stock);
    });

    await t.test('schedule baseline approve and reject commit the decision and its audit row together', async () => {
      const approverRole = await owner.role.create({ data: { companyId, roleCode: 'SYN_BASELINE', roleName: 'Synthetic baseline approver' } });
      const rights = await owner.permission.findMany({ where: { permissionCode: 'schedule.baseline.approve' } });
      await owner.rolePermission.createMany({ data: rights.map(p => ({ roleId: approverRole.id, permissionId: p.id })) });
      await owner.approvalWorkflow.create({ data: { companyId, workflowCode: 'RC-BASELINE', workflowName: 'Synthetic baseline', entityType: 'SCHEDULE_BASELINE', steps: { create: [{ stepNo: 1, stepName: 'Independent approval', requiredApprovals: 1, stepRoles: { create: [{ roleId: approverRole.id }] } }] } } });
      const calendar = await owner.workingCalendar.create({ data: { companyId, projectId: f.project.id, calendarName: 'Synthetic calendar', timezoneName: 'Asia/Singapore', isDefault: true } });
      await owner.workingCalendarWeekday.createMany({ data: [1, 2, 3, 4, 5].map(weekdayNo => ({ workingCalendarId: calendar.id, weekdayNo, isWorking: true, startTime: new Date('1970-01-01T08:00:00.000Z'), endTime: new Date('1970-01-01T17:00:00.000Z') })) });
      const wbs = await owner.wbsElement.findFirstOrThrow({ where: { projectId: f.project.id } });
      await owner.activity.create({ data: { companyId, projectId: f.project.id, wbsId: wbs.id, workingCalendarId: calendar.id, activityCode: code('A'), activityName: 'Synthetic activity', plannedDurationWorkDays: '1', plannedStartDate: new Date('2026-10-05T00:00:00.000Z'), plannedFinishDate: new Date('2026-10-05T00:00:00.000Z') } });
      for (const [verb, action, outcome] of [['approve', 'APPROVAL_APPROVE', 'APPROVED'], ['reject', 'APPROVAL_REJECT', 'REJECTED']] as const) {
        const baseline = await app!.get(SchedulingProgressService).submitBaseline(buyer, f.project.id, 'RC-BASELINE');
        const row = await owner.scheduleBaseline.findUniqueOrThrow({ where: { id: baseline.id } });
        await provesAtomic({ path: '/schedule-baselines/' + baseline.id + '/' + verb, entityType: 'SCHEDULE_BASELINE', action, entityId: baseline.id, instanceId: row.approvalInstanceId!, roleId: approverRole.id, outcome });
      }
    });

    await t.test('a partial approval keeps its audit row, and maker, outsider and other-Company denials are unchanged', async () => {
      await owner.approvalWorkflow.create({ data: { companyId, workflowCode: 'RC-PR-TWO', workflowName: 'Synthetic two approvals', entityType: 'PURCHASE_REQUEST', steps: { create: [{ stepNo: 1, stepName: 'Two approvals', requiredApprovals: 2, stepRoles: { create: [{ roleId: f.buyerChecker.role.id }] } }] } } });
      const request = await submittedRequest('RC-PR-TWO'), path = '/procurement/purchase-requests/' + request.id + '/approve';
      const outsider = await actor([], f.buyerChecker.role.id, false);
      const elsewhere = await receivingFixture(owner);
      const before = await decided(request.instanceId, request.id);
      for (const [who, status] of [[f.buyer as unknown as Actor, 403], [outsider, 403], [elsewhere.buyerChecker as unknown as Actor, 404]] as const) {
        const result = await call(who, path, {});
        assert.equal(result.status, status, JSON.stringify(result.body));
      }
      assert.deepEqual(await decided(request.instanceId, request.id), before);
      await ok(await actor([], f.buyerChecker.role.id), path, {});
      assert.deepEqual(await decided(request.instanceId, request.id), { state: 'SUBMITTED', step: 1, actions: 1, audits: before.audits + 1 });
      await ok(await actor([], f.buyerChecker.role.id), path, {});
      assert.deepEqual(await decided(request.instanceId, request.id), { state: 'APPROVED', step: 1, actions: 2, audits: before.audits + 2 });
    });

    // The number-sequence seeds ran outside any transaction, so a seed could commit after the cutoff (#414 8218890668).
    const today = new Date().toISOString().slice(0, 10);
    const short = () => 'SYN-' + randomUUID().slice(0, 18);
    const vendor = await owner.subcontractor.create({ data: { companyId, subcontractorCode: code('SUB'), subcontractorName: 'Synthetic subcontractor' } });
    const customer = await owner.customer.create({ data: { companyId, customerCode: code('CUS'), customerName: 'Synthetic customer' } });
    const currencyCode = (await owner.company.findUniqueOrThrow({ where: { id: companyId } })).baseCurrencyCode;
    const approvedAgreement = () => owner.subcontractAgreement.create({ data: { companyId, projectId: f.project.id, subcontractorId: vendor.id, agreementNumber: short(), originalValue: '1000', scopeOfWork: 'Synthetic', currencyCode, createdByUserId: maker.userId, approvalState: 'APPROVED', firstApprovedAt: new Date() } });
    // A claim brought to its state by the same steps the database requires: drafted and submitted, then decided.
    const claimIn = async (state: 'ASSESSED' | 'WITHDRAWN') => {
      const agreement = await approvedAgreement(), scope = { companyId, projectId: f.project.id, agreementId: agreement.id };
      const claim = await owner.subcontractClaim.create({ data: { ...scope, claimNumber: short(), periodStart: new Date(today), periodEnd: new Date(today), currencyCode, createdByUserId: maker.userId } });
      await owner.subcontractClaim.update({ where: { id: claim.id }, data: { state: 'SUBMITTED', submittedByUserId: maker.userId, submittedAt: new Date() } });
      if (state === 'WITHDRAWN') await owner.subcontractClaim.update({ where: { id: claim.id }, data: { state, withdrawnByUserId: maker.userId, withdrawnAt: new Date(), withdrawalReason: 'Synthetic' } });
      else await owner.$transaction(async tx => {
        await tx.subcontractClaimAssessment.create({ data: { ...scope, claimId: claim.id, assessedAmount: '0', reason: 'Synthetic', assessedByUserId: confirmer.userId, assessedAt: new Date() } });
        await tx.subcontractClaim.update({ where: { id: claim.id }, data: { state } });
      });
      return claim;
    };
    // Holds every sequence insert and row lock, so a request stops at its seed.
    const heldAtSeed = async <T>(send: () => Promise<T>, during: () => Promise<unknown>) => {
      let release = () => {}, ready = () => {};
      const hold = new Promise<void>(resolve => { release = resolve; }), taken = new Promise<void>(resolve => { ready = resolve; });
      const done = blocker.$transaction(async tx => { await tx.$executeRawUnsafe('LOCK TABLE number_sequences IN EXCLUSIVE MODE'); ready(); await hold; }, { timeout: 90_000, maxWait: 10_000 });
      await taken;
      let pending: Promise<T> | undefined;
      try { pending = send(); await waiting('Lock'); await during(); }
      finally { release(); await done; }
      return pending!;
    };
    type Seed = { name: string; sequence: string; format: string; permissions: string[]; rows: () => Promise<number>; request: () => Promise<{ path: string; body: unknown }> };
    const seeds: Seed[] = [
      { name: 'client invoice', sequence: 'CLIENT_INVOICE', format: 'CIYYMM-###', permissions: ['finance.client_invoice.view', 'finance.client_invoice.create'], rows: () => owner.clientInvoice.count({ where: { companyId } }),
        request: async () => ({ path: '/finance/projects/' + f.project.id + '/client-invoices', body: { customerId: customer.id, invoiceDate: today, createKey: randomUUID(), lines: [{ description: 'Synthetic', amount: '10' }] } }) },
      { name: 'supplier invoice', sequence: 'SUPPLIER_INVOICE', format: 'SIYYMM-###', permissions: ['finance.supplier_invoice.view', 'finance.supplier_invoice.create'], rows: () => owner.supplierInvoice.count({ where: { companyId } }),
        request: async () => ({ path: '/finance/projects/' + f.project.id + '/supplier-invoices', body: { supplierId: f.supplier.id, supplierReference: short(), invoiceDate: today, createKey: randomUUID(), lines: [{ description: 'Synthetic', amount: '10' }] } }) },
      { name: 'payment', sequence: 'PAYMENT', format: 'PAYYYMM-###', permissions: ['finance.payment.view', 'finance.payment.create'], rows: () => owner.payment.count({ where: { companyId } }),
        request: async () => ({ path: '/finance/projects/' + f.project.id + '/payments', body: { direction: 'OUTBOUND', paymentDate: today, supplierId: f.supplier.id, amount: '10', createKey: randomUUID() } }) },
      { name: 'subcontract agreement', sequence: 'SUBCONTRACT_AGREEMENT', format: 'SCYYMM-###', permissions: ['subcontracts.agreement.view', 'subcontracts.agreement.create'], rows: () => owner.subcontractAgreement.count({ where: { companyId, createdByUserId: { not: maker.userId } } }),
        request: async () => ({ path: '/subcontracts/agreements', body: { projectId: f.project.id, subcontractorId: vendor.id, originalValue: '100', scopeOfWork: 'Synthetic scope', currencyCode, retentionRate: '0' } }) },
      { name: 'certification', sequence: 'SUBCONTRACT_CERTIFICATION', format: 'SCTYYMM-###', permissions: ['subcontracts.certification.view', 'subcontracts.certification.create', 'subcontracts.claim.view'], rows: () => owner.subcontractCertification.count({ where: { companyId } }),
        request: async () => {
          return { path: '/subcontracts/claims/' + (await claimIn('ASSESSED')).id + '/certifications', body: { certifiedGross: '0' } };
        } },
      { name: 'claim', sequence: 'SUBCONTRACT_CLAIM', format: 'SCLYYMM-###', permissions: ['subcontracts.claim.view', 'subcontracts.claim.create'], rows: () => owner.subcontractClaim.count({ where: { companyId, createdByUserId: { not: maker.userId } } }),
        request: async () => ({ path: '/subcontracts/agreements/' + (await approvedAgreement()).id + '/claims', body: { periodStart: today, periodEnd: today } }) },
      { name: 'replacement claim', sequence: 'SUBCONTRACT_CLAIM', format: 'SCLYYMM-###', permissions: ['subcontracts.claim.view', 'subcontracts.claim.create'], rows: () => owner.subcontractClaim.count({ where: { companyId, createdByUserId: { not: maker.userId } } }),
        request: async () => ({ path: '/subcontracts/claims/' + (await claimIn('WITHDRAWN')).id + '/replacements', body: {} }) },
      { name: 'variation', sequence: 'SUBCONTRACT_VARIATION', format: 'SVOYYMM-###', permissions: ['subcontracts.variation.view', 'subcontracts.variation.create'], rows: () => owner.subcontractVariation.count({ where: { companyId } }),
        request: async () => ({ path: '/subcontracts/agreements/' + (await approvedAgreement()).id + '/variations', body: { valueDelta: '5', scopeChange: 'Synthetic change', reason: 'Synthetic reason', createKey: randomUUID() } }) },
    ];
    const sequenceRow = (sequenceCode: string) => owner.numberSequence.findUnique({ where: { companyId_sequenceCode: { companyId, sequenceCode } } });

    await t.test('a refused agreement request seeds nothing and writes nothing', async () => {
      const foreign = await receivingFixture(owner);
      const foreignVendor = await owner.subcontractor.create({ data: { companyId: foreign.company.id, subcontractorCode: code('SUB'), subcontractorName: 'Foreign subcontractor' } });
      const rights = ['subcontracts.agreement.view', 'subcontracts.agreement.create'];
      const body = { projectId: f.project.id, subcontractorId: vendor.id, originalValue: '100', scopeOfWork: 'Refused scope', currencyCode, retentionRate: '0' };
      const viewer = await actor(['subcontracts.agreement.view']), unassigned = await actor(rights, undefined, false), allowed = await actor(rights);
      const written = async () => [await sequenceRow('SUBCONTRACT_AGREEMENT'),
        await owner.numberSequence.count({ where: { companyId: foreign.company.id, sequenceCode: 'SUBCONTRACT_AGREEMENT' } }),
        await owner.subcontractAgreement.count({ where: { companyId: { in: [companyId, foreign.company.id] }, scopeOfWork: 'Refused scope' } }),
        await owner.auditLog.count({ where: { actorUserId: { in: [viewer.userId, unassigned.userId, allowed.userId] } } })];
      assert.deepEqual(await written(), [null, 0, 0, 0], 'fixture: no agreement sequence yet');
      for (const [who, change, statuses] of [
        [viewer, {}, [403]], [unassigned, {}, [403]],
        [allowed, { projectId: foreign.project.id }, [403, 404]], [allowed, { subcontractorId: foreignVendor.id }, [422]],
      ] as const) {
        const result = await call(who, '/subcontracts/agreements', { ...body, ...change });
        t.diagnostic('refused agreement: ' + result.status + ' ' + JSON.stringify(result.body));
        assert.ok((statuses as readonly number[]).includes(result.status), result.status + ' ' + JSON.stringify(result.body));
      }
      assert.deepEqual(await written(), [null, 0, 0, 0]);
    });

    await t.test('IR-599-01 refused direct and indirect payment commands cannot create a seed or other rows', async () => {
      const direct = await actor(['finance.payment.view', 'finance.payment.create']);
      const advance = await actor(['finance.advance.view', 'finance.advance.manage', 'finance.payment.view', 'finance.payment.create']);
      const plan = await actor(['finance.payment_plan.view', 'finance.payment_plan.manage', 'finance.payment.view', 'finance.payment.create']);
      const advanceViewer = await actor(['finance.advance.view']);
      const planViewer = await actor(['finance.payment_plan.view']);
      const advanceNoPay = await actor(['finance.advance.view', 'finance.advance.manage']);
      const planNoPay = await actor(['finance.payment_plan.view', 'finance.payment_plan.manage']);
      const actors = [direct, advance, plan, advanceViewer, planViewer, advanceNoPay, planNoPay];
      const snapshot = async () => [await sequenceRow('PAYMENT'), await owner.payment.count({ where: { companyId } }),
        await owner.supplierAdvanceEvent.count({ where: { companyId } }), await owner.paymentPlanEvent.count({ where: { companyId } }),
        await owner.supplierPaymentAllocation.count({ where: { payment: { companyId } } }),
        await owner.auditLog.count({ where: { actorUserId: { in: actors.map(a => a.userId) } } })];
      const before = await snapshot(); assert.equal(before[0], null);
      const directInput = { direction: 'OUTBOUND', paymentDate: today, supplierId: randomUUID(), amount: '10', createKey: randomUUID() };
      assert.equal((await call(direct, '/finance/projects/' + f.project.id + '/payments', directInput)).status, 422);
      assert.deepEqual(await snapshot(), before);
      const common = { requestKey: randomUUID(), expectedVersion: 1, date: today, paymentMethod: 'Cash' };
      const advancePath = '/finance/advances/' + randomUUID() + '/pay';
      const planPath = '/finance/payment-plans/' + randomUUID() + '/pay';
      for (const [who, path, body, status] of [
        [advanceViewer, advancePath, common, 403], [advanceNoPay, advancePath, common, 403], [advance, advancePath, common, 404],
        [planViewer, planPath, { ...common, instalmentId: randomUUID() }, 403], [planNoPay, planPath, { ...common, instalmentId: randomUUID() }, 403],
        [plan, planPath, { ...common, instalmentId: randomUUID() }, 404],
      ] as const) {
        const result = await call(who, path, body); assert.equal(result.status, status, JSON.stringify(result.body));
        assert.deepEqual(await snapshot(), before);
      }
    });

    for (const seed of seeds) await t.test(`the ${seed.name} sequence seed commits only before the cutoff`, async () => {
      // Still before the cutoff, the same wait at the seed ends in success. The first use of a sequence sends two at once.
      const found = await sequenceRow(seed.sequence), rows = await seed.rows();
      assert.equal(found === null, seed.name !== 'replacement claim', 'fixture: only the second claim caller starts with a row');
      const staying = await actor(seed.permissions); await leaving(staying, 60_000);
      const requests = found ? [await seed.request()] : [await seed.request(), await seed.request()];
      const made = await heldAtSeed(() => Promise.all(requests.map(item => call(staying, item.path, item.body))), () => sleep(300));
      const succeeded = made.filter(item => item.status === 201).length;
      t.diagnostic(seed.name + ' with ' + (found ? 'a' : 'no') + ' sequence row: ' + made.map(item => item.status).join(','));
      assert.equal(succeeded, requests.length, JSON.stringify(made.map(item => item.body)));
      if (seed.name === 'subcontract agreement') {
        for (const key of ['id', 'agreementNumber']) assert.equal(new Set(made.map(item => item.body.data[key])).size, made.length, key);
        assert.equal(await owner.auditLog.count({ where: { companyId, actorUserId: staying.userId, entityType: 'SUBCONTRACT_AGREEMENT', action: 'CREATE_DRAFT' } }), made.length);
      }
      const seeded = await sequenceRow(seed.sequence);
      assert.ok(seeded);
      assert.deepEqual([seeded.entityType, seeded.formatTemplate, seeded.resetRule, seeded.nextValue], [seed.sequence, seed.format, 'MONTHLY', (found?.nextValue ?? 1) + succeeded]);
      // A later request leaves the row as it is apart from the number it takes.
      const later = await seed.request(), again = await call(staying, later.path, later.body);
      assert.equal(again.status, 201, JSON.stringify(again.body));
      const kept = await sequenceRow(seed.sequence);
      assert.deepEqual(kept, { ...seeded, nextValue: seeded.nextValue + 1 });
      assert.equal(await seed.rows(), rows + succeeded + 1);

      // With no row, the cutoff is crossed while the seed waits.
      await owner.numberSequence.delete({ where: { id: kept!.id } });
      const refused = await seed.request(), before = await seed.rows();
      const leaver = await actor(seed.permissions), endsAt = await leaving(leaver, 3_000);
      const crossed = await heldAtSeed(() => call(leaver, refused.path, refused.body), () => { assert.ok(Date.now() < endsAt.getTime(), 'fixture: started before the cutoff'); return until(endsAt); });
      // Read what was left, then restore the numbering for the cases that follow, whatever the outcome.
      const left = await sequenceRow(seed.sequence);
      await owner.numberSequence.deleteMany({ where: { companyId, sequenceCode: seed.sequence } });
      await owner.numberSequence.create({ data: kept! });
      assert.equal(left, null, 'no seed after the cutoff');
      assert.equal(crossed.status, 401, JSON.stringify(crossed.body));
      assert.deepEqual([await seed.rows(), await owner.auditLog.count({ where: { companyId, actorUserId: leaver.userId } })], [before, 0]);
    });

    await t.test('IR-599-01 real advance and plan targets deny before first-use seed and roll back across cutoff', async () => {
      const advanceRights = ['finance.advance.view', 'finance.advance.manage', 'finance.payment.view', 'finance.payment.create'];
      const planRights = ['finance.payment_plan.view', 'finance.payment_plan.manage', 'finance.payment.view', 'finance.payment.create'];
      const advanceMaker = await actor(['finance.advance.view', 'finance.advance.request', 'documents.document.view']);
      const advanceConfirmer = await actor(['finance.advance.view', 'finance.advance.confirm']);
      const advancePayer = await actor(advanceRights), advanceOutsider = await actor(advanceRights, undefined, false);
      const planMaker = await actor(['finance.payment_plan.view', 'finance.payment_plan.manage', 'finance.supplier_invoice.view', 'finance.supplier_invoice.create', 'finance.supplier_invoice.submit', 'documents.document.view']);
      const planConfirmer = await actor(['finance.payment_plan.view', 'finance.payment_plan.confirm']);
      const planApprover = await actor(['finance.payment_plan.view', 'finance.payment_plan.approve', 'finance.supplier_invoice.view', 'finance.supplier_invoice.approve']);
      const planPayer = await actor(planRights), planOutsider = await actor(planRights, undefined, false);
      const evidence = async (who: Actor, kinds: string[]) => Promise.all(kinds.map(async kind => ({ kind,
        documentId: (await owner.document.create({ data: { companyId, documentTypeId: f.documentType.id, fileName: 'Synthetic.pdf',
          storageProvider: 'LOCAL', storageKey: randomUUID(), mimeType: 'application/pdf', fileSizeBytes: 1,
          checksum: randomUUID().replaceAll('-', '').repeat(2), uploadedByUserId: who.userId,
          links: { create: { entityType: 'PROJECT', entityId: f.project.id, linkedByUserId: who.userId } } } })).id })));
      const startAdvance = await ok(advanceMaker, '/finance/projects/' + f.project.id + '/advances', {
        requestKey: randomUUID(), supplierId: f.supplier.id, amount: '10.00', reason: 'Synthetic', recovery: 'FIRST_BILL', recoveryTerms: 'First bill',
        evidence: await evidence(advanceMaker, ['QUOTATION', 'DEPOSIT_REQUEST', 'AGREEMENT']) });
      const roleId = (await owner.userRole.findFirstOrThrow({ where: { userId: planApprover.userId } })).roleId;
      const workflow = await owner.approvalWorkflow.create({ data: { companyId, workflowCode: code('PLAN'), workflowName: 'Synthetic plan bill', entityType: 'SUPPLIER_INVOICE',
        steps: { create: { stepNo: 1, stepName: 'Synthetic approver', requiredApprovals: 1, stepRoles: { create: { roleId } } } } } });
      const bill = await ok(planMaker, '/finance/projects/' + f.project.id + '/supplier-invoices', {
        supplierId: f.supplier.id, supplierReference: short(), invoiceDate: today, createKey: randomUUID(), lines: [{ description: 'Synthetic', amount: '20.00' }] });
      const submitted = await ok(planMaker, '/finance/supplier-invoices/' + bill.id + '/submit', { workflowCode: workflow.workflowCode, actionKey: randomUUID(), reviewPin: bill.reviewPin });
      await ok(planApprover, '/finance/supplier-invoices/' + bill.id + '/approve', { actionKey: randomUUID(), comment: 'Synthetic', reviewPin: submitted.reviewPin });
      const startPlan = await ok(planMaker, '/finance/projects/' + f.project.id + '/payment-plans', {
        requestKey: randomUUID(), supplierInvoiceId: bill.id, conditions: 'Synthetic', instalments: [{ amount: '10.00', dueDate: '2027-01-15' }, { amount: '10.00', dueDate: '2027-02-15' }],
        evidence: await evidence(planMaker, ['CONTRACT', 'CREDITOR_CONFIRMATION']) });
      const advancePath = '/finance/advances/' + startAdvance.id + '/', planPath = '/finance/payment-plans/' + startPlan.id + '/';
      const payBody = (expectedVersion: number, instalmentId?: string) => ({ requestKey: randomUUID(), expectedVersion, date: '2026-11-15', paymentMethod: 'Cash', ...(instalmentId ? { instalmentId } : {}) });
      const kept = await sequenceRow('PAYMENT'); assert.ok(kept);
      await owner.numberSequence.delete({ where: { id: kept.id } });
      const snapshot = async () => [await sequenceRow('PAYMENT'), await owner.payment.count({ where: { companyId } }),
        await owner.supplierPaymentAllocation.count({ where: { payment: { companyId } } }), await owner.supplierAdvance.findUniqueOrThrow({ where: { id: startAdvance.id } }),
        await owner.paymentPlan.findUniqueOrThrow({ where: { id: startPlan.id }, include: { instalments: true } }),
        await owner.supplierAdvanceEvent.count({ where: { advanceId: startAdvance.id } }), await owner.paymentPlanEvent.count({ where: { planId: startPlan.id } }),
        await owner.auditLog.count({ where: { companyId, entityType: { in: ['PAYMENT', 'SUPPLIER_ADVANCE', 'PAYMENT_PLAN'] } } })];
      const refused = async (who: Actor, path: string, body: unknown, status: number) => {
        const before = await snapshot(); assert.equal(before[0], null);
        const reply = await call(who, path, body); assert.equal(reply.status, status, JSON.stringify(reply.body)); assert.deepEqual(await snapshot(), before);
      };
      try {
        await refused(advancePayer, advancePath + 'pay', payBody(startAdvance.version), 409);
        await refused(planPayer, planPath + 'pay', payBody(startPlan.version, startPlan.instalments[0].id), 409);
        await refused(advanceOutsider, advancePath + 'pay', payBody(startAdvance.version), 403);
        await refused(planOutsider, planPath + 'pay', payBody(startPlan.version, startPlan.instalments[0].id), 403);
        const advanceReady = await ok(advanceConfirmer, advancePath + 'confirm', { requestKey: randomUUID(), expectedVersion: startAdvance.version });
        const planConfirmed = await ok(planConfirmer, planPath + 'confirm', { requestKey: randomUUID(), expectedVersion: startPlan.version });
        const planRecorded = await ok(planMaker, planPath + 'record', { requestKey: randomUUID(), expectedVersion: planConfirmed.version });
        const planReady = await ok(planApprover, planPath + 'approve', { requestKey: randomUUID(), expectedVersion: planRecorded.version });
        await refused(advancePayer, advancePath + 'pay', payBody(startAdvance.version), 409);
        await refused(planPayer, planPath + 'pay', payBody(startPlan.version, planReady.instalments[0].id), 409);
        await refused(planPayer, planPath + 'pay', payBody(planReady.version, randomUUID()), 422);
        for (const [rights, path, input] of [[advanceRights, advancePath + 'pay', payBody(advanceReady.version)],
          [planRights, planPath + 'pay', payBody(planReady.version, planReady.instalments[0].id)]] as const) {
          const leaver = await actor(rights), before = await snapshot(), endsAt = await leaving(leaver, 3_000);
          const result = await heldAtSeed(() => call(leaver, path, input), () => { assert.ok(Date.now() < endsAt.getTime()); return until(endsAt); });
          assert.equal(result.status, 401, JSON.stringify(result.body)); assert.deepEqual(await snapshot(), before);
        }
      } finally {
        await owner.numberSequence.deleteMany({ where: { companyId, sequenceCode: 'PAYMENT' } });
        await owner.numberSequence.create({ data: kept });
      }
    });

    // The isolated CHECK login: identity reads, the fence and the expiry answer. No HR table and no binding function.
    const checkLogin = 'syn_ck_' + tag;
    await owner.$executeRawUnsafe(`CREATE ROLE ${checkLogin} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${secret}'`);
    logins.push(checkLogin);
    for (const grant of [`GRANT USAGE ON SCHEMA public TO ${checkLogin}`, `GRANT SELECT ON public.companies,public.users,public.user_sessions,public.roles,public.user_roles,public.role_permissions,public.permissions,public.employees,public.audit_logs TO ${checkLogin}`,
      `GRANT INSERT ON public.audit_logs TO ${checkLogin}`, `GRANT EXECUTE ON FUNCTION public.xp_authority_epoch_shared(uuid), public.xp_session_effective_expiry(uuid,uuid,uuid) TO ${checkLogin}`]) await owner.$executeRawUnsafe(grant);
    const checkUrl = new URL(ownerUrl); checkUrl.username = checkLogin; checkUrl.password = secret;
    const checker = new PrismaClient({ datasourceUrl: checkUrl.toString() });
    const officer = async () => {
      const who = await actor(['inventory.receiving.view', 'inventory.receiving.check', 'inventory.receipt.view', 'documents.document.view']);
      await owner.role.updateMany({ where: { companyId, userRoles: { some: { userId: who.userId } } }, data: { roleCode: 'PROCUREMENT_OFFICER' } });
      // One officer role code per Company: keep each officer's own role distinct afterwards.
      return { who, credential: { companyId, sessionToken: who.session.sessionToken, csrfToken: who.session.csrfToken }, done: () => owner.role.updateMany({ where: { companyId, roleCode: 'PROCUREMENT_OFFICER' }, data: { roleCode: 'SYN_DONE_' + who.userId.slice(0, 8).toUpperCase() } }) };
    };
    const check = (credential: Parameters<typeof withXpCheckCredentials>[1], action: string, more: (tx: Prisma.TransactionClient) => Promise<unknown> = async () => undefined) =>
      withXpCheckCredentials(checker as PrismaService, credential, async ({ tx, auth }) => {
        await tx.auditLog.create({ data: { companyId, actorUserId: auth.userId, entityType: 'ACTIVITY_TYPE', entityId: randomUUID(), action } });
        await more(tx);
      });

    try {
      await t.test('the CHECK lane commits before the cutoff and needs no new right', async () => {
        const [rights] = await owner.$queryRaw<{ bind: boolean; departures: boolean }[]>`SELECT has_function_privilege(${checkLogin}::name, 'public.xp_access_cutoff_bind(uuid,uuid,uuid)', 'EXECUTE') AS bind, has_table_privilege(${checkLogin}::name, 'public.hr_departures', 'SELECT') AS departures`;
        assert.deepEqual(rights, { bind: false, departures: false });
        const officerHere = await officer(); await leaving(officerHere.who, 60_000);
        await check(officerHere.credential, 'CHECK_OK');
        assert.equal(await probes('CHECK_OK'), 1);
        await officerHere.done();
      });

      await t.test('a CHECK whose cutoff is reached inside COMMIT aborts and leaves nothing', async () => {
        await slowCommit(5, async () => {
          const officerHere = await officer(), endsAt = await leaving(officerHere.who, 2_500);
          await assert.rejects(check(officerHere.credential, 'CHECK_COMMIT', async () => assert.ok(Date.now() < endsAt.getTime(), 'fixture: started before the cutoff')), { name: 'ForbiddenException' });
          assert.equal(await probes('CHECK_COMMIT'), 0);
          await officerHere.done();
        });
        const officerNext = await officer();
        await check(officerNext.credential, 'CHECK_AFTER');
        assert.equal(await probes('CHECK_AFTER'), 1);
        await officerNext.done();
      });

      await t.test('a confirmation with no departure row at the start cannot pass a CHECK in progress', async () => {
        const officerHere = await officer(), order: string[] = [];
        let confirmation: Promise<unknown> | undefined;
        await check(officerHere.credential, 'CHECK_FENCE', async () => {
          const endsAt = soon(20_000), id = await depart(officerHere.who, endsAt);
          confirmation = confirm(id, officerHere.who, endsAt).then(() => { order.push('confirmation'); });
          await waiting('Lock', decodeURIComponent(target.username));
          order.push('check still holds the fence');
        });
        order.push('check committed');
        await confirmation;
        assert.deepEqual(order.slice(0, 1), ['check still holds the fence']);
        assert.equal(order.at(-1), 'confirmation');
        await officerHere.done();
      });

      await t.test('a restricted writer cannot confirm around the fence, and a CHECK keeps a shorter limit', async () => {
        const officerHere = await officer(), endsAt = soon(60_000), id = await depart(officerHere.who, endsAt);
        await assert.rejects(relinker.hrDeparture.update({ where: { id }, data: { version: 2, accessByUserId: confirmer.userId, accessAt: new Date() } }), /XP_AUTHORITY|25001|42501/);
        assert.equal((await owner.hrDeparture.findUniqueOrThrow({ where: { id } })).accessAt, null);
        await slowCommit(4, async () => {
          await assert.rejects(check(officerHere.credential, 'CHECK_SHORT', tx => tx.$executeRawUnsafe(`SET LOCAL transaction_timeout = '1s'`)), error => (error as Error).name !== 'ForbiddenException');
        });
        assert.equal(await probes('CHECK_SHORT'), 0);
        await officerHere.done();
      });

      await t.test('an XP writer lane called outside a request is bound too', async () => {
        const who = await typist(), endsAt = await leaving(who, 2_500), auth = (await f.sessions.resolve(who.session.sessionToken))!;
        await slowCommit(5, async () => {
          await assert.rejects(withXpAuthorityRead(relinker as PrismaService, auth, async ({ tx }) => {
            assert.ok(Date.now() < endsAt.getTime(), 'fixture: started before the cutoff');
            await tx.auditLog.create({ data: { companyId, actorUserId: who.userId, entityType: 'ACTIVITY_TYPE', entityId: randomUUID(), action: 'LANE_COMMIT' } });
          }), { name: 'ForbiddenException' });
        });
        assert.equal(await probes('LANE_COMMIT'), 0);
      });
    } finally { await checker.$disconnect(); }

    // Last: it takes EXECUTE away from the restricted login.
    await t.test('a login that may not bind the cutoff cannot write in a request', async () => {
      const who = await typist();
      await owner.$executeRawUnsafe(`REVOKE EXECUTE ON FUNCTION public.xp_access_cutoff_bind(uuid,uuid,uuid) FROM ${login}`);
      const result = await activity(who, code('NOGRANT'));
      assert.ok(result.status >= 400, String(result.status));
      assert.deepEqual(await activities(code('NOGRANT')), [0, 0]);
      // A process that starts without the grant refuses the write itself and may still read.
      process.env.DATABASE_URL = restrictedUrl.toString();
      const fresh = new PrismaService();
      await fresh.$connect();
      process.env.DATABASE_URL = ownerUrl;
      try {
        assert.equal((await fresh.$queryRaw<{ name: string }[]>`SELECT session_user::text AS name`)[0]!.name, login);
        assert.ok(await asRequest(who, () => fresh.$transaction(tx => tx.company.count())) > 0);
        await assert.rejects(asRequest(who, () => fresh.$transaction(tx => tx.auditLog.create({ data: { companyId, actorUserId: maker.userId, entityType: 'PROBE', entityId: randomUUID(), action: 'UNBOUND' } }))), { name: 'ForbiddenException' });
        assert.equal(await probes('UNBOUND'), 0);
      } finally { await fresh.$disconnect(); }
    });
  } finally {
    process.env.DATABASE_URL = ownerUrl;
    await app?.close();
    await relinker.$disconnect(); await blocker.$disconnect();
    for (const name of logins) {
      await owner.$executeRawUnsafe(`DROP OWNED BY ${name}`);
      await owner.$executeRawUnsafe(`DROP ROLE ${name}`);
    }
    await owner.$disconnect();
    if (previousStorage === undefined) delete process.env.STORAGE_ROOT; else process.env.STORAGE_ROOT = previousStorage;
    await rm(storage, { recursive: true, force: true });
  }
});

// A write made outside a transaction is not bound to the cutoff. This lists every one in production source, so
// that a new one has to be wrapped or be added here with its reason.
test('F3-2 no unreviewed write is made outside a transaction', () => {
  const source = join(__dirname, '../../src'), found: Record<string, number> = {};
  const note = (file: string, kind: string) => { const key = file + ' ' + kind; found[key] = (found[key] ?? 0) + 1; };
  for (const file of (readdirSync(source, { recursive: true }) as string[]).filter(name => name.endsWith('.ts') && !name.endsWith('.spec.ts') && !/fixture|verification/.test(name)).sort()) {
    const text = readFileSync(join(source, file), 'utf8');
    for (const match of text.matchAll(/this\.(?:prisma|db)\s*\.\s*(\w+)\s*\.\s*(?:create|createMany|update|updateMany|upsert|delete|deleteMany)\b|this\.(?:prisma|db)\s*\.\s*\$executeRaw\w*/g)) note(file, match[1] ?? 'raw');
    for (const match of text.matchAll(/\baudit\w*\s*\.\s*record\s*\(/g)) {
      // The client is the second argument: count top-level commas inside the call.
      let depth = 1, given = 0, quote = '', index = match.index! + match[0].length, argument = '';
      for (; index < text.length && depth; index++) {
        const char = text[index]!;
        if (quote) { if (char === '\\') index++; else if (char === quote) quote = ''; continue; }
        if (char === "'" || char === '"' || char === '`') quote = char;
        else if ('([{'.includes(char)) depth++;
        else if (')]}'.includes(char)) depth--;
        else if (char === ',' && depth === 1) { if (argument) given++; argument = ''; continue; }
        if (depth && !/\s/.test(char)) argument += char;
      }
      if (given + (argument ? 1 : 0) < 2) note(file, 'audit');
    }
  }
  assert.deepEqual(found, {
    // Disclosed: sign-in rate limiting before any identity.
    'auth/login-rate-limit.service.ts loginRateLimitBucket': 1,
    'auth/login-rate-limit.service.ts raw': 1,
  });
  // The seven number-sequence seeds each run on a bound transaction's own client (#414 8218890668).
  const read = (file: string) => readFileSync(join(source, file), 'utf8');
  for (const [file, method] of [['finance/client-invoice', 'createMany'], ['finance/finance', 'createMany'], ['subcontracts/subcontracts-certification', 'createMany'],
    ['subcontracts/subcontracts-claims', 'createMany'], ['subcontracts/subcontracts-variation', 'createMany'], ['subcontracts/subcontracts', 'createMany']]) {
    const seeds = [...read(file + '.service.ts').matchAll(/await this\.prisma\.\$transaction\(\(tx\) => tx\.numberSequence\.(\w+)\(/g)].map(match => match[1]);
    assert.deepEqual(seeds, [method], file);
  }
  // All three payment callers use one seed on createWithin's already-authorized transaction, never a separately committed seed.
  const payment = read('finance/payment.service.ts');
  assert.equal(payment.match(/await this\.ensureSequence\(tx, context\.auth\.companyId\);/g)?.length, 1);
  assert.match(payment, /private async ensureSequence\(tx: Prisma.TransactionClient, companyId: string\) \{\s*await tx.numberSequence.createMany\(/);
  assert.doesNotMatch(payment, /this\.prisma\.\$transaction\(\(tx\) => tx\.numberSequence/);
  for (const name of ['supplier-advance', 'payment-plan']) {
    const service = read('finance/' + name + '.service.ts');
    assert.doesNotMatch(service, /ensureSequence\(/);
    assert.equal(service.match(/this\.payments\.createWithin\(tx, ctx,/g)?.length, 1);
  }
  // Both claim creation and replacement claim use that seed.
  assert.equal(read('subcontracts/subcontracts-claims.service.ts').match(/await this\.ensureClaimSequence\(context\.auth\.companyId\);/g)?.length, 2);
});
