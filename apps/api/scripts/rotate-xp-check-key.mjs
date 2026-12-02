import { PrismaClient } from '@prisma/client';
import { createRequire } from 'node:module';
import { checkUuid, readXpCheckKey } from '../../../deploy/security/xp-check-key-file.mjs';

const require = createRequire(import.meta.url);
const { readXpRecoveryFingerprint } = require('../dist/authorization/xp-database-pair.js');
const [targetId, keyId, replaces] = process.argv.slice(2);
const { XP_CHECK_KEY_ADMIN_DATABASE_URL: url, XP_CHECK_EXPECTED_DATABASE_SHA256: fingerprint,
  XP_CHECK_WRITER_ROLE: writerRole, XP_CHECK_KEY_DIRECTORY: directory,
  XP_CHECK_DOCUMENTS_ROOT: documentsRoot, XP_CHECK_SIGNER_UID: signer, XP_CHECK_API_UID: api } = process.env;

let db;
let key;
try {
  if (process.argv.length !== 5 || !checkUuid.test(targetId) || !checkUuid.test(keyId) ||
      (replaces !== 'none' && !checkUuid.test(replaces)) || replaces === keyId ||
      !/^[0-9a-f]{64}$/.test(fingerprint) || !writerRole || !/^[a-z_][a-z0-9_]{0,62}$/.test(writerRole) || !url ||
      !/^[1-9][0-9]*$/.test(signer) || !/^[1-9][0-9]*$/.test(api)) {
    throw new Error('XP_CHECK_KEY_ROTATION_HOLD');
  }
  key = await readXpCheckKey({ directory, documentsRoot, keyId, signerUid: Number(signer), apiUid: Number(api) });
  db = new PrismaClient({ datasourceUrl: url });
  await db.$transaction(async tx => {
    if (await readXpRecoveryFingerprint(tx) !== fingerprint) throw new Error('XP_CHECK_KEY_ROTATION_HOLD');
    // A key may be bound in the next statements. Disable bind-value logging
    // for this transaction, including on errors, or fail before those statements.
    await tx.$executeRaw`SET LOCAL log_parameter_max_length = 0`;
    await tx.$executeRaw`SET LOCAL log_parameter_max_length_on_error = 0`;
    await tx.$executeRaw`LOCK TABLE xp_check_private.signing_keys IN EXCLUSIVE MODE NOWAIT`;
    const [writer] = await tx.$queryRaw`
      SELECT rolname::text AS name FROM pg_catalog.pg_roles AS r
      WHERE r.rolname = ${writerRole}::name AND r.rolcanlogin AND r.rolname <> session_user
        AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members WHERE member = r.oid)
    `;
    if (!writer) throw new Error('XP_CHECK_KEY_ROTATION_HOLD');

    const active = await tx.$queryRaw`
      SELECT key_id::text AS id FROM xp_check_private.signing_keys
      WHERE target_id = ${targetId}::uuid AND writer_role = ${writerRole}::name AND active
    `;
    if (replaces === 'none' ? active.length !== 0 : active.length !== 1 || active[0]?.id !== replaces) {
      throw new Error('XP_CHECK_KEY_ROTATION_HOLD');
    }
    const [existing] = await tx.$queryRaw`
      SELECT EXISTS (SELECT 1 FROM xp_check_private.signing_keys
        WHERE key_id = ${keyId}::uuid OR key_bytes = ${key}::bytea) AS reused
    `;
    if (existing?.reused !== false) throw new Error('XP_CHECK_KEY_ROTATION_HOLD');
    if (replaces !== 'none') {
      await tx.$executeRaw`UPDATE xp_check_private.signing_keys SET active = false WHERE key_id = ${replaces}::uuid`;
    }
    await tx.$executeRaw`
      INSERT INTO xp_check_private.signing_keys (key_id, target_id, writer_role, key_bytes, active)
      VALUES (${keyId}::uuid, ${targetId}::uuid, ${writerRole}::name, ${key}::bytea, true)
    `;
  });
  console.log('XP_CHECK_KEY_GENERATION_ACTIVE', keyId);
} catch {
  console.error('XP_CHECK_KEY_ROTATION_HOLD');
  process.exitCode = 1;
} finally {
  key?.fill(0);
  await db?.$disconnect();
}
