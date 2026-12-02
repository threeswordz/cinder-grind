// HR1-A evidence transport: bound actual bytes before buffering or parsing.
const LIMIT = 1024 * 1024;
export async function readBoundedHrResponse(response) {
  const advertised = response.headers.get('content-length');
  if (advertised !== null && (!/^\d+$/.test(advertised) || Number(advertised) > LIMIT)) {
    await response.body?.cancel().catch(() => {});
    throw new Error('UNBOUNDED_RESPONSE');
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let total = 0, text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > LIMIT) throw new Error('UNBOUNDED_RESPONSE');
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}
