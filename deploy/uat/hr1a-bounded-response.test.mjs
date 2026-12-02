import assert from 'node:assert/strict';
import test from 'node:test';
import { readBoundedHrResponse } from './hr1a-bounded-response.mjs';

const LIMIT = 1024 * 1024;
const encoder = new TextEncoder();
function stream(chunks, headers = {}) {
  let cancelled = false, index = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (index < chunks.length) controller.enqueue(chunks[index++]);
      else controller.close();
    },
    cancel() { cancelled = true; },
  });
  return { response: new Response(body, { headers }), cancelled: () => cancelled };
}
test('accepts split UTF-8 and exact byte limit', async () => {
  const bytes = encoder.encode('a••••');
  const { response } = stream([bytes.slice(0, 2), bytes.slice(2)]);
  assert.equal(await readBoundedHrResponse(response), 'a••••');
  assert.equal((await readBoundedHrResponse(new Response('x'.repeat(LIMIT)))).length, LIMIT);
});
test('rejects oversized advertised length before consuming and cancels stream', async () => {
  for (const length of [String(LIMIT + 1), '-1', 'abc', '1, 2']) {
    const f = stream([encoder.encode('synthetic')], { 'content-length': length });
    await assert.rejects(readBoundedHrResponse(f.response), /UNBOUNDED_RESPONSE/);
    assert.equal(f.cancelled(), true);
  }
});
test('rejects unadvertised and underreported actual overflow', async () => {
  for (const headers of [{}, { 'content-length': '1' }]) {
    const f = stream([new Uint8Array(LIMIT), new Uint8Array(1), new Uint8Array(1)], headers);
    await assert.rejects(readBoundedHrResponse(f.response), /UNBOUNDED_RESPONSE/);
    assert.equal(f.cancelled(), true);
  }
});
test('limits UTF-8 bytes, not JS character count', async () => {
  await assert.rejects(readBoundedHrResponse(new Response('•'.repeat(400000))), /UNBOUNDED_RESPONSE/);
});
test('rejects malformed and incomplete UTF-8', async () => {
  for (const bytes of [[0xff], [0xe2, 0x80]]) {
    await assert.rejects(readBoundedHrResponse(new Response(Uint8Array.from(bytes))), TypeError);
  }
});
test('empty body stays empty; caller must reject invalid JSON', async () => {
  assert.equal(await readBoundedHrResponse(new Response(null)), '');
});
