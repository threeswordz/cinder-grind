import assert from 'node:assert/strict';
import test from 'node:test';
import { ForbiddenException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthenticatedUserContext } from './auth.types';
import { SessionService } from './session.service';

const identity = { id: 'synthetic-user', companyId: 'synthetic-company', email: 'synthetic@example.invalid', passwordHash: 'verified-hash' };
const auth: AuthenticatedUserContext = { userId: identity.id, companyId: identity.companyId, sessionId: 'synthetic-session', email: identity.email, displayName: 'Synthetic', roleCodes: [], permissions: [], csrfTokenHash: 'current-csrf' };

function conflict(code = 'P2034', sqlstate?: string) {
  return new Prisma.PrismaClientKnownRequestError('synthetic aborted transaction', { code, clientVersion: '6.19.3', ...(sqlstate ? { meta: { code: sqlstate } } : {}) });
}

function fixture(options: { before?: Error[]; after?: Error; change?: 'password' | 'csrf' | 'revoked' | 'expired' } = {}) {
  const trace: string[] = [];
  let attempts = 0, committed = 0;
  const prisma = {
    async $transaction<T>(work: (tx: unknown) => Promise<T>, opts: { isolationLevel: string }) {
      assert.equal(opts.isolationLevel, 'Serializable');
      const attempt = ++attempts;
      trace.push('begin:' + attempt);
      const tx = {
        $queryRaw: async (sql: TemplateStringsArray, company: string) => {
          if (sql.join('?').includes('xp_session_effective_expiry')) {
            return [{ expiresAt: new Date(attempt > 1 && options.change === 'expired' ? 0 : Date.now() + 60_000) }];
          }
          assert.match(sql.join('?'), /xp_authority_epoch_advance/);
          assert.equal(company, identity.companyId);
          trace.push('fence:' + attempt);
          const error = options.before?.[attempt - 1];
          if (error) throw error;
          return [{epoch: 1n}];
        },
        user: {
          findFirst: async () => {
            trace.push('credential:' + attempt);
            return { ...identity, displayName: 'Synthetic', passwordHash: attempt > 1 && options.change === 'password' ? 'reset-hash' : identity.passwordHash };
          },
          update: async () => { trace.push('lastLogin:' + attempt); },
        },
        userSession: {
          create: async () => { trace.push('issue:' + attempt); return {id: 'session-' + attempt}; },
          findFirst: async () => {
            trace.push('session:' + attempt);
            if (attempt > 1 && options.change === 'revoked') return null;
            return { expiresAt: new Date(attempt > 1 && options.change === 'expired' ? 0 : Date.now() + 60_000), revokedAt: null, csrfTokenHash: attempt > 1 && options.change === 'csrf' ? 'rotated-csrf' : auth.csrfTokenHash };
          },
          update: async () => { trace.push('rotate:' + attempt); },
          updateMany: async () => { trace.push('revoke:' + attempt); return {count: 1}; },
        },
      };
      try {
        const result = await work(tx);
        if (attempt === 1 && options.after) throw options.after;
        committed++;
        trace.push('commit:' + attempt);
        return result;
      } catch (error) { trace.push('rollback:' + attempt); throw error; }
    },
  } as unknown as PrismaService;
  return { service: new SessionService(prisma), trace, attempts: () => attempts, commits: () => committed };
}

test('session issuance retries fresh fences on P2010 serialization/deadlock and P2034', async () => {
  const f = fixture({before:[conflict('P2010','40001'), conflict('P2010','40P01'), conflict()]});
  const result = await f.service.create(identity);
  assert.equal(result.sessionId, 'session-4');
  assert.equal(f.attempts(),4);
  assert.equal(f.commits(),1);
  assert.deepEqual(f.trace.filter(x=>x.startsWith('credential:')), ['credential:4']);
  assert.deepEqual(f.trace.filter(x=>x.startsWith('issue:')), ['issue:4']);
});

test('session issuance rechecks credential on retry after a commit-time serialization abort', async () => {
  const f = fixture({after:conflict(), change:'password'});
  await assert.rejects(f.service.create(identity), UnauthorizedException);
  assert.equal(f.attempts(),2);
  assert.equal(f.commits(),0);
  assert.deepEqual(f.trace.filter(x=>x.startsWith('credential:')), ['credential:1','credential:2']);
  assert.deepEqual(f.trace.filter(x=>x.startsWith('issue:')), ['issue:1']);
});

test('CSRF rotation and logout retry complete transactions with current session state', async () => {
  for (const operation of ['rotateCsrfToken','revoke'] as const) {
    const f = fixture({after:conflict()});
    await f.service[operation](auth);
    assert.equal(f.attempts(),2);
    assert.equal(f.commits(),1);
    assert.deepEqual(f.trace.filter(x=>x.startsWith('session:')), ['session:1','session:2']);
    const prefix = operation === 'revoke' ? 'revoke:' : 'rotate:';
    assert.deepEqual(f.trace.filter(x=>x.startsWith(prefix)), [prefix+'1',prefix+'2']);
  }
});

test('retry does not bypass current CSRF, session expiry or revocation', async () => {
  const logout = fixture({after:conflict(),change:'csrf'});
  await assert.rejects(logout.service.revoke(auth), ForbiddenException);
  assert.equal(logout.commits(),0);
  assert.deepEqual(logout.trace.filter(x=>x.startsWith('revoke:')), ['revoke:1']);
  for (const change of ['expired','revoked'] as const) {
    const f = fixture({after:conflict(),change});
    await assert.rejects(f.service.rotateCsrfToken(auth), UnauthorizedException);
    assert.equal(f.commits(),0);
    assert.deepEqual(f.trace.filter(x=>x.startsWith('rotate:')), ['rotate:1']);
  }
});

test('exhaustion fails closed as 503; unrelated and ambiguous failures are never retried', async () => {
  const busy = fixture({before:Array.from({length:4},()=>conflict())});
  await assert.rejects(busy.service.revoke(auth), (e:unknown)=>e instanceof ServiceUnavailableException && e.getStatus()===503);
  assert.equal(busy.attempts(),4);
  assert.equal(busy.commits(),0);
  for (const error of [conflict('P2010','42501'), conflict('P2028'), new Error('connection lost')]) {
    const f = fixture({after:error});
    await assert.rejects(f.service.create(identity), (e:unknown)=>e===error);
    assert.equal(f.attempts(),1);
    assert.equal(f.commits(),0);
  }
});
