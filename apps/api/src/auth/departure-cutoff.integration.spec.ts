import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';

import { PrismaClient } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { withXpAuthorityAdminWrite, withXpAuthorityRead } from '../authorization/xp-authority-transaction';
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
  const url = new URL(process.env.DATABASE_URL!); url.username = login; url.password = secret;
  const restricted = new PrismaClient({ datasourceUrl: url.toString() });
  try {
    // Not an owner and not a member of one, so the XP writer fence guard applies. Not a statement of the production ACL.
    for (const grant of [`GRANT USAGE ON SCHEMA public TO ${login}`, `GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA public TO ${login}`,
      `GRANT EXECUTE ON FUNCTION public.xp_authority_epoch_shared(uuid), public.xp_authority_epoch_advance(uuid) TO ${login}`]) await db.$executeRawUnsafe(grant);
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
    await restricted.$disconnect();
    await db.$executeRawUnsafe(`DROP OWNED BY ${login}`);
    await db.$executeRawUnsafe(`DROP ROLE ${login}`);
    await db.$disconnect();
  }
});
