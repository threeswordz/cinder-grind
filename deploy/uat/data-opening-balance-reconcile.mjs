import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { isDataIntakeFixture, requireFixtureUrl } from './data-intake-fixture-identity.mjs';
import { createHash } from 'node:crypto';
import { batchLimit, dimension, sourceDimensions, isSyntheticCompany, verifyOpeningBalanceSourcePin } from './data-opening-balance-source.mjs';

import { checkOpeningTargetPinMode, bindOpeningTargetPin } from './data-opening-balance-target-pin.mjs';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));

function hold(code) {
  return { status: 'HOLD', code, writeCount: 0, actualImport: false, productionAuthorized: false };
}

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const SHA = /^[a-f0-9]{64}$/u;
const need = v => { if (!v) throw Error('OPENING_BALANCE_MAPPING_INVALID'); };
const uuid = v => typeof v === 'string' && UUID.test(v);
const hash = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const shape = (v, keys) => v && Object.getPrototypeOf(v) === Object.prototype && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k));
function physicalMapping({identity,companyCode,payload,expectedSourceFingerprint,mapping}) {
  need(typeof identity === 'string' && /^[a-f0-9]{32}$/u.test(identity));
  need(verifyOpeningBalanceSourcePin(companyCode,payload,expectedSourceFingerprint).status === 'SYNTHETIC_OPENING_BALANCE_SOURCE_PIN_MATCH');
  need(shape(mapping,['companyId','accounts','projects']) && uuid(mapping.companyId));
  function exact(entries,keys,code,id) {
    need(Array.isArray(entries) && entries.length === keys.size && entries.length <= batchLimit);
    const map = new Map(), ids = new Set();
    for (const e of entries) {
      need(shape(e,[code,id]) && keys.has(e[code]) && !map.has(e[code]) && uuid(e[id]) && !ids.has(e[id]));
      map.set(e[code],e[id]);ids.add(e[id]);
    }
    return new Map([...map].sort(([a],[b]) => a<b?-1:a>b?1:0));
  }
  const accounts = exact(mapping.accounts,new Set(payload.rows.map(r=>r.accountCode)),'accountCode','accountId');
  const projects = exact(mapping.projects,new Set(payload.rows.map(r=>r.projectCode).filter(v=>v!==null)),'projectCode','projectId');
  const fingerprint = hash(['SYNTHETIC_OPENING_BALANCE_PHYSICAL_V1',identity,companyCode,expectedSourceFingerprint,mapping.companyId,[...accounts],[...projects]]);
  return {companyId:mapping.companyId,accounts,projects,fingerprint};
}
// Prepare independently retained source-to-target identities; no target read.
export function pinOwnedOpeningBalanceMapping(input) {
  try { return physicalMapping(structuredClone(input)).fingerprint; } catch { return null; }
}
function prepare(input) {
  const args = structuredClone(input);
  const {url,identity,companyCode,payload,expectedSourceFingerprint,targetPinMode,expectedTargetFingerprint,mapping,expectedMappingFingerprint} = args;
  if (!isSyntheticCompany(companyCode)) return hold('INTAKE_SCOPE_INVALID');
  const expected = sourceDimensions(payload);
  if (!expected) return hold('OPENING_BALANCE_SOURCE_INVALID');
  // Legacy unpinned synthetic mode remains available; pinned mode requires the independent preflight receipt.
  if (expectedSourceFingerprint !== undefined) {
    const pin = verifyOpeningBalanceSourcePin(companyCode,payload,expectedSourceFingerprint);
    if (pin.status === 'HOLD') return pin;
  }
  const invalidTargetPin = checkOpeningTargetPinMode(targetPinMode,expectedSourceFingerprint,expectedTargetFingerprint);
  if (invalidTargetPin) return invalidTargetPin;
  try { requireFixtureUrl(url,identity); } catch { return hold('DISPOSABLE_DATABASE_REQUIRED'); }
  let mapped;
  if (mapping !== undefined || expectedMappingFingerprint !== undefined) {
    if (process.env.NODE_ENV !== 'test' || url !== process.env.DATA_INTAKE_FIXTURE_DATABASE_URL) return hold('DISPOSABLE_DATABASE_REQUIRED');
    try {
      mapped = physicalMapping(args);
      need(typeof expectedMappingFingerprint === 'string' && SHA.test(expectedMappingFingerprint) && mapped.fingerprint === expectedMappingFingerprint && ['fingerprint','compare'].includes(targetPinMode));
    } catch { return hold('OPENING_BALANCE_MAPPING_INVALID'); }
  }
  return {args,mapped,read:async tx=>{
      if (!await isDataIntakeFixture(tx,identity)) return hold('DISPOSABLE_DATABASE_REQUIRED');
      const company = await tx.company.findFirst({
        where: { companyCode, isActive: true, baseCurrencyCode: 'THB' },
        select: { id: true },
      });
      if (!company) return hold('OPENING_BALANCE_TARGET_UNAVAILABLE');
      if (mapped && company.id !== mapped.companyId) return hold('OPENING_BALANCE_PHYSICAL_IDENTITY_MISMATCH');
      const journal = await tx.glJournal.findFirst({
        where: {
          companyId: company.id,
          sourceEventKey: payload.sourceEventKey, sourceType: 'SYNTHETIC_GENERAL',
          ruleRevision: { evidenceReference: 'DISPOSABLE_NATIVE_TEST_ONLY' },
          sealedAt: { not: null }, reversesJournalId: null, reversal: null, currencyCode: 'THB',
        },
        select: { id: true, ...(mapped ? {companyId:true} : {}), lines: {
          take: batchLimit + 1, orderBy: { lineNo: 'asc' },
          select: { lineNo: true, amountSatang: true, side: true,
            ...(mapped ? {companyId:true,journalId:true,accountId:true,projectId:true} : {}),
            account: { select: { code: true, ...(mapped ? {id:true,companyId:true} : {}) } },
            project: { select: { projectCode: true, ...(mapped ? {id:true,companyId:true} : {}) } } },
        } },
      });
      if (!journal || !Array.isArray(journal.lines) || journal.lines.length > batchLimit) return hold('OPENING_BALANCE_TARGET_UNAVAILABLE');
      if (mapped && journal.companyId !== mapped.companyId) return hold('OPENING_BALANCE_PHYSICAL_IDENTITY_MISMATCH');
      const actual = new Map();
      for (const line of journal.lines) {
        if (mapped) {
          const account = line.account, project = line.project;
          if (line.companyId !== mapped.companyId || line.journalId !== journal.id || !account || account.companyId !== mapped.companyId || line.accountId !== account.id || mapped.accounts.get(account.code) !== account.id ||
              (project === null ? line.projectId !== null : !project || project.companyId !== mapped.companyId || line.projectId !== project.id || mapped.projects.get(project.projectCode) !== project.id)) return hold('OPENING_BALANCE_PHYSICAL_IDENTITY_MISMATCH');
        }
        const key = dimension(line.account.code, line.project?.projectCode ?? null, line.side);
        actual.set(key, (actual.get(key) ?? 0n) + line.amountSatang);
      }
      const matches = actual.size === expected.size && [...expected].every(([key, total]) => actual.get(key) === total);
      if (!matches) return hold('OPENING_BALANCE_DIMENSION_MISMATCH');
      const targetEvidence = bindOpeningTargetPin({ mode: targetPinMode, sourcePin: expectedSourceFingerprint,
        targetPin: expectedTargetFingerprint, journalId: journal.id, lines: journal.lines });
      if (targetEvidence.status === 'HOLD') return targetEvidence;
      return { status: 'SYNTHETIC_OPENING_BALANCE_RECONCILED', dimensionsMatched: expected.size,
        ...(expectedSourceFingerprint === undefined ? {} : { sourceFingerprint: expectedSourceFingerprint }),
        ...(mapped ? {mappingFingerprint:mapped.fingerprint,physicalMappingVerified:true} : {}),
        ...targetEvidence, writeCount: 0, actualImport: false, productionAuthorized: false };
  }};
}
async function inOwnedReadback(url,prisma,read) {
  let owned;
  try {
    if (prisma !== undefined && (process.env.NODE_ENV !== 'test' || url !== process.env.DATA_INTAKE_FIXTURE_DATABASE_URL)) return hold('DISPOSABLE_DATABASE_REQUIRED');
    if (!prisma) { const {PrismaClient} = require('@prisma/client'); owned = new PrismaClient({datasourceUrl:url,log:[]}); }
    return await (prisma??owned).$transaction(async tx=>{
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      return read(tx);
    },{isolationLevel:'RepeatableRead'});
  } catch { return hold('OPENING_BALANCE_TARGET_UNAVAILABLE'); }
  finally { await owned?.$disconnect().catch(()=>{}); }
}
export async function reconcileOpeningBalance(input,{prisma}={}) {
  try {
    const p = prepare(input);if (p.status === 'HOLD') return p;
    return await inOwnedReadback(p.args.url,prisma,p.read);
  } catch { return hold('OPENING_BALANCE_TARGET_UNAVAILABLE'); }
}
function preparePair(input) {
  const {scopes} = structuredClone(input);
  need(Array.isArray(scopes)&&scopes.length===2);
  const prepared = scopes.map(prepare);
  need(prepared.every(p=>p.mapped&&p.args.targetPinMode==='compare'));
  prepared.sort((a,b)=>a.args.companyCode<b.args.companyCode?-1:1);
  const [a,b]=prepared;
  need(a.args.identity===b.args.identity&&a.args.url===b.args.url&&a.args.companyCode!==b.args.companyCode&&a.mapped.companyId!==b.mapped.companyId);
  for (const k of ['accounts','projects']) { const ids = new Set(a.mapped[k].values());need([...b.mapped[k].values()].every(id=>!ids.has(id))); }
  const fingerprint=hash(['SYNTHETIC_OPENING_BALANCE_PAIR_V1',a.args.identity,prepared.map(p=>[p.args.companyCode,p.mapped.fingerprint,p.args.expectedSourceFingerprint,p.args.expectedTargetFingerprint])]);
  return {prepared,fingerprint,url:a.args.url};
}
// Both source/physical/target pins must already be independently retained.
export function pinMappedOpeningBalancePair(input) {
  try { return preparePair(input).fingerprint; } catch { return null; }
}
// Prepare only after all independently retained compare pins have been checked.
export function prepareMappedOpeningBalancePairReadback(input) {
    const args=structuredClone(input),p=preparePair(args);
    if (p.fingerprint!==args.expectedPairFingerprint) return hold('OPENING_BALANCE_PAIR_PIN_MISMATCH');
    return {url:p.url,read:async tx=>{
      const companies=[];
      for (const scope of p.prepared) {
        const result=await scope.read(tx);
        if (result.status!=='SYNTHETIC_OPENING_BALANCE_RECONCILED'||result.targetPinStatus!=='MATCHED'||result.physicalMappingVerified!==true) return hold('OPENING_BALANCE_PAIR_HOLD');
        companies.push({companyCode:scope.args.companyCode,dimensionsMatched:result.dimensionsMatched,sourceFingerprint:result.sourceFingerprint,mappingFingerprint:result.mappingFingerprint,targetFingerprint:result.targetFingerprint});
      }
      return {status:'SYNTHETIC_OPENING_BALANCE_PAIR_RECONCILED',pairFingerprint:p.fingerprint,companies,writeCount:0,actualImport:false,productionAuthorized:false};
    }};
}
export async function reconcileMappedOpeningBalancePair(input,{prisma}={}) {
  try {
    const p=prepareMappedOpeningBalancePairReadback(input);
    if(p.status==='HOLD')return p;
    return await inOwnedReadback(p.url,prisma,p.read);
  } catch { return hold('OPENING_BALANCE_PAIR_HOLD'); }
}

