import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { withXpCompanyAuthorityWrite } from '../authorization/xp-authority-transaction';

import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from './auth.service';
import { safeHashEquals } from './crypto.util';
import { PasswordService } from './password.service';
import { SessionService } from './session.service';

test('authentication creates, resolves, rotates and revokes a secure session', async () => {
  const prisma = new PrismaService();
  await prisma.$connect();

  try {
    const suffix = randomUUID().slice(0, 8);
    const company = await prisma.company.create({
      data: {
        companyCode: `AUTH-${suffix}`,
        companyName: 'Authentication Integration Test',
      },
    });

    const passwords = new PasswordService();
    const sessions = new SessionService(prisma);
    const auth = new AuthService(prisma, passwords, sessions);
    const plainPassword = 'Correct-Horse-Battery-Staple-2026!';
    const passwordHash = await passwords.hash(plainPassword);

    const user = await prisma.user.create({
      data: {
        companyId: company.id,
        email: `auth-${suffix}@example.com`,
        passwordHash,
        displayName: 'Auth Test User',
      },
    });

    const role = await prisma.role.create({
      data: {
        companyId: company.id,
        roleCode: `TEST_ROLE_${suffix}`,
        roleName: 'Test Role',
      },
    });

    const permission = await prisma.permission.create({
      data: {
        permissionCode: `test.auth.${suffix}`,
        moduleCode: 'TEST',
        description: 'Authentication integration test permission',
      },
    });

    await prisma.userRole.create({
      data: { companyId: company.id, userId: user.id, roleId: role.id },
    });
    await prisma.rolePermission.create({
      data: { roleId: role.id, permissionId: permission.id },
    });

    const login = await auth.login(user.email.toUpperCase(), plainPassword);
    assert.equal(login.user.id, user.id);
    assert.ok(login.sessionToken.length >= 40);
    assert.ok(login.csrfToken.length >= 40);

    const context = await sessions.resolve(login.sessionToken);
    assert.ok(context);
    assert.deepEqual(context.roleCodes, [role.roleCode]);
    assert.deepEqual(context.permissions, [permission.permissionCode]);
    assert.equal(safeHashEquals(context.csrfTokenHash, login.csrfToken), true);

    const rotatedCsrf = await sessions.rotateCsrfToken(context);
    const rotatedContext = await sessions.resolve(login.sessionToken);
    assert.ok(rotatedContext);
    assert.equal(
      safeHashEquals(rotatedContext.csrfTokenHash, rotatedCsrf),
      true,
    );
    assert.equal(
      safeHashEquals(rotatedContext.csrfTokenHash, login.csrfToken),
      false,
    );

    await assert.rejects(() => sessions.revoke(context), ForbiddenException);
    assert.ok(await sessions.resolve(login.sessionToken));
    await sessions.revoke(rotatedContext);
    assert.equal(await sessions.resolve(login.sessionToken), null);
    await sessions.revoke(rotatedContext); // Ordinary logout remains idempotent.
    await assert.rejects(() => sessions.rotateCsrfToken(rotatedContext), UnauthorizedException);

    await assert.rejects(
      () => auth.login(user.email, 'wrong-password'),
      (error: unknown) => error instanceof UnauthorizedException,
    );

    // Deterministic credential race: the old credential verifies successfully,
    // but a fenced reset commits before the issuance transaction starts.
    const replacementPassword = 'Synthetic-replacement-credential-2026!';
    const replacementHash = await passwords.hash(replacementPassword);
    const priorSessions = await prisma.userSession.count({ where: { userId: user.id } });
    const racingPasswords = new PasswordService();
    racingPasswords.verify = async (password, storedHash) => {
      const valid = await passwords.verify(password, storedHash);
      assert.equal(valid, true);
      await withXpCompanyAuthorityWrite(prisma, company.id, async (tx) => {
        await tx.user.update({ where: { id: user.id }, data: { passwordHash: replacementHash } });
        await tx.userSession.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
      });
      return valid;
    };
    const racingAuth = new AuthService(prisma, racingPasswords, sessions);
    await assert.rejects(() => racingAuth.login(user.email, plainPassword), UnauthorizedException);
    assert.equal(await prisma.userSession.count({ where: { userId: user.id } }), priorSessions);
    const replacementLogin = await auth.login(user.email, replacementPassword);
    const replacementContext = await sessions.resolve(replacementLogin.sessionToken);
    assert.ok(replacementContext);
    await sessions.revoke(replacementContext);

    // Distinct users share the same Company fence. Real parallel operations
    // must finish without losing revocations or creating duplicate sessions.
    const peer = await prisma.user.create({ data: {
      companyId: company.id, email: `peer-${suffix}@example.invalid`,
      passwordHash: replacementHash, displayName: 'Concurrent synthetic peer',
    } });
    const [left, right] = await Promise.all([
      auth.login(user.email, replacementPassword), auth.login(peer.email, replacementPassword),
    ]);
    const [leftCtx, rightCtx] = await Promise.all([sessions.resolve(left.sessionToken), sessions.resolve(right.sessionToken)]);
    assert.ok(leftCtx); assert.ok(rightCtx);
    const [leftCsrf, rightCsrf] = await Promise.all([sessions.rotateCsrfToken(leftCtx), sessions.rotateCsrfToken(rightCtx)]);
    const [leftFresh, rightFresh] = await Promise.all([sessions.resolve(left.sessionToken), sessions.resolve(right.sessionToken)]);
    assert.ok(leftFresh); assert.ok(rightFresh);
    assert.ok(safeHashEquals(leftFresh.csrfTokenHash, leftCsrf));
    assert.ok(safeHashEquals(rightFresh.csrfTokenHash, rightCsrf));
    await Promise.all([sessions.revoke(leftFresh), sessions.revoke(rightFresh)]);
    assert.equal(await sessions.resolve(left.sessionToken), null);
    assert.equal(await sessions.resolve(right.sessionToken), null);
    assert.equal(await prisma.userSession.count({where:{userId:peer.id}}),1);
  } finally {
    await prisma.$disconnect();
  }
});


