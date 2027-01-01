import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile, lstat, symlink, link, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';

import { LocalDocumentStorage } from './local-document-storage.service';

async function withStorageEnvironment(
  nodeEnv: string,
  run: (root: string) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(
    path.join(os.tmpdir(), 'construction-erp-storage-ready-'),
  );
  const previousRoot = process.env.STORAGE_ROOT;
  const previousNodeEnv = process.env.NODE_ENV;
  const previousDeploymentId = process.env.STORAGE_DEPLOYMENT_ID;

  process.env.STORAGE_ROOT = root;
  process.env.NODE_ENV = nodeEnv;
  try {
    await run(root);
  } finally {
    if (previousRoot === undefined) delete process.env.STORAGE_ROOT;
    else process.env.STORAGE_ROOT = previousRoot;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousDeploymentId === undefined) delete process.env.STORAGE_DEPLOYMENT_ID;
    else process.env.STORAGE_DEPLOYMENT_ID = previousDeploymentId;
    await rm(root, { recursive: true, force: true });
  }
}

test('local document storage readiness performs and cleans up a real write probe', async () => {
  await withStorageEnvironment('test', async (root) => {
    const storage = new LocalDocumentStorage();
    await storage.assertReady();
    assert.deepEqual(await readdir(root), []);
  });
});

test('production readiness keeps the deployment sentinel and cleans only its probe', async () => {
  await withStorageEnvironment('production', async (root) => {
    process.env.STORAGE_DEPLOYMENT_ID = 'readiness-spec';
    await writeFile(
      path.join(root, '.construction-erp-storage-ready'),
      'construction-erp-production-storage-v1:readiness-spec\n',
      { mode: 0o600 },
    );

    const storage = new LocalDocumentStorage();
    await storage.assertReady();

    assert.deepEqual(
      (await readdir(root)).sort(),
      ['.construction-erp-storage-ready'],
    );
  });
});


test('production reads validate storage identity without requiring write capacity', async () => {
  await withStorageEnvironment('production', async (root) => {
    process.env.STORAGE_DEPLOYMENT_ID = 'read-spec';
    await writeFile(
      path.join(root, '.construction-erp-storage-ready'),
      'construction-erp-production-storage-v1:read-spec\n',
      { mode: 0o600 },
    );

    const storageKey = '11111111-1111-4111-8111-111111111111';
    await writeFile(path.join(root, storageKey), 'existing-document');

    const storage = new LocalDocumentStorage();
    (
      storage as unknown as {
        probeWriteReadiness: () => Promise<void>;
      }
    ).probeWriteReadiness = async () => {
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    };

    assert.equal((await storage.read(storageKey)).toString('utf8'), 'existing-document');
  });
});

test('production rollback removal validates storage identity without requiring a write probe', async () => {
  await withStorageEnvironment('production', async (root) => {
    process.env.STORAGE_DEPLOYMENT_ID = 'rollback-spec';
    await writeFile(
      path.join(root, '.construction-erp-storage-ready'),
      'construction-erp-production-storage-v1:rollback-spec\n',
      { mode: 0o600 },
    );

    const storageKey = '00000000-0000-4000-8000-000000000000';
    await writeFile(path.join(root, storageKey), 'rollback-me');

    const storage = new LocalDocumentStorage();
    (
      storage as unknown as {
        probeWriteReadiness: () => Promise<void>;
      }
    ).probeWriteReadiness = async () => {
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    };

    await storage.remove(storageKey);

    assert.deepEqual(
      (await readdir(root)).sort(),
      ['.construction-erp-storage-ready'],
    );
  });
});


test('ordinary uploads persist regular files with operator-controlled read access and stream temporary uploads', async () => {
  await withStorageEnvironment('test', async root => {
    const storage = new LocalDocumentStorage();
    const bytes = Buffer.from('ordinary byte upload');
    const written = await storage.put(bytes);
    assert.deepEqual(await storage.read(written.storageKey), bytes);
    assert.equal((await lstat(path.join(root,written.storageKey))).mode & 0o777,0o644 & ~process.umask());
    const temp = path.join(root,'synthetic-upload.tmp');
    const large = Buffer.alloc(256 * 1024 + 9, 42);
    await writeFile(temp,large,{mode:0o600});
    const copied = await storage.putFile(temp);
    assert.equal((await lstat(path.join(root,copied.storageKey))).mode & 0o777,0o644 & ~process.umask());
    assert.deepEqual(await storage.read(copied.storageKey),large);
    assert.deepEqual(await readFile(temp),large);
    await storage.remove(copied.storageKey);
    await storage.remove(copied.storageKey);
    await assert.rejects(storage.read(copied.storageKey));
  });
});

test('unsafe aliases under UUID storage keys cannot be read or rollback-removed', async () => {
  await withStorageEnvironment('test', async root => {
    const storage = new LocalDocumentStorage();
    const outside = path.join(root,'unrelated-file');
    await writeFile(outside,'not a managed document',{mode:0o600});
    const symlinkKey='11111111-1111-4111-8111-111111111111';
    const hardlinkKey='22222222-2222-4222-8222-222222222222';
    await symlink(outside,path.join(root,symlinkKey));
    await assert.rejects(storage.read(symlinkKey));
    await assert.rejects(storage.remove(symlinkKey));
    assert.equal((await lstat(path.join(root,symlinkKey))).isSymbolicLink(),true);
    await link(outside,path.join(root,hardlinkKey));
    await assert.rejects(storage.read(hardlinkKey));
    await assert.rejects(storage.remove(hardlinkKey));
    assert.equal(await readFile(outside,'utf8'),'not a managed document');
  });
});

test('production identity refuses a linked deployment sentinel', async () => {
  await withStorageEnvironment('production', async root => {
    process.env.STORAGE_DEPLOYMENT_ID='linked-sentinel';
    const alias = path.join(root,'unrelated-sentinel');
    await writeFile(alias,'construction-erp-production-storage-v1:linked-sentinel\n',{mode:0o600});
    await symlink(alias,path.join(root,'.construction-erp-storage-ready'));
    const storage = new LocalDocumentStorage();
    await assert.rejects(storage.assertReady());
    assert.deepEqual((await readdir(root)).sort(),['.construction-erp-storage-ready','unrelated-sentinel']);
  });
});

// This existing compiled spec is explicitly listed in the API test command.
// Execute the raw Node filesystem regressions without a shared workflow or
// package-script edit; the child uses the same Node executable as CI.
test('private document I/O source regression suite passes', () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [
    '--test', path.resolve(__dirname, '../../src/documents/private-document-io.test.mjs'),
  ], { env, encoding: 'utf8', timeout: 60_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
