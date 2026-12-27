import { lineLabel } from './payroll-policy';
import { languages, say, type Language } from './payroll-words';

/**
 * One month of ERP payroll next to the payroll the company uses today (HR-04/HR-05). The other file stays in
 * this browser: nothing is stored or sent, and comparing changes no payroll.
 */
export type Half = 'FIRST' | 'SECOND' | 'MONTH';
export type ErpLine = { employeeCode: string; employeeName: string; problems: readonly string[]; result: { net: string; lines: readonly { code: string; amount: string }[]; company?: { sso: string; fund: string } } | null };
export type ErpRun = { half: 'FIRST' | 'SECOND'; employees: readonly ErpLine[] };
export type FileRow = { row: number; employeeCode: string; employeeName: string; half: Half; amounts: Readonly<Record<string, bigint>>; reason: string };
export type FileProblem = { row: number; code: 'NO_HEADER' | 'NO_ROWS' | 'QUOTE' | 'COLUMN_UNKNOWN' | 'COLUMN_TWICE' | 'CODE_MISSING' | 'HALF_INVALID' | 'NET_MISSING' | 'AMOUNT_INVALID' | 'PERSON_TWICE' | 'TOO_LARGE'; detail: string };
export type Difference = { key: string; other: bigint; erp: bigint };
export type Compared = { employeeCode: string; employeeName: string; half: Half; state: 'SAME' | 'DIFFERENT' | 'ONLY_ERP' | 'ONLY_FILE' | 'NOT_CALCULATED'; erpNet: bigint | null; otherNet: bigint | null; differences: Difference[]; unfinished: boolean; reason: string };
export type Comparison = { rows: Compared[]; same: number; explained: number; open: number; erpTotal: bigint; otherTotal: bigint };

const NET = 'NET', company = ['COMPANY_SSO', 'COMPANY_FUND'];
// Current payrolls usually list deductions without a minus sign, so both ways of writing them mean the same.
const deductions = new Set(['ABSENT', 'LATE', 'SSO', 'FUND', 'TAX']);
const codes = Object.keys(lineLabel).filter(code => code !== 'UNPAID_LEAVE' && code !== 'OT');
export const compareLabel: Readonly<Record<string, string>> = { [NET]: 'Net pay', ...Object.fromEntries(codes.map(code => [code, lineLabel[code]!])), ABSENT: 'Absent and unpaid leave', COMPANY_SSO: 'Company social security', COMPANY_FUND: 'Company welfare fund' };
const keys = Object.keys(compareLabel), fold = (value: string) => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const headings = { code: 'Employee code', name: 'Name', half: 'Pay round', reason: 'Reason for difference' } as const;
export const halfText: Readonly<Record<Half, string>> = { FIRST: 'First half', SECOND: 'Second half', MONTH: 'Whole month' };
// A blank file downloaded in one language can be read back while the screen shows another.
const everyWord = <T,>(entries: readonly (readonly [string, T])[]) => entries.flatMap(([label, value]) => languages.map(([language]) => [fold(say(language)(label)), value] as const));
const halves = new Map<string, Half>([...everyWord((Object.keys(halfText) as Half[]).map(half => [halfText[half], half] as const)), ['1', 'FIRST'], ['2', 'SECOND']]);

