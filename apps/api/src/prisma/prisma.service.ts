import { ForbiddenException, Injectable, OnModuleDestroy, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { currentRequest, RequestActor } from '../auth/request-actor';
import { assertXpRuntimeRole } from '../authorization/xp-runtime-role-preflight';

type TransactionOptions = { maxWait?: number; timeout?: number; isolationLevel?: Prisma.TransactionIsolationLevel };

const accessEnded = () => new UnauthorizedException({ code: 'INVALID_SESSION', detail: 'The session is invalid or has expired.' });

function bindFailure(error: unknown): unknown {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2010') return error;
  const code = String(error.meta?.code);
  if (code === '42501' && String(error.meta?.message).includes('HR_ACCESS_ENDED')) return accessEnded();
  // A confirmation, relink or sign-out wrote a locked row after this transaction's snapshot.
  if (code === '40001' || code === '40P01') return new Prisma.PrismaClientKnownRequestError(error.message, { code: 'P2034', clientVersion: error.clientVersion });
  return error;
}

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private mayBind?: boolean;

  // F3-2: every transaction of an HTTP request binds the departure cutoff as its last statement, so a change
  // that has not committed by then rolls back. Writes made outside a transaction are not covered.
  override $transaction<P extends Prisma.PrismaPromise<unknown>[]>(queries: [...P], options?: { isolationLevel?: Prisma.TransactionIsolationLevel }): Promise<{ [K in keyof P]: Awaited<P[K]> }>;
  override $transaction<R>(work: (tx: Prisma.TransactionClient) => Promise<R>, options?: TransactionOptions): Promise<R>;
  override $transaction(work: unknown, options?: TransactionOptions): Promise<unknown> {
    const request = currentRequest();
    const run = work as (tx: Prisma.TransactionClient) => Promise<unknown>;
    if (!request || request.exempt) return super.$transaction(run, options);
    // A list of queries has no last statement to bind.
    if (typeof work !== 'function') return Promise.reject(new Error('Request transactions must be interactive'));
    return this.bounded(request.actor, run, options);
  }

  private async bounded(actor: RequestActor | undefined, work: (tx: Prisma.TransactionClient) => Promise<unknown>, options?: TransactionOptions): Promise<unknown> {
    const identity = actor && await this.canBind() ? actor : undefined;
    let deadline = Infinity;
    try {
      return await super.$transaction(async tx => {
        if (!identity) {
          // No identity to bind, or a login that may not bind one: such a transaction may only read.
          const before = await this.rowsWritten(tx), result = await work(tx);
          if (await this.rowsWritten(tx) !== before) throw new ForbiddenException({ code: 'ACCESS_CUTOFF_UNBOUND', detail: 'This change cannot be checked against the access cutoff.' });
          return result;
        }
        const result = await work(tx);
        deadline = await this.bindCutoff(tx, identity);
        return result;
      }, options);
    } catch (error) {
      // At the cutoff PostgreSQL ends the transaction or the connection, which surfaces in several shapes.
      if (performance.now() >= deadline - 5) throw accessEnded();
      throw error;
    }
  }

  private async bindCutoff(tx: Prisma.TransactionClient, { companyId, userId, sessionId }: RequestActor): Promise<number> {
    const started = performance.now();
    try {
      const [row] = await tx.$queryRaw<{ left_ms: string | null }[]>`SELECT public.xp_access_cutoff_bind(${companyId}::uuid, ${userId}::uuid, ${sessionId}::uuid)::text AS left_ms`;
      return row?.left_ms ? started + Number(row.left_ms) : Infinity;
    } catch (error) {
      throw bindFailure(error);
    }
  }

  // Rows this connection has written and not yet reported. Compared before and after the work, because the
  // counters can still hold earlier transactions of the same pooled connection.
  private async rowsWritten(tx: Prisma.TransactionClient): Promise<string> {
    const [row] = await tx.$queryRaw<{ counting: string; written: string }[]>`SELECT current_setting('track_counts') AS counting,
      coalesce(sum(pg_stat_get_xact_tuples_inserted(oid)+pg_stat_get_xact_tuples_updated(oid)+pg_stat_get_xact_tuples_deleted(oid)),0)::text AS written
      FROM pg_class WHERE relkind IN ('r','p')`;
    if (row?.counting !== 'on') throw new ForbiddenException({ code: 'ACCESS_CUTOFF_UNBOUND', detail: 'This change cannot be checked against the access cutoff.' });
    return row.written;
  }

  private async canBind(): Promise<boolean> {
    return this.mayBind ??= (await this.$queryRaw<{ allowed: boolean }[]>`SELECT has_function_privilege('public.xp_access_cutoff_bind(uuid,uuid,uuid)', 'EXECUTE') AS allowed`)[0]?.allowed === true;
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    if (process.env.NODE_ENV === 'production') {
      try {
        if (process.env.XP_MIGRATION_DATABASE_URL !== undefined) throw new Error('migration credential in runtime');
        await assertXpRuntimeRole(this);
      } catch {
        await this.$disconnect();
        throw new Error('XP_RUNTIME_ROLE_STARTUP_HOLD');
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
