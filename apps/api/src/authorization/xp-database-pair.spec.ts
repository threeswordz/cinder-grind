import assert from 'node:assert/strict';
import test from 'node:test';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { assertXpDatabasePair, assertXpDatabaseDistinct } from './xp-database-pair';
import { xpRuntimeRoleChecks } from './xp-runtime-role-preflight';

type Identity={login:string;effective:string;db:string;schema:string};
const id=(login:string,db='candidate'):Identity=>({login,effective:login,db,schema:'public'});
const safe=Object.fromEntries(xpRuntimeRoleChecks.map(k=>[k,true]));
function client(identity:Identity,acquired:boolean,role:Record<string,boolean>=safe){
 const calls:string[]=[];
 const tx={$queryRaw:async<T>(q:Prisma.Sql):Promise<T>=>{
   const s=q.sql;
   if(s.includes('pg_control_system')){calls.push('fingerprint');return [{identity:'synthetic-database-instance'}] as T;}
   if(s.includes('current_database()::text')){calls.push('identity');return [identity] as T;}
   if(s.includes('pg_try_advisory_xact_lock')){calls.push('lock');return [{acquired}] as T;}
   calls.push('preflight');return [role] as T;
 }} as unknown as Prisma.TransactionClient;
 return {calls,$transaction:async<T>(work:(tx:Prisma.TransactionClient)=>Promise<T>)=>work(tx)};
}
test('distinct real logins and same database lock plus complete role check pass',async()=>{
 const owner=client(id('owner'),true), app=client(id('app'),false);
 await assertXpDatabasePair(owner,app);
 assert.deepEqual(owner.calls,['identity','lock']);
 assert.deepEqual(app.calls,['identity','lock','preflight']);
});
test('wrong database, same login, SET ROLE, unlocked challenge and failed role deny',async()=>{
 for(const app of [client(id('app','other'),false),client(id('owner'),false),
  client({...id('app'),effective:'owner'},false),client(id('app'),true),
  client(id('app'),false,{...safe,noTriggerBypass:false})]){
   await assert.rejects(assertXpDatabasePair(client(id('owner'),true),app));
 }
});
test('pre-migration identity check does not pretend runtime role is admitted',async()=>{
 const app=client(id('app'),false);
 await assertXpDatabasePair(client(id('owner'),true),app,false);
 assert.deepEqual(app.calls,['identity','lock']);
});

test('restore identity challenge rejects the same database even under a different login',async()=>{
 await assertXpDatabaseDistinct(client(id('source'),true),client(id('restored'),true));
 await assert.rejects(assertXpDatabaseDistinct(client(id('source'),true),client(id('different-login'),false)));
});

test('restore pair validates actual owner fingerprint before runtime proof',async()=>{
 const expected=createHash('sha256').update('synthetic-database-instance').digest('hex');
 await assertXpDatabasePair(client(id('owner'),true),client(id('app'),false),true,expected);
 await assert.rejects(assertXpDatabasePair(client(id('owner'),true),client(id('app'),false),true,'0'.repeat(64)));
});
