// Read-only XP-D01 checkpoint operator. The supplied DATABASE_URL must be
// the actual intended runtime login on an isolated candidate/restore DB.
// Never prints credentials, roles, table data or database connection errors.
import { PrismaClient } from '@prisma/client';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { assertXpRuntimeRole } = require('../dist/authorization/xp-runtime-role-preflight.js');
if (process.env.XP_ROLE_PREFLIGHT_DISPOSABLE !== 'YES') {
  console.error('XP role preflight requires explicit isolated target confirmation');
  process.exit(1);
}
const url = new URL(process.env.DATABASE_URL ?? 'postgresql://invalid.invalid/');
if (!['127.0.0.1','localhost'].includes(url.hostname) || !/^\/xp_role_[a-z0-9_]+$/.test(url.pathname)) {
  console.error('XP role preflight requires a named isolated loopback xp_role_ database');
  process.exit(1);
}
const prisma = new PrismaClient();
try {
  await assertXpRuntimeRole(prisma);
  console.log(JSON.stringify({status:'XP_RUNTIME_ROLE_PREFLIGHT_PASS',readOnly:true,fullSecurityAdmission:false}));
} catch {
  console.error('XP_RUNTIME_ROLE_PREFLIGHT_HOLD');
  process.exitCode=1;
} finally {
  await prisma.$disconnect();
}
