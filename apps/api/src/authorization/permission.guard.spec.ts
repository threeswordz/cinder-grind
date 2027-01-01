import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';

import { AuthGuard } from '../auth/auth.guard';
import { CompanyIdentityController } from '../finance/company-identity.controller';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { AuthorizationService } from './authorization.service';
import { PermissionGuard } from './permission.guard';
import { RequireAnyPermissions, RequirePermissions, REQUIRED_ANY_PERMISSIONS_KEY } from './permissions.decorator';

function contextFor(
  auth?: AuthenticatedUserContext,
  handler: Function = function handler() {},
  owner: Function = class TestController {},
): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => owner,
    switchToHttp: () => ({
      getRequest: () => ({ headers: {}, auth }),
      getResponse: () => ({}),
      getNext: () => undefined,
    }),
  } as unknown as ExecutionContext;
}

function authWith(permissions: string[]): AuthenticatedUserContext {
  return {
    sessionId: '00000000-0000-0000-0000-000000000001',
    userId: '00000000-0000-0000-0000-000000000002',
    companyId: '00000000-0000-0000-0000-000000000003',
    email: 'user@example.com',
    displayName: 'User',
    roleCodes: [],
    permissions,
    csrfTokenHash: '0'.repeat(64),
  };
}

test('permission guard allows all explicitly required permissions', () => {
  const reflector = {
    get: () => undefined,
    getAllAndOverride: () => ['admin.users.manage'],
  } as unknown as Reflector;
  const guard = new PermissionGuard(reflector, new AuthorizationService());

  assert.equal(
    guard.canActivate(contextFor(authWith(['admin.users.manage']))),
    true,
  );
});

test('permission guard rejects missing permission', () => {
  const reflector = {
    get: () => undefined,
    getAllAndOverride: () => ['finance.payment.approve'],
  } as unknown as Reflector;
  const guard = new PermissionGuard(reflector, new AuthorizationService());

  assert.throws(
    () => guard.canActivate(contextFor(authWith([]))),
    (error: unknown) => error instanceof ForbiddenException,
  );
});

test('permission guard requires authentication on dynamic service-owned routes', () => {
  const reflector = { get: () => undefined, getAllAndOverride: () => undefined } as unknown as Reflector;
  const guard = new PermissionGuard(reflector, new AuthorizationService());
  assert.throws(() => guard.canActivate(contextFor()), UnauthorizedException);
  assert.equal(guard.canActivate(contextFor(authWith([]))), true);
});

test('permission guard rejects malformed explicit metadata rather than allowing a protected route', () => {
  for (const required of [null, [], [''], 'admin.users.manage', Array(1)]) {
    const reflector = { get: () => undefined, getAllAndOverride: () => required } as unknown as Reflector;
    const guard = new PermissionGuard(reflector, new AuthorizationService());
    assert.throws(() => guard.canActivate(contextFor(authWith(['admin.users.manage']))), ForbiddenException);
  }
});


const voucherPermissions = ['finance.payment.view', 'finance.petty_cash.view', 'finance.reimbursement.view'];

test('heading declares exactly the three voucher permissions with authentication before authorization', () => {
  const reflector = new Reflector();
  const owner = CompanyIdentityController, handler = owner.prototype.heading;
  const guard = new PermissionGuard(reflector, new AuthorizationService());
  assert.deepEqual(reflector.get(GUARDS_METADATA, owner), [AuthGuard, PermissionGuard]);
  assert.deepEqual(reflector.get(REQUIRED_ANY_PERMISSIONS_KEY, handler), voucherPermissions);
  assert.equal(reflector.get(REQUIRED_ANY_PERMISSIONS_KEY, owner), undefined);
  for (const permissions of [...voucherPermissions.map(code => [code]), voucherPermissions]) {
    assert.equal(guard.canActivate(contextFor(authWith(permissions), handler, owner)), true);
  }
  for (const permissions of [[], ['finance.ap.view'], ['projects.access_all'], ['finance.payment.create']]) {
    assert.throws(() => guard.canActivate(contextFor(authWith(permissions), handler, owner)), ForbiddenException);
  }
  assert.throws(() => guard.canActivate(contextFor(undefined, handler, owner)), UnauthorizedException);
});

test('explicit any-of rejects malformed metadata even when an alternative or all-of permission is held', () => {
  class TestController {
    @RequirePermissions('admin.users.manage')
    route() {}
  }
  const handler = TestController.prototype.route;
  const guard = new PermissionGuard(new Reflector(), new AuthorizationService());
  for (const invalid of [null, [], [''], 'finance.payment.view', Array(1), {}, [null],
    [' finance.payment.view'], ['finance.payment.view '], ['finance.payment.view', ''],
    ['finance.payment.view', 'finance.payment.view']]) {
    Reflect.defineMetadata(REQUIRED_ANY_PERMISSIONS_KEY, invalid, handler);
    assert.throws(() => guard.canActivate(contextFor(authWith(['admin.users.manage', 'finance.payment.view']), handler, TestController)), ForbiddenException);
  }
});

test('any-of and effective all-of declarations must both pass without changing all-of override semantics', () => {
  @RequirePermissions('class.one', 'class.two')
  class TestController {
    @RequireAnyPermissions('alternative.one', 'alternative.two')
    inherited() {}

    @RequirePermissions('method.one', 'method.two')
    @RequireAnyPermissions('alternative.one', 'alternative.two')
    overridden() {}
  }
  const guard = new PermissionGuard(new Reflector(), new AuthorizationService());
  for (const [handler, all] of [
    [TestController.prototype.inherited, ['class.one', 'class.two']],
    [TestController.prototype.overridden, ['method.one', 'method.two']],
  ] as const) {
    for (const permissions of [[], all, ['alternative.one'], [all[0], 'alternative.two']]) {
      assert.throws(() => guard.canActivate(contextFor(authWith([...permissions]), handler, TestController)), ForbiddenException);
    }
    for (const alternative of ['alternative.one', 'alternative.two']) {
      assert.equal(guard.canActivate(contextFor(authWith([...all, alternative]), handler, TestController)), true);
    }
  }
});

test('explicit class any-of metadata is unsupported and denies even an otherwise authorized handler', () => {
  class TestController {
    @RequireAnyPermissions('finance.payment.view')
    route() {}
  }
  const guard = new PermissionGuard(new Reflector(), new AuthorizationService());
  Reflect.defineMetadata(REQUIRED_ANY_PERMISSIONS_KEY, ['finance.payment.view'], TestController);
  assert.throws(() => guard.canActivate(contextFor(authWith(['finance.payment.view']), TestController.prototype.route, TestController)), ForbiddenException);
});
