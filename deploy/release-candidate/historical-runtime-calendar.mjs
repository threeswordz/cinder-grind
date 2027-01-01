import {createHash} from 'node:crypto';
import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {isAbsolute, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

// Only the eight reviewed historical sources; no arbitrary historical adaptation.
const scriptPath = 'deploy/uat/runtime-acceptance.mjs';
export const historicalCalendarBlobs = Object.freeze({
  '65857a384005e1734028ffb6945b1077ed3449e5': '79a008a3720d925b42a7c4b7faf50d029fd7bc71',
  'fc52a867c96a8b3a369b480b9799bad1a5e9f399': '4d194ffdf8ffd651747f954b594b50af24162f6d',
  'e86ed846f30ac3feeb09f74ba9084571b9955520': '4d194ffdf8ffd651747f954b594b50af24162f6d',
  '3a5ae8a92083a2bd03f4159b1e84d0565e7e78ec': '4d194ffdf8ffd651747f954b594b50af24162f6d',
  '34e022d5807d3e16458437a02ebba669ba838c6a': '4d194ffdf8ffd651747f954b594b50af24162f6d',
  '5209c30a1b7b282a603ba09d4a5bd82a700a183f': '4d194ffdf8ffd651747f954b594b50af24162f6d',
  'd2b790801119fb1b5b4176ad416086ee7363d091': '4d194ffdf8ffd651747f954b594b50af24162f6d',
  '59d67d1f2e54e6bfde51e4c5be336ea97906bf52': 'b37c32a7c2bdd9a0bfb8172d68084c1e8227febc',
});
const REQUEST = `const budgetDraft1 = await request(
  pm,
  '/budget/projects/' + projectId + '/revisions',
  {
    method: 'POST',
    json: { revisionNote: 'Original Budget' },
    expected: 201,
  },
);`;
const OLD_EXPRESSION = String.raw`/^BR26-\d{3}$/.test(budgetDraft1.data.data.revisionNumber)`;
const ASSERTION = `check(
  ${OLD_EXPRESSION},
  'Budget Revision business number was not generated from the configured sequence.',
);`;
const CAPTURED = `const budgetRevisionRequestBefore = new Date();
${REQUEST}
const budgetRevisionRequestAfter = new Date();
check(
  budgetRevisionRequestBefore <= budgetRevisionRequestAfter &&
    budgetRevisionRequestBefore.getUTCFullYear() === budgetRevisionRequestAfter.getUTCFullYear(),
  'Budget Revision UTC request timing was ambiguous.',
);`;
const MARKER = 'HISTORICAL_RUNTIME_CALENDAR_OBSERVED ';
const REPLACEMENT = String.raw`check(
  typeof budgetDraft1.data.data.revisionNumber === 'string' &&
    budgetDraft1.data.data.revisionNumber.length === 8 &&
    new RegExp('^BR' + String(budgetRevisionRequestBefore.getUTCFullYear()).slice(-2) + '-\\d{3}$').test(budgetDraft1.data.data.revisionNumber),
  'Budget Revision business number was not generated from the configured sequence.',
);
console.log('${MARKER}' + JSON.stringify({
  beforeUtc: budgetRevisionRequestBefore.toISOString(),
  afterUtc: budgetRevisionRequestAfter.toISOString(),
  utcYear: budgetRevisionRequestBefore.getUTCFullYear(),
  revisionNumber: budgetDraft1.data.data.revisionNumber,
}));`;

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const gitBlob = bytes => createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
const git = (cwd, ...args) => execFileSync('git', args, {cwd, encoding:'utf8'}).trimEnd();
const fullSha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const once = (source, anchor) => source.indexOf(anchor) !== -1 &&
  source.indexOf(anchor) === source.lastIndexOf(anchor);

export function transformCalendarSource(source) {
  // Explicit, unique byte anchors; no global regex, clock override or response rewrite.
  if (!once(source, REQUEST) || !once(source, ASSERTION) || !once(source, OLD_EXPRESSION) ||
      source.indexOf(REQUEST) >= source.indexOf(ASSERTION) ||
      source.includes('budgetRevisionRequestBefore') || source.includes(MARKER))
    throw Error('Historical calendar source anchors are not exact and unique');
  const transformed = source.replace(REQUEST, () => CAPTURED).replace(ASSERTION, () => REPLACEMENT);
  if (!once(transformed, CAPTURED) || !once(transformed, REPLACEMENT) ||
      transformed.replace(CAPTURED, () => REQUEST).replace(REPLACEMENT, () => ASSERTION) !== source)
    throw Error('Historical calendar transformation changed unexpected bytes');
  return transformed;
}

export function deriveHistoricalCalendar(previous, bytes) {
  if (!Object.hasOwn(historicalCalendarBlobs, previous) || !Buffer.isBuffer(bytes) ||
      gitBlob(bytes) !== historicalCalendarBlobs[previous])
    throw Error('Unregistered historical calendar predecessor or wrong source blob');
  const source = bytes.toString('utf8');
  if (!Buffer.from(source, 'utf8').equals(bytes)) throw Error('Invalid historical UTF-8 source');
  const derived = Buffer.from(transformCalendarSource(source), 'utf8');
  return {originalBlob:gitBlob(bytes), derivedSha256:sha(derived), derived};
}

function pinnedSource(repo, previous) {
  if (!Object.hasOwn(historicalCalendarBlobs, previous)) throw Error('Unregistered historical calendar predecessor');
  const object = previous + ':' + scriptPath;
  if (git(repo, 'rev-parse', object) !== historicalCalendarBlobs[previous])
    throw Error('Historical calendar tracked source blob mismatch');
  return execFileSync('git', ['show', object], {cwd:repo});
}
const sameKeys = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort());
const ciFields = {workflow:'GITHUB_WORKFLOW',workflowRef:'GITHUB_WORKFLOW_REF',runId:'GITHUB_RUN_ID',
  runNumber:'GITHUB_RUN_NUMBER',runAttempt:'GITHUB_RUN_ATTEMPT',job:'GITHUB_JOB',repository:'GITHUB_REPOSITORY'};
