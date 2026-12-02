import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

// Dormant protocol primitive for the isolated CHECK signer, not an HTTP signer
// or an admission path. The caller must independently authenticate and derive
// the canonical fenced proof; no general runtime process may hold the key.
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const UINT = /^(0|[1-9][0-9]{0,19})$/;
const MAX_U64 = 18446744073709551615n;
const ROLE = /^[A-Z][A-Z0-9_]{0,79}$/;
const PERMISSION = /^[a-z][a-z0-9_.]{0,119}$/;
const required = ['documents.document.view','inventory.receipt.view','inventory.receiving.check','inventory.receiving.view'];
const fields = ['targetId','keyId','transactionId','epoch','companyId','userId','sessionId','rootId','revisionId','checkId','requestKey','rootVersion','factsDigest','evidenceDigest','operationDigest','roleCodes','permissionCodes','projectIds','issuedAt','expiresAt'];
function deny() { throw new Error('XP_CHECK_CAPABILITY_DENIED'); }
function matches(value, pattern) { return typeof value === 'string' && pattern.exec(value)?.[0] === value; }
function uint(value) { return matches(value,UINT) && BigInt(value)<=MAX_U64; }
function list(values,pattern,min=1) {
  return Array.isArray(values) && values.length>=min && Array.from(values).every((v,i)=>matches(v,pattern)&&(i===0||values[i-1]<v));
}
// Fixed tuple with ASCII delimiters for an independently implementable SQL
// verifier. Reject noncanonical input instead of normalizing signed claims.
export function xpCheckCapabilityBytes(p) {
  if (!p || typeof p!=='object' || Array.isArray(p) || Object.keys(p).length!==fields.length || !fields.every(k=>Object.hasOwn(p,k))) deny();
  if (!['targetId','keyId','companyId','userId','sessionId','rootId','revisionId','checkId','requestKey'].every(k=>matches(p[k],UUID)) ||
      !['factsDigest','evidenceDigest','operationDigest'].every(k=>matches(p[k],HASH)) || !uint(p.transactionId) || p.transactionId==='0' || !uint(p.epoch) ||
      !Number.isSafeInteger(p.rootVersion)||p.rootVersion<2||p.rootVersion>2147483647 ||
      !list(p.roleCodes,ROLE)||!p.roleCodes.includes('PROCUREMENT_OFFICER')||!list(p.permissionCodes,PERMISSION)||!required.every(k=>p.permissionCodes.includes(k))||!list(p.projectIds,UUID,2) ||
      !Number.isSafeInteger(p.issuedAt)||p.issuedAt<0||!Number.isSafeInteger(p.expiresAt)||p.expiresAt<=p.issuedAt||p.expiresAt-p.issuedAt>60) deny();
  return Buffer.from(['XP_CHECK_CAPABILITY_V1',...fields.map(k=>Array.isArray(p[k])?p[k].join(','):String(p[k]))].join('\n'),'ascii');
}
function mac(key,proof) {
  if (!Buffer.isBuffer(key)||key.length!==32) deny();
  return createHmac('sha256',key).update(xpCheckCapabilityBytes(proof)).digest();
}
function live(proof,now) {
  if (!Number.isSafeInteger(now)||now<proof.issuedAt||now>=proof.expiresAt) deny();
}
// These tuples must come from the signer's independently trusted canonical
// read, never from a request body. Match the existing XP_ROOT_V1 evidence digest
// and verify actual storage bytes for every current evidence row before signing.
export async function issueXpCheckCapability(key,proof,evidence,read,now) {
  const signedBytes=xpCheckCapabilityBytes(proof);
  live(proof,now);
  if (!Array.isArray(evidence)||evidence.length===0||typeof read!=='function') deny();
  const tuples=evidence.map(row=>Array.isArray(row)?[...row]:deny());
  if (tuples.some((r,i)=>r.length!==11||!matches(r[0],UUID)||!matches(r[1],UUID)||!matches(r[3],HASH)||r[8]!=='LOCAL'||typeof r[9]!=='string'||!r[9]||!Number.isSafeInteger(r[10])||r[10]<=0||(i>0&&tuples[i-1][0]>=r[0]))) deny();
  const digest=createHash('sha256').update(JSON.stringify(['XP_ROOT_V1','evidence',tuples])).digest('hex');
  if (digest!==proof.evidenceDigest) deny();
  for (const row of tuples) {
    let bytes;
    try { bytes=await read(row[9]); } catch { deny(); }
    if (!Buffer.isBuffer(bytes)||bytes.length!==row[10]||createHash('sha256').update(bytes).digest('hex')!==row[3]) deny();
  }
  // Reject mutation of the proof while asynchronous reads are in flight.
  if (!signedBytes.equals(xpCheckCapabilityBytes(proof))) deny();
  return mac(key,proof).toString('hex');
}
// Verify against independently derived expected claims, not decoded claims
// from the submitted token. Database transaction provenance and one-use
// insertion remain separate obligations of the eventual SQL verifier.
export function verifyXpCheckCapability(key,expected,signature,now) {
  const expectedMac=mac(key,expected);
  live(expected,now);
  if (!matches(signature,HASH)||!timingSafeEqual(expectedMac,Buffer.from(signature,'hex'))) deny();
}