test('email-only login never issues a session for ambiguous active Company identities', async () => {
  const email = 'ambiguous@example.invalid';
  const identity = { id: randomUUID(), companyId: randomUUID(), email, passwordHash: 'synthetic-hash' };
  const other = { ...identity, id: randomUUID(), companyId: randomUUID() };
  let rows = [identity, other];
  let verified = 0;
  let dummy = 0;
  let issued = 0;
  const prisma = { user: { findMany: async (query: unknown) => {
    assert.deepEqual(query, {
      where: { email, isActive: true, company: { isActive: true } },
      select: { id: true, companyId: true, email: true, passwordHash: true },
      take: 2,
    });
    return rows;
  } } } as unknown as PrismaService;
  const passwords = {
    verify: async () => { verified++; return true; },
    consumeVerificationCost: async () => { dummy++; },
  } as unknown as PasswordService;
  const sessions = { create: async (candidate: unknown) => {
    issued++;
    assert.deepEqual(candidate, identity);
    return {
      sessionToken: 'synthetic-session', csrfToken: 'synthetic-csrf', expiresAt: new Date(),
      user: { id: identity.id, companyId: identity.companyId, email, displayName: 'Synthetic' },
    };
  } } as unknown as SessionService;
  const service = new AuthService(prisma, passwords, sessions);
  await assert.rejects(() => service.login(email, 'synthetic-password'), UnauthorizedException);
  rows = [other, identity];
  await assert.rejects(() => service.login(email, 'synthetic-password'), UnauthorizedException);
  assert.equal(verified, 0);
  assert.equal(dummy, 2);
  assert.equal(issued, 0);
  rows = [identity];
  const login = await service.login(email.toUpperCase(), 'synthetic-password');
  assert.equal(login.user.companyId, identity.companyId);
  assert.equal(verified, 1);
  assert.equal(issued, 1);
});