export function calendarCiIdentity(env) {
  const hosted = env.GITHUB_ACTIONS === 'true';
  const identity = {provider:hosted?'github-actions':'native',
    ...Object.fromEntries(Object.entries(ciFields).map(([key, name])=>[key,hosted?env[name]:null]))};
  if (hosted && (Object.values(identity).some(value=>typeof value!=='string'||!value) || identity.job!=='rehearse'))
    throw Error('Historical calendar requires complete rehearsal job identity');
  return identity;
}
function exactCi(actual, expected) {
  const keys = ['provider',...Object.keys(ciFields)];
  return sameKeys(actual,keys) && sameKeys(expected,keys) &&
    keys.every(key=>actual[key]===expected[key]) &&
    (actual.provider==='native'?Object.keys(ciFields).every(key=>actual[key]===null):
      actual.provider==='github-actions' && actual.job==='rehearse' &&
      Object.keys(ciFields).every(key=>typeof actual[key]==='string' && actual[key].length>0));
}
function dateMillis(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))
    throw Error('Invalid historical calendar UTC timestamp');
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== value)
    throw Error('Invalid historical calendar UTC timestamp');
  return +date;
}
export function assertCalendarObservation(observation) {
  if (!sameKeys(observation,['beforeUtc','afterUtc','utcYear','revisionNumber']))
    throw Error('Missing or malformed historical calendar observation');
  const before = dateMillis(observation.beforeUtc), after = dateMillis(observation.afterUtc);
  const year = new Date(before).getUTCFullYear();
  if (after < before || new Date(after).getUTCFullYear() !== year || observation.utcYear !== year)
    throw Error('Historical calendar UTC request timing was ambiguous');
  if (typeof observation.revisionNumber !== 'string' || observation.revisionNumber.length !== 8 ||
      !new RegExp('^BR' + String(year).slice(-2) + '-\\d{3}$').test(observation.revisionNumber))
    throw Error('Historical calendar business number does not match independent UTC year');
  return {before, after};
}

// A same-run matrix rehearsal has a 30-minute job limit; allow up to a day
// for the dependent collect job to be scheduled. Missing/stale/future proof
// fails closed, even with a matching claimed run identity.
const MAX_AGE = 24 * 60 * 60 * 1000;
const MAX_EXECUTION = 30 * 60 * 1000;
export function assertHistoricalCalendarProof(proof, previous, release, ci, repo, now=Date.now()) {
  if (!sameKeys(proof,['version','previousReleaseCommit','releaseCommit','releaseTree','originalBlob',
    'derivedSha256','startedUtc','finishedUtc','observation','childStatus','cleanup','ci']) ||
    proof.version!==1 || proof.previousReleaseCommit!==previous || proof.releaseCommit!==release ||
    !fullSha(release) || proof.childStatus!==0 || proof.cleanup!=='PASS' || !exactCi(proof.ci,ci))
    throw Error('Missing or inconsistent historical calendar provenance');
  const identityTree = git(repo,'rev-parse',release+'^{tree}');
  const pinned = deriveHistoricalCalendar(previous,pinnedSource(repo,previous));
  if (proof.releaseTree!==identityTree || proof.originalBlob!==pinned.originalBlob ||
      proof.derivedSha256!==pinned.derivedSha256)
    throw Error('Historical calendar source or derived hash mismatch');
  const start = dateMillis(proof.startedUtc), finish = dateMillis(proof.finishedUtc);
  const {before,after} = assertCalendarObservation(proof.observation);
  if (!Number.isFinite(now) || start>before || after>finish || finish>now || now-start>MAX_AGE || finish-start>MAX_EXECUTION)
    throw Error('Historical calendar proof is stale or outside execution dates');
}

