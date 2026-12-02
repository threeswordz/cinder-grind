import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkEvidenceStorage, readCheckRequest } from './xp-check-worker-io.mjs';

test('isolated worker accepts only one bounded credential-bearing CHECK request', async () => {
  const request = { companyId: randomUUID(), sessionToken: 'A'.repeat(43),
    csrfToken: 'B'.repeat(43), childId: randomUUID(),
    command: { requestKey: randomUUID(), expectedRootVersion: 2, reason: 'Count verified' } };
  assert.deepEqual(await readCheckRequest([Buffer.from(JSON.stringify(request))]), request);
  for (const input of [Buffer.alloc(8193), Buffer.from([0xff]),
    Buffer.from(JSON.stringify({ ...request, facts: [] })),
    Buffer.from(JSON.stringify({ ...request, command: { ...request.command, expectedRootVersion: 0 } }))]) {
    await assert.rejects(readCheckRequest([input]));
  }
});

test('worker evidence reader pins Documents identity and denies symlinks and oversized content', async () => {
  const root = await mkdtemp(join(tmpdir(), 'xp-check-documents-'));
  try {
    const bytes = Buffer.from('verified bytes');
    const safe = randomUUID();
    const link = randomUUID();
    await writeFile(join(root, '.construction-erp-storage-ready'), 'construction-erp-production-storage-v1:fixture');
    await writeFile(join(root, safe), bytes);
    await symlink(join(root, safe), join(root, link));
    await assert.rejects(checkEvidenceStorage(root, 'wrong', bytes.length));
    const storage = await checkEvidenceStorage(root, 'fixture', bytes.length);
    assert.deepEqual(await storage.read(safe), bytes);
    await assert.rejects(storage.read(link));
    const bounded = await checkEvidenceStorage(root, 'fixture', bytes.length - 1);
    await assert.rejects(bounded.read(safe));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