/** Whole satang, so no amount is ever rounded. Null when the text is not an amount. */
export function satang(text: string): bigint | null {
  let value = text.normalize('NFKC').replace(/[\s฿]/g, ''), minus = false;
  if (/^\(.*\)$/.test(value)) { minus = true; value = value.slice(1, -1); }
  const match = /^(-?)(\d{1,12}|\d{1,3}(?:,\d{3}){1,3})(?:\.(\d{1,2})0*)?$/.exec(value);
  if (!match || minus && match[1]) return null;
  const amount = BigInt(match[2]!.replace(/,/g, '')) * 100n + BigInt((match[3] ?? '').padEnd(2, '0'));
  return minus || match[1] ? -amount : amount;
}
export function amountOf(value: bigint): string {
  const size = value < 0n ? -value : value;
  return (value < 0n ? '-' : '') + (size / 100n).toString() + '.' + (size % 100n).toString().padStart(2, '0');
}
/** Excel saves Thai text as Windows-874 unless "CSV UTF-8" is chosen. */
export function decodeFile(bytes: Uint8Array): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-874').decode(bytes); }
}
/** Comma or semicolon files, and cells pasted from a spreadsheet. Null when a quote is never closed. */
function cells(text: string): string[][] | null {
  const body = text.replace(/^\uFEFF/, ''), top = body.split(/\r?\n/, 1)[0]!, mark = top.includes('\t') ? '\t' : top.split(';').length > top.split(',').length ? ';' : ',';
  const rows: string[][] = [];
  let line: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i]!;
    if (quoted) { if (c !== '"') cell += c; else if (body[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false; }
    else if (c === '"' && !cell) quoted = true;
    else if (c === mark) { line.push(cell); cell = ''; }
    else if (c === '\n') { rows.push([...line, cell.replace(/\r$/, '')]); line = []; cell = ''; }
    else cell += c;
  }
  if (quoted) return null;
  rows.push([...line, cell.replace(/\r$/, '')]);
  return rows;
}
const plain = (value: string | undefined) => (value ?? '').trim().replace(/^'(?=[=+\-@])/, '');

export function readFile(text: string): { rows: FileRow[]; problems: FileProblem[] } {
  const problems: FileProblem[] = [], fail = (row: number, code: FileProblem['code'], detail = '') => { problems.push({ row, code, detail }); };
  if (text.length > 2_000_000) return { rows: [], problems: [{ row: 0, code: 'TOO_LARGE', detail: '' }] };
  const table = cells(text);
  if (!table) return { rows: [], problems: [{ row: 0, code: 'QUOTE', detail: '' }] };
  const names = new Map(everyWord([...keys.map(key => [compareLabel[key]!, key] as const), ...Object.entries(headings).map(([key, label]) => [label, key] as const)]));
  const columns = table[0]!.map(cell => names.get(fold(cell)) ?? null);
  if (!['code', 'half', NET].every(key => columns.includes(key))) return { rows: [], problems: [{ row: 1, code: 'NO_HEADER', detail: '' }] };
  columns.forEach((key, at) => {
    const heading = plain(table[0]![at]);
    // An unknown column must not be dropped silently, or its amounts would look compared.
    if (!key && (heading || table.some(line => plain(line[at])))) fail(1, 'COLUMN_UNKNOWN', heading || String(at + 1));
    if (key && columns.indexOf(key) !== at) fail(1, 'COLUMN_TWICE', heading);
  });
  const rows: FileRow[] = [], seen = new Map<string, Set<Half>>();
  table.slice(1).forEach((line, i) => {
    const row = i + 2, of = (key: string) => plain(line[columns.indexOf(key)]), amounts: Record<string, bigint> = {};
    if (!line.some(cell => cell.trim())) return;
    const employeeCode = of('code'), half = halves.get(fold(of('half')));
    if (!employeeCode) return fail(row, 'CODE_MISSING');
    if (!half) return fail(row, 'HALF_INVALID', employeeCode);
    for (const key of keys) {
      const cell = columns.includes(key) ? of(key) : '';
      if (!cell || cell === '-') continue;
      const value = satang(cell);
      if (value === null) { fail(row, 'AMOUNT_INVALID', employeeCode + ' · ' + cell.slice(0, 40)); if (key === NET) return; } else amounts[key] = deductions.has(key) && value > 0n ? -value : value;
    }
    if (amounts[NET] === undefined) return fail(row, 'NET_MISSING', employeeCode);
    const used = seen.get(fold(employeeCode)) ?? new Set<Half>();
    // A whole month and one of its halves would count the same pay twice.
    if (used.has(half) || used.size && (half === 'MONTH' || used.has('MONTH'))) return fail(row, 'PERSON_TWICE', employeeCode);
    seen.set(fold(employeeCode), used.add(half));
    rows.push({ row, employeeCode, employeeName: columns.includes('name') ? of('name') : '', half, amounts, reason: columns.includes('reason') ? of('reason') : '' });
  });
  if (!rows.length && !problems.length) fail(0, 'NO_ROWS');
  return { rows, problems };
}

function erpAmounts(lines: readonly ErpLine[]): Record<string, bigint> {
  const sums: Record<string, bigint> = {}, add = (key: string, amount: string) => { sums[key] = (sums[key] ?? 0n) + satang(amount)!; };
  for (const { result } of lines) if (result) {
    add(NET, result.net);
    for (const line of result.lines) add(line.code, line.amount);
    if (result.company) { add(company[0]!, result.company.sso); add(company[1]!, result.company.fund); }
  }
  return sums;
}
/** Only columns that are filled in are compared; an empty cell means "not listed there", never zero. */
export function compareMonth(runs: readonly ErpRun[], file: readonly FileRow[]): Comparison {
  const people = new Map<string, Partial<Record<'FIRST' | 'SECOND', ErpLine>>>();
  for (const run of runs) for (const line of run.employees) people.set(fold(line.employeeCode), { ...people.get(fold(line.employeeCode)), [run.half]: line });
  const covered = new Set<string>(), rows: Compared[] = [];
  for (const other of file) {
    const key = fold(other.employeeCode), person = people.get(key), wanted = other.half === 'MONTH' ? ['FIRST', 'SECOND'] as const : [other.half];
    const lines = wanted.flatMap(half => { covered.add(key + ' ' + half); return person?.[half] ? [person[half]!] : []; });
    const base = { employeeCode: other.employeeCode, employeeName: lines[0]?.employeeName ?? other.employeeName, half: other.half, otherNet: other.amounts[NET]!, reason: other.reason };
    // For a whole month both ERP rounds must exist; one alone would show a false difference.
    const missing = other.half === 'MONTH' ? !['FIRST', 'SECOND'].every(half => runs.some(run => run.half === half)) : !runs.some(run => run.half === other.half);
    if (missing || lines.some(line => !line.result)) { rows.push({ ...base, state: 'NOT_CALCULATED', erpNet: null, differences: [], unfinished: true }); continue; }
    if (!lines.length) { rows.push({ ...base, state: 'ONLY_FILE', erpNet: null, differences: [], unfinished: false }); continue; }
    const sums = erpAmounts(lines), differences = keys.flatMap(item => other.amounts[item] === undefined || other.amounts[item] === (sums[item] ?? 0n) ? [] : [{ key: item, other: other.amounts[item]!, erp: sums[item] ?? 0n }]);
    rows.push({ ...base, state: differences.length ? 'DIFFERENT' : 'SAME', erpNet: sums[NET]!, differences, unfinished: lines.some(line => line.problems.length > 0) });
  }
  for (const run of runs) for (const line of run.employees) if (!covered.has(fold(line.employeeCode) + ' ' + run.half)) {
    rows.push({ employeeCode: line.employeeCode, employeeName: line.employeeName, half: run.half, state: line.result ? 'ONLY_ERP' : 'NOT_CALCULATED', erpNet: line.result ? satang(line.result.net) : null, otherNet: null, differences: [], unfinished: line.problems.length > 0, reason: '' });
  }
  const order = ['FIRST', 'SECOND', 'MONTH'], settled = (row: Compared) => row.state === 'SAME' && !row.unfinished, sum = (pick: (row: Compared) => bigint | null) => rows.reduce((total, row) => total + (pick(row) ?? 0n), 0n);
  rows.sort((a, b) => Number(settled(a)) - Number(settled(b)) || a.employeeCode.localeCompare(b.employeeCode) || order.indexOf(a.half) - order.indexOf(b.half));
  const same = rows.filter(settled).length, explained = rows.filter(row => !settled(row) && !row.unfinished && row.state !== 'NOT_CALCULATED' && row.reason).length;
  return { rows, same, explained, open: rows.length - same - explained, erpTotal: sum(row => row.erpNet), otherTotal: sum(row => row.otherNet) };
}

const cell = (value: string) => '"' + (/^[=+\-@\t\r]/.test(value) ? "'" : '') + value.replace(/"/g, '""') + '"';
/** One row per person and round, with every amount left empty: ERP figures are not offered as the answer. */
export function compareTemplate(runs: readonly ErpRun[], language: Language = 'en'): string {
  const t = say(language), used = keys.filter(key => key === NET || company.includes(key) || runs.some(run => run.employees.some(line => line.result?.lines.some(item => item.code === key))));
  return '\uFEFF' + [[headings.code, headings.name, headings.half, ...used.map(key => compareLabel[key]!), headings.reason].map(label => cell(t(label))).join(','),
    ...runs.flatMap(run => run.employees.map(line => [line.employeeCode, line.employeeName, t(halfText[run.half]), ...used.map(() => ''), ''].map(cell).join(',')))].join('\r\n');
}
export const stateText: Readonly<Record<Compared['state'], string>> = { SAME: 'Same', DIFFERENT: 'Different', ONLY_ERP: 'Only in ERP', ONLY_FILE: 'Only in the current payroll', NOT_CALCULATED: 'Not calculated in ERP' };
/** The record HR keeps and shows when asking to start using ERP payroll. */
export function comparisonCsv(month: string, result: Comparison, language: Language = 'en'): string {
  const t = say(language), amount = (value: bigint | null) => value === null ? '' : amountOf(value);
  return '\uFEFF' + [['Month', 'Employee code', 'Name', 'Pay round', 'Result', 'Item', 'Current payroll', 'ERP', 'ERP minus current', 'ERP still has open points', 'Reason for difference'].map(label => cell(t(label))).join(','),
    ...result.rows.flatMap(row => {
      const items = row.differences.length ? row.differences.map(item => [compareLabel[item.key]!, item.other, item.erp] as const) : [[compareLabel[NET]!, row.otherNet, row.erpNet] as const];
      return items.map(([label, other, erp]) => [cell(month), cell(row.employeeCode), cell(row.employeeName), cell(t(halfText[row.half])), cell(t(stateText[row.state])), cell(t(label)), amount(other), amount(erp), other === null || erp === null ? '' : amountOf(erp - other), cell(t(row.unfinished ? 'Yes' : 'No')), cell(row.reason)].join(','));
    })].join('\r\n');
}
export const problemText: Readonly<Record<FileProblem['code'], string>> = { NO_HEADER: 'The first row must contain Employee code, Pay round and Net pay', NO_ROWS: 'There is no row to compare', QUOTE: 'A quotation mark is not closed',
  COLUMN_UNKNOWN: 'This column is not known; remove it or use a heading from the blank file', COLUMN_TWICE: 'This column appears twice', CODE_MISSING: 'The employee code is missing', HALF_INVALID: 'Pay round must be First half, Second half or Whole month', NET_MISSING: 'Net pay is missing',
  AMOUNT_INVALID: 'This is not a clear amount', PERSON_TWICE: 'This person is listed twice for the same days', TOO_LARGE: 'The file is too large' };