function assertCleanCheckout(root, expected) {
  if (!fullSha(expected) || realpathSync(git(root,'rev-parse','--show-toplevel'))!==realpathSync(root) ||
      git(root,'rev-parse','HEAD')!==expected || git(root,'status','--porcelain','--untracked-files=no'))
    throw Error('Historical calendar requires exact clean tracked checkout');
}
function outside(root, other) {
  const path = relative(realpathSync(root), resolve(other));
  return path==='..' || path.startsWith('../') || isAbsolute(path);
}

export function runHistoricalCalendar(previousRoot, previous, release, evidenceFile, {cwd=process.cwd(),env=process.env}={}) {
  if (!Object.hasOwn(historicalCalendarBlobs, previous)) throw Error('Unregistered historical calendar predecessor');
  previousRoot = realpathSync(previousRoot);
  assertCleanCheckout(previousRoot,previous);
  assertCleanCheckout(cwd,release);
  const file = join(previousRoot,scriptPath);
  if (!lstatSync(file).isFile() || realpathSync(file)!==file) throw Error('Historical calendar source must be a regular tracked file');
  const original = readFileSync(file), pinned = pinnedSource(cwd,previous);
  if (!original.equals(pinned)) throw Error('Historical calendar checkout bytes do not match pinned source');
  const derived = deriveHistoricalCalendar(previous,original);
  const releaseTree = git(cwd,'rev-parse','HEAD^{tree}');
  const ci = calendarCiIdentity(env);
  evidenceFile = resolve(evidenceFile);
  if (existsSync(evidenceFile)) throw Error('Historical calendar evidence already exists');
  if (!outside(previousRoot,realpathSync(resolve(evidenceFile,'..'))) ||
      !outside(cwd,realpathSync(resolve(evidenceFile,'..'))))
    throw Error('Historical calendar evidence must be outside both tracked checkouts');
  const directory = mkdtempSync(join(realpathSync(tmpdir()),'erp-historical-calendar-'));
  let observation, finishedUtc;
  const startedUtc = new Date().toISOString();
  try {
    if (!outside(previousRoot,directory) || !outside(cwd,directory)) throw Error('Historical calendar executable must be outside both checkouts');
    const executable = join(directory,'runtime-acceptance.mjs');
    writeFileSync(executable,derived.derived,{mode:0o600,flag:'wx'});
    if (sha(readFileSync(executable))!==derived.derivedSha256) throw Error('Derived historical calendar bytes changed');
    // Exactly the original cwd and inherited actor/DB/runtime environment.
    const child = spawnSync(process.execPath,[executable],{cwd,env,encoding:'utf8',
      stdio:['inherit','pipe','inherit'],maxBuffer:16*1024*1024});
    process.stdout.write(child.stdout??'');
    if (child.error || child.signal || child.status!==0)
      throw Error('Historical runtime acceptance child failed (status '+child.status+', signal '+child.signal+')');
    if (sha(readFileSync(executable))!==derived.derivedSha256) throw Error('Derived historical calendar bytes changed during execution');
    const markers = child.stdout.split(/\r?\n/).filter(line=>line.startsWith(MARKER));
    if (markers.length!==1) throw Error('Historical runtime acceptance did not emit exactly one calendar observation');
    observation = JSON.parse(markers[0].slice(MARKER.length));
    assertCalendarObservation(observation);
    assertCleanCheckout(previousRoot,previous);
    assertCleanCheckout(cwd,release);
    if (!readFileSync(file).equals(original)) throw Error('Historical runtime source changed during execution');
    finishedUtc = new Date().toISOString();
  } finally {
    rmSync(directory,{recursive:true,force:true});
    if (existsSync(directory)) throw Error('Historical calendar executable cleanup failed');
  }
  const proof = {version:1,previousReleaseCommit:previous,releaseCommit:release,releaseTree,
    originalBlob:derived.originalBlob,derivedSha256:derived.derivedSha256,startedUtc,finishedUtc,
    observation,childStatus:0,cleanup:'PASS',ci};
  assertHistoricalCalendarProof(proof,previous,release,ci,cwd);
  writeFileSync(evidenceFile,JSON.stringify(proof)+'\n',{mode:0o600,flag:'wx'});
  return proof;
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [mode,...args] = process.argv.slice(2);
  if (mode==='registered' && args.length===1 && fullSha(args[0]))
    console.log(Object.hasOwn(historicalCalendarBlobs,args[0])?'YES':'NO');
  else if (mode==='run' && args.length===4)
    runHistoricalCalendar(...args);
  else throw Error('Usage: historical-runtime-calendar.mjs registered <previous> | run <previous-root> <previous> <release> <evidence-file>');
}
