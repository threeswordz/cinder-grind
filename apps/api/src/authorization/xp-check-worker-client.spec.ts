import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import assert from 'node:assert/strict';
import { createConnection, createServer } from 'node:net';
import test from 'node:test';
import { requestXpCheck } from './xp-check-worker-client';

const id = '71bd1a80-d4fa-42ca-9efc-d791e907af54';
const request = {
  companyId: id,
  sessionToken: 'A'.repeat(43),
  csrfToken: 'B'.repeat(43),
  childId: id,
  command: { requestKey: id, expectedRootVersion: 2, reason: 'Physical count verified' },
};

test('CHECK worker transport forwards the exact command and handles bounded, complete replies', async () => {
  let response = 'XP_CHECK_WORKER_COMMITTED\n';
  const received: unknown[] = [];
  const server = createServer({ allowHalfOpen: true }, socket => {
    let input = '';
    socket.setEncoding('utf8').on('data', chunk => { input += chunk; });
    socket.on('end', () => {
      received.push(JSON.parse(input));
      socket.end(response);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const send = () => requestXpCheck(request, () => createConnection(address.port, '127.0.0.1'));
    await send();
    response = 'XP_CHECK_WORKER_DENIED\n';
    await assert.rejects(send, ForbiddenException);
    for (const malformed of ['', 'XP_CHECK_WORKER_COMMITTED\nextra', 'x'.repeat(80)]) {
      response = malformed;
      await assert.rejects(send, ServiceUnavailableException);
    }
    assert.deepEqual(received, Array.from({ length: 5 }, () => request));
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
