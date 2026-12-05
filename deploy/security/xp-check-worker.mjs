import { createRequire } from 'node:module';
import { isAbsolute } from 'node:path';
import { readXpCheckDatabaseCredential } from './xp-check-credential-file.mjs';
import { readXpCheckKey, checkUuid } from './xp-check-key-file.mjs';
import { checkEvidenceStorage, readCheckRequest } from './xp-check-worker-io.mjs';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
require('reflect-metadata');
const { ForbiddenException } = require('@nestjs/common');
const { PrismaService } = require('./dist/prisma/prisma.service.js');
const { AuthorizationService } = require('./dist/authorization/authorization.service.js');
const { ProjectScopeService } = require('./dist/authorization/project-scope.service.js');
const { ProjectAccessService } = require('./dist/projects/project-access.service.js');
const { executeXpSignedRootCheck } = require('./dist/authorization/xp-signed-check-executor.js');

const env = process.env;
let db;
let key;
try {
  const signerUid = Number(env.XP_CHECK_SIGNER_UID);
  const apiUid = Number(env.XP_CHECK_API_UID);
  const targetId = env.XP_CHECK_TARGET_ID;
  const keyId = env.XP_CHECK_KEY_ID;
  const writerRole = env.XP_CHECK_WRITER_ROLE;
  if (env.XP_CHECK_WORKER_ENABLED !== 'YES' || process.getuid() !== signerUid || process.geteuid() !== signerUid ||
      !env.CREDENTIALS_DIRECTORY || !isAbsolute(env.CREDENTIALS_DIRECTORY) ||
      !checkUuid.test(targetId) || !checkUuid.test(keyId) || !writerRole ||
      !/^[a-z_][a-z0-9_]{0,62}$/.test(writerRole) ||
      env.DATABASE_URL !== undefined || env.XP_MIGRATION_DATABASE_URL !== undefined ||
      env.XP_CHECK_KEY_ADMIN_DATABASE_URL !== undefined) throw new Error('XP_CHECK_WORKER_HOLD');

  const { companyId, sessionToken, csrfToken, childId, command } = await readCheckRequest(process.stdin);
  const storage = await checkEvidenceStorage(env.XP_CHECK_DOCUMENTS_ROOT, env.XP_CHECK_STORAGE_DEPLOYMENT_ID,
    Number(env.XP_CHECK_MAX_DOCUMENT_BYTES));
  key = await readXpCheckKey({ directory: env.XP_CHECK_KEY_DIRECTORY, documentsRoot: env.XP_CHECK_DOCUMENTS_ROOT,
    keyId, signerUid, apiUid });
  const url = new URL(await readXpCheckDatabaseCredential(env.CREDENTIALS_DIRECTORY, signerUid));
  if (url.protocol !== 'postgresql:' || decodeURIComponent(url.username) !== writerRole ||
      !url.password || url.search !== '?schema=public' || url.hash) throw new Error('XP_CHECK_WORKER_HOLD');
  db = new PrismaService({ datasourceUrl: url.href });
  const access = new ProjectAccessService(db, new ProjectScopeService(new AuthorizationService()));
  await executeXpSignedRootCheck(db, access, storage, { targetId, keyId, writerRole, key },
    { companyId, sessionToken, csrfToken }, childId, command);
  console.log('XP_CHECK_WORKER_COMMITTED');
} catch (error) {
  const denied = error instanceof ForbiddenException ||
    (error?.code === 'P2010' && String(error?.meta?.code) === '42501' &&
      String(error?.meta?.message).includes('XP_CHECK_CAPABILITY_DENIED'));
  console.log(denied ? 'XP_CHECK_WORKER_DENIED' : 'XP_CHECK_WORKER_HOLD');
  process.exitCode = denied ? 3 : 1;
} finally {
  key?.fill(0);
  await db?.$disconnect();
}