// Existing fixture command accepts only independently pinned compare input.
// Connection identity comes exclusively from the owned runner environment.
export async function runMappedOpeningBalanceFixtureInput(stream,{prisma}={}) {
  try {
    const url=process.env.DATA_INTAKE_FIXTURE_DATABASE_URL,identity=process.env.DATA_INTAKE_FIXTURE_IDENTITY;
    need(process.env.NODE_ENV==='test'&&typeof identity==='string'&&/^[a-f0-9]{32}$/u.test(identity));
    requireFixtureUrl(url,identity);
    const chunks=[];let bytes=0;
    for await(const chunk of stream){need(Buffer.isBuffer(chunk)||chunk instanceof Uint8Array);bytes+=chunk.byteLength;need(bytes<=1024*1024);chunks.push(chunk);}
    const input=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks)));
    need(shape(input,['scopes','expectedPairFingerprint'])&&Array.isArray(input.scopes)&&input.scopes.length===2&&typeof input.expectedPairFingerprint==='string'&&SHA.test(input.expectedPairFingerprint));
    const fields=['companyCode','payload','mapping','expectedSourceFingerprint','expectedMappingFingerprint','expectedTargetFingerprint'];
    need(input.scopes.every(s=>shape(s,fields)));
    return await reconcileMappedOpeningBalancePair({expectedPairFingerprint:input.expectedPairFingerprint,scopes:input.scopes.map(s=>({...s,url,identity,targetPinMode:'compare'}))},{prisma});
  } catch { return hold('OPENING_BALANCE_FIXTURE_INPUT_INVALID'); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  let result = hold('OPENING_BALANCE_SOURCE_INVALID');
  try {
    if (process.argv[2] === '--mapped-pair') {
      if (process.argv.length === 3) result = await runMappedOpeningBalanceFixtureInput(process.stdin);
    } else if ([3, 4].includes(process.argv.length) || (process.argv.length === 5 && process.argv[4] === 'fingerprint') || (process.argv.length === 6 && process.argv[4] === 'compare')) {
      const {readIntakeJson} = await import('./data-master-intake.mjs');
      result = await reconcileOpeningBalance({
        companyCode: process.argv[2], payload: await readIntakeJson(process.stdin),
        expectedSourceFingerprint: process.argv[3], targetPinMode: process.argv[4], expectedTargetFingerprint: process.argv[5],
        url: process.env.DATA_INTAKE_FIXTURE_DATABASE_URL, identity: process.env.DATA_INTAKE_FIXTURE_IDENTITY,
      });
    }
  } catch {}
  console.log(JSON.stringify(result));
  if (result.status === 'HOLD') process.exitCode = 1;
}
