import { PrismaClient } from '@prisma/client';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {assertXpDatabasePair}=require('../dist/authorization/xp-database-pair.js');
const mode=process.argv[2];
if(!['before-migrate','after-migrate'].includes(mode)||!process.env.XP_MIGRATION_DATABASE_URL||!process.env.DATABASE_URL){
 console.error('XP_DATABASE_PAIR_HOLD');process.exit(1);
}
const migration=new PrismaClient({datasourceUrl:process.env.XP_MIGRATION_DATABASE_URL});
const runtime=new PrismaClient({datasourceUrl:process.env.DATABASE_URL});
try{
 await assertXpDatabasePair(migration,runtime,mode==='after-migrate');
 console.log(JSON.stringify({status:'XP_DATABASE_PAIR_PASS',phase:mode,fullSecurityAdmission:false}));
}catch{
 console.error('XP_DATABASE_PAIR_HOLD');process.exitCode=1;
}finally{
 await Promise.allSettled([migration.$disconnect(),runtime.$disconnect()]);
}
