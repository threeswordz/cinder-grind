import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';

import { PrismaClient } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { withXpAuthorityAdminWrite, withXpAuthorityRead, withXpCheckCredentials } from '../authorization/xp-authority-transaction';
import { HrDepartureService } from '../hr-requests/hr-departure.service';
import { PrismaService } from '../prisma/prisma.service';
import { SessionService } from './session.service';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const until = (moment: Date, extra = 300) => sleep(Math.max(0, moment.getTime() - Date.now()) + extra);
const sha = (value: string) => createHash('sha256').update(value).digest('hex');

// Disposable test database only: the connected login creates and drops its own restricted role.
test('F3-2 the confirmed departure cutoff holds for restricted logins and for sessions that missed the stored cap', async () => {
  const db = new PrismaClient(), tag = randomUUID().replaceAll('-', '').slice(0, 12), login = 'syn_cutoff_' + tag, secret = randomBytes(24).toString('hex');
  await db.$executeRawUnsafe(`CREATE ROLE ${login} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${secret}'`);
  // A second login shaped like the isolated CHECK one: the identity tables, no HR table at all.
  const checkLogin = 'syn_check_' + tag;
  await db.$executeRawUnsafe(`CREATE ROLE ${checkLogin} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${secret}'`);
  const connect = (name: string) => { const url = new URL(process.env.DATABASE_URL!); url.username = name; url.password = secret; return new PrismaClient({ datasourceUrl: url.toString() }); };
  const restricted = connect(login), checker = connect(checkLogin);
  const helper = 'public.xp_session_effective_expiry(uuid,uuid,uuid)';
  try {
    // Not an owner and not a member of one, so the XP writer fence guard applies. Not a statement of the production ACL.
    for (const grant of [`GRANT USAGE ON SCHEMA public TO ${login}`, `GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA public TO ${login}`,
      `GRANT EXECUTE ON FUNCTION public.xp_authority_epoch_shared(uuid), public.xp_authority_epoch_advance(uuid), ${helper} TO ${login}`,
      `GRANT USAGE ON SCHEMA public TO ${checkLogin}`, `GRANT SELECT ON public.companies,public.users,public.user_sessions,public.roles,public.user_roles,public.role_permissions,public.permissions,public.employees,public.audit_logs TO ${checkLogin}`,
      `GRANT INSERT ON public.audit_logs TO ${checkLogin}`, `GRANT EXECUTE ON FUNCTION public.xp_authority_epoch_shared(uuid) TO ${checkLogin}`]) await db.$executeRawUnsafe(grant);
    const prisma = db as PrismaService, sessions = new SessionService(prisma), app = restricted as PrismaService, departures = new HrDepartureService(app, new AuditService(app));
    const companyId = (await db.company.create({ data: { companyCode: 'CU' + tag, companyName: 'Synthetic cutoff company' } })).id;
    let serial = 0;
    const person = async (codes: string[], employed = true) => {
      const label = 'P' + (++serial) + tag;
      const employee = employed ? await db.employee.create({ data: { companyId, employeeCode: label, employeeName: label } }) : null;
      const user = await db.user.create({ data: { companyId, employeeId: employee?.id ?? null, email: label + '@example.invalid', displayName: label, passwordHash: 'synthetic-not-a-login' } });
      const role = await db.role.create({ data: { companyId, roleCode: 'SYN_' + label.toUpperCase(), roleName: label } }), permissions = await db.permission.findMany({ where: { permissionCode: { in: codes } } });
      assert.equal(permissions.length, codes.length);
      await db.rolePermission.createMany({ data: permissions.map(p => ({ roleId: role.id, permissionId: p.id })) });
      await db.userRole.create({ data: { companyId, userId: user.id, roleId: role.id } });
      return { employeeId: employee?.id ?? '', user };
    };
    const signIn = async (who: Awaited<ReturnType<typeof person>>) => {
      const issued = await sessions.create(who.user), auth = await sessions.resolve(issued.sessionToken);
      assert.ok(auth); return { ...issued, auth };
    };
    const checkCodes = ['inventory.receiving.view', 'inventory.receiving.check', 'inventory.receipt.view', 'documents.document.view'];
    const view = 'hr.employment.view', access = 'hr.departure.access', admin = 'admin.users.manage';
    const maker = await person([view]), confirmer = await person([view, access]);
    await db.hrCompanyAccess.create({ data: { companyId, userId: confirmer.user.id, category: 'employment', reasonCode: 'OWNER_APPROVED_SCOPE', updatedByUserId: maker.user.id } });
    const confirmerSession = await signIn(confirmer);
    const departure = (employeeId: string, endsAt: Date) => db.hrDeparture.create({ data: { id: randomUUID(), companyId, employeeId, endsAt, reason: 'Synthetic', makerUserId: maker.user.id } });
    const confirm = (id: string) => departures.step({ auth: confirmerSession.auth }, companyId, id, { step: 'ACCESS', version: 1, lines: [], note: null });
    const stored = async (id: string) => (await db.userSession.findUniqueOrThrow({ where: { id } })).expiresAt;
    const epoch = async () => (await db.$queryRaw<{ epoch: bigint }[]>`SELECT epoch FROM xp_company_authority_epoch WHERE company_id=${companyId}::uuid`)[0]!.epoch;

    // A leaver who is signed in: the restricted login can confirm, which shortens the open session under the writer fence.
    const signedIn = await person([view]), open = await signIn(signedIn), later = new Date(Date.now() + 3_600_000), row = await departure(signedIn.employeeId, later), before = await epoch();
    await confirm(row.id);
    assert.equal((await stored(open.sessionId)).getTime(), later.getTime());
    assert.ok(await epoch() > before, 'confirming access is an authority write');
    await withXpAuthorityRead(app, open.auth, async () => undefined);
    // The same login still cannot write a session outside the writer fence.
    await assert.rejects(restricted.userSession.create({ data: { userId: signedIn.user.id, tokenHash: sha(randomUUID()), csrfTokenHash: sha('x'), expiresAt: new Date(Date.now() + 9e8) } }));

    // The CHECK-shaped login reads no HR record, and nobody may call the answer without an explicit grant.
    const officer = await person(checkCodes);
    await db.role.updateMany({ where: { companyId, userRoles: { some: { userId: officer.user.id } } }, data: { roleCode: 'PROCUREMENT_OFFICER' } });
    const signed = await signIn(officer), credential = { companyId, sessionToken: signed.sessionToken, csrfToken: signed.csrfToken };
    await assert.rejects(checker.hrDeparture.count(), /permission denied/);
    await assert.rejects(withXpCheckCredentials(checker as PrismaService, credential, async () => undefined), /permission denied for function/);
    await db.$executeRawUnsafe(`GRANT EXECUTE ON FUNCTION ${helper} TO ${checkLogin}`);
    const check = (work: () => Promise<void> = async () => undefined) => withXpCheckCredentials(checker as PrismaService, credential, work);
    await check();

    // The function answers only for one current identity: its own expiry, or the confirmed end when that is earlier.
    const answer = async (cid: string, uid: string, sid: string) => (await checker.$queryRaw<{ at: Date | null }[]>`SELECT public.xp_session_effective_expiry(${cid}::uuid, ${uid}::uuid, ${sid}::uuid) AS at`)[0]!.at;
    const own = await stored(signed.sessionId);
    assert.equal((await answer(companyId, officer.user.id, signed.sessionId))!.getTime(), own.getTime());
    for (const [cid, uid, sid] of [[randomUUID(), officer.user.id, signed.sessionId], [companyId, maker.user.id, signed.sessionId], [companyId, officer.user.id, open.sessionId], [companyId, officer.user.id, randomUUID()]]) assert.equal(await answer(cid!, uid!, sid!), null);
    await db.user.update({ where: { id: officer.user.id }, data: { isActive: false } });
    assert.equal(await answer(companyId, officer.user.id, signed.sessionId), null);
    await db.user.update({ where: { id: officer.user.id }, data: { isActive: true } });
    await db.company.update({ where: { id: companyId }, data: { isActive: false } });
    assert.equal(await answer(companyId, officer.user.id, signed.sessionId), null);
    await db.company.update({ where: { id: companyId }, data: { isActive: true } });
    const revoked = await signIn(officer);
    await sessions.revoke(revoked.auth);
    assert.equal(await answer(companyId, officer.user.id, revoked.sessionId), null);
    const foreign = (await db.company.create({ data: { companyCode: 'CF' + tag, companyName: 'Synthetic other company' } })).id;
    for (const wrong of [{ csrfToken: 'A'.repeat(43) }, { sessionToken: 'A'.repeat(43) }, { companyId: foreign }, { sessionToken: revoked.sessionToken, csrfToken: revoked.csrfToken }]) {
      await assert.rejects(withXpCheckCredentials(checker as PrismaService, { ...credential, ...wrong }, async () => assert.fail('CHECK ran')), { name: 'ForbiddenException' });
    }

    // A same-named temporary table cannot redirect it.
    await db.$transaction(async tx => {
      await tx.$executeRawUnsafe('CREATE TEMPORARY TABLE user_sessions (id uuid, user_id uuid, expires_at timestamptz, revoked_at timestamptz) ON COMMIT DROP');
      await tx.$executeRawUnsafe(`SET LOCAL search_path = pg_temp, public`);
      const rows = await tx.$queryRaw<{ at: Date | null }[]>`SELECT public.xp_session_effective_expiry(${companyId}::uuid, ${officer.user.id}::uuid, ${signed.sessionId}::uuid) AS at`;
      assert.equal(rows[0]!.at!.getTime(), own.getTime());
    });

    // Credential lane: work that crosses the cutoff rolls back, and afterwards even the right token and CSRF are refused.
    const officerEnds = new Date(Date.now() + 4_000), officerEnding = await departure(officer.employeeId, officerEnds);
    await db.user.update({ where: { id: officer.user.id }, data: { employeeId: null } });
    await confirm(officerEnding.id);
    await db.user.update({ where: { id: officer.user.id }, data: { employeeId: officer.employeeId } });
    assert.ok(await stored(signed.sessionId) > officerEnds, 'fixture: the stored limit was missed');
    assert.equal((await answer(companyId, officer.user.id, signed.sessionId))!.getTime(), officerEnds.getTime());
    await check();
    await sleep(Math.max(0, officerEnds.getTime() - Date.now() - 1_500));
    const crossing = 'CHECK_' + tag;
    await assert.rejects(withXpCheckCredentials(checker as PrismaService, credential, async ({ tx }) => {
      assert.ok(Date.now() < officerEnds.getTime(), 'fixture: started before the cutoff');
      await tx.auditLog.create({ data: { companyId, actorUserId: officer.user.id, entityType: 'PROBE', entityId: randomUUID(), action: crossing } });
      await until(officerEnds);
    }), { name: 'ForbiddenException' });
    assert.equal(await db.auditLog.count({ where: { action: crossing } }), 0);
    await assert.rejects(check(async () => assert.fail('CHECK ran after the cutoff')), { name: 'ForbiddenException' });

    // A login linked to the employee after the confirmation keeps its long stored expiry; the cutoff must still hold.
    const leaver = await person([view, admin]), loose = await person([view, admin], false), colleague = await person([view, admin]), technician = await person([view, admin], false);
    const escaped = await signIn(loose), other = await signIn(colleague), technical = await signIn(technician);
    const endsAt = new Date(Date.now() + 5_000), ending = await departure(leaver.employeeId, endsAt);
    // One login per employee: free the link, confirm, then link the signed-in login, as identity administration can.
    await db.user.update({ where: { id: leaver.user.id }, data: { employeeId: null } });
    await confirm(ending.id);
    await db.user.update({ where: { id: loose.user.id }, data: { employeeId: leaver.employeeId } });
    assert.ok(await stored(escaped.sessionId) > endsAt, 'fixture: the stored limit was missed');
    // An unconfirmed departure denies nobody.
    const pending = await person([view]), waiting = await signIn(pending); await departure(pending.employeeId, endsAt);

    for (const client of [prisma, app]) await withXpAuthorityRead(client, escaped.auth, async () => undefined);
    await withXpAuthorityAdminWrite(prisma, escaped.auth, admin, async () => undefined);

    // Work that starts before the cutoff and ends after it leaves nothing behind.
    await sleep(Math.max(0, endsAt.getTime() - Date.now() - 1_500));
    const action = 'SPAN_' + tag;
    await assert.rejects(withXpAuthorityRead(app, escaped.auth, async ({ tx }) => {
      assert.ok(Date.now() < endsAt.getTime(), 'fixture: started before the cutoff');
      await tx.auditLog.create({ data: { companyId, actorUserId: loose.user.id, entityType: 'PROBE', entityId: randomUUID(), action } });
      await until(endsAt);
    }), { name: 'ForbiddenException' });
    assert.equal(await db.auditLog.count({ where: { action } }), 0);

    await until(endsAt);
    assert.equal(await sessions.resolve(escaped.sessionToken), null);
    const reached = async () => assert.fail('Work ran after the cutoff');
    for (const client of [prisma, app]) await assert.rejects(withXpAuthorityRead(client, escaped.auth, reached), { name: 'ForbiddenException' });
    await assert.rejects(withXpAuthorityAdminWrite(prisma, escaped.auth, admin, reached), { name: 'ForbiddenException' });
    await assert.rejects(sessions.rotateCsrfToken(escaped.auth), { name: 'UnauthorizedException' });
    assert.equal((await db.userSession.findUniqueOrThrow({ where: { id: escaped.sessionId } })).csrfTokenHash, escaped.auth.csrfTokenHash);
    // Logging out stays possible and repeatable.
    await sessions.revoke(escaped.auth); await sessions.revoke(escaped.auth);

    // Nobody else is affected: a colleague, a technical login with no employee, an unconfirmed leaver.
    for (const session of [other, waiting]) await withXpAuthorityRead(app, session.auth, async () => undefined);
    await withXpAuthorityAdminWrite(prisma, technical.auth, admin, async () => undefined);
    for (const session of [other, technical]) assert.ok(await sessions.rotateCsrfToken(session.auth));
    // A cancelled departure stops denying.
    await db.hrDeparture.update({ where: { id: ending.id }, data: { state: 'CANCELLED', decidedByUserId: confirmer.user.id, decidedAt: new Date(), note: 'Synthetic', version: 3 } });
    const restored = await signIn(loose);
    await withXpAuthorityRead(app, restored.auth, async () => undefined);
  } finally {
    await restricted.$disconnect(); await checker.$disconnect();
    for (const name of [login, checkLogin]) {
      await db.$executeRawUnsafe(`DROP OWNED BY ${name}`);
      await db.$executeRawUnsafe(`DROP ROLE ${name}`);
    }
    await db.$disconnect();
  }
});
