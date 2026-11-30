import { randomInt } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { assertXpRuntimeRole } from './xp-runtime-role-preflight';

type Query = { $queryRaw<T>(query: Prisma.Sql): Promise<T> };
type Client = { $transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> };
type Identity = { login: string; effective: string; db: string; schema: string };
const identity = Prisma.sql`SELECT session_user::text AS login,current_user::text AS effective,current_database()::text AS db,current_schema()::text AS schema`;
function reject(): never { throw new Error('XP_DATABASE_PAIR_HOLD'); }
async function readIdentity(tx: Query): Promise<Identity> {
 const rows = await tx.$queryRaw<Identity[]>(identity);
 const row=rows[0];
 if(rows.length!==1||!row||!row.login||row.login!==row.effective||!row.db||row.schema!=='public') reject();
 return row;
}
async function lock(tx:Query,a:number,b:number):Promise<boolean>{
 const rows=await tx.$queryRaw<{acquired:boolean}[]>(Prisma.sql`SELECT pg_catalog.pg_try_advisory_xact_lock(${a}::int,${b}::int) AS acquired`);
 if(rows.length!==1||typeof rows[0]?.acquired!=='boolean') reject();
 return rows[0]!.acquired;
}
// An unpredictable transaction-level lock is scoped to this actual database,
// not a URL string or hostname. Both clients must use distinct actual logins.
// The challenge is released automatically even on failure. No persisted writes.
export async function assertXpDatabasePair(migration: Client,runtime: Client,checkRuntime=true):Promise<void>{
 const a=randomInt(1,2147483647),b=randomInt(1,2147483647);
 await migration.$transaction(async owner=>{
   const expected=await readIdentity(owner);
   if(!(await lock(owner,a,b))) reject();
   await runtime.$transaction(async app=>{
     const actual=await readIdentity(app);
     if(actual.login===expected.login||actual.db!==expected.db||await lock(app,a,b)) reject();
     if(checkRuntime) await assertXpRuntimeRole(app);
   });
 });
}

// Recovery verification must prove the restored target is NOT the source,
// even when host aliases, login names or connection strings differ.
export async function assertXpDatabaseDistinct(source: Client,target: Client):Promise<void>{
 const a=randomInt(1,2147483647),b=randomInt(1,2147483647);
 await source.$transaction(async original=>{
   await readIdentity(original);
   if(!(await lock(original,a,b))) reject();
   await target.$transaction(async restored=>{
     await readIdentity(restored);
     if(!(await lock(restored,a,b))) reject();
   });
 });
}
