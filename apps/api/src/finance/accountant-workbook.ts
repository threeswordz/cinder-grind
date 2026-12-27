import { crc32, deflateRawSync } from 'node:zlib';

// The Excel and ZIP formats are written here directly, so no new library is needed.
export type AccountantColumn = Readonly<{ th: string; en: string; kind: 'text' | 'date' | 'money' }>;
export type AccountantSheet = Readonly<{ key: string; th: string; en: string; columns: readonly AccountantColumn[]; rows: ReadonlyArray<ReadonlyArray<string | null>> }>;
export type ZipEntry = Readonly<{ name: string; bytes: Buffer }>;

/** The same input always gives the same bytes: every entry carries one fixed date. */
export function zipFile(entries: readonly ZipEntry[], compress: boolean): Buffer {
  if (entries.length > 65_534) throw new RangeError('Too many files for one ZIP.');
  const parts: Buffer[] = [], index: Buffer[] = [];
  let offset = 0;
  for (const { name, bytes } of entries) {
    const label = Buffer.from(name, 'utf8'), data = compress ? deflateRawSync(bytes) : bytes, common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0); common.writeUInt16LE(0x0800, 2); common.writeUInt16LE(compress ? 8 : 0, 4); common.writeUInt16LE(0, 6); common.writeUInt16LE(0x0021, 8);
    common.writeUInt32LE(crc32(bytes), 10); common.writeUInt32LE(data.length, 14); common.writeUInt32LE(bytes.length, 18); common.writeUInt16LE(label.length, 22);
    const local = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), common, label]), tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    index.push(Buffer.concat([Buffer.from([0x50, 0x4b, 1, 2, 20, 0]), common, tail, label])); parts.push(local, data);
    offset += local.length + data.length;
    if (offset > 0xffff_fff0) throw new RangeError('This ZIP would be too large.');
  }
  const directory = Buffer.concat(index), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

const xml = (value: string) => value.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', rels = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', pack = 'http://schemas.openxmlformats.org/package/2006/';
const columnName = (index: number): string => (index >= 26 ? columnName(Math.floor(index / 26) - 1) : '') + String.fromCharCode(65 + index % 26);
const serial = (value: string) => Math.round((Date.parse(value + 'T00:00:00.000Z') - Date.UTC(1899, 11, 30)) / 86_400_000);
// Text is always stored as text, so a name such as "=1+1" can never run as a formula.
const text = (ref: string, value: string, style = 0) => `<c r="${ref}" t="inlineStr"${style ? ` s="${style}"` : ''}><is><t xml:space="preserve">${xml(value.slice(0, 32_000))}</t></is></c>`;
function cell(ref: string, value: string | null, kind: AccountantColumn['kind']): string {
  if (value === null || value === '') return '';
  if (kind === 'money') { if (!/^-?\d{1,16}\.\d{2}$/.test(value)) throw new TypeError('Not an amount: ' + ref); return `<c r="${ref}" s="2"><v>${value}</v></c>`; }
  if (kind === 'date') { if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new TypeError('Not a date: ' + ref); return `<c r="${ref}" s="3"><v>${serial(value)}</v></c>`; }
  return text(ref, value);
}
function sheetXml(sheet: AccountantSheet): string {
  const last = columnName(sheet.columns.length - 1), width = (column: AccountantColumn, i: number) => Math.min(48, Math.max(12, column.en.length + 2, column.th.length + 2, ...sheet.rows.slice(0, 200).map(row => (row[i]?.length ?? 0) + 2)));
  const rows = sheet.rows.map((row, r) => { if (row.length !== sheet.columns.length) throw new TypeError('Wrong number of cells in ' + sheet.key); return `<row r="${r + 2}">` + row.map((value, c) => cell(columnName(c) + (r + 2), value, sheet.columns[c]!.kind)).join('') + '</row>'; });
  return `${head}<worksheet xmlns="${main}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>` +
    sheet.columns.map((column, i) => `<col min="${i + 1}" max="${i + 1}" width="${width(column, i)}" customWidth="1"/>`).join('') + '</cols><sheetData><row r="1">' +
    sheet.columns.map((column, i) => text(columnName(i) + '1', column.th + '\n' + column.en, 1)).join('') + '</row>' + rows.join('') + `</sheetData><autoFilter ref="A1:${last}${sheet.rows.length + 1}"/></worksheet>`;
}
/** One tab per list. Amounts are real numbers and dates are real dates. */
export function accountantWorkbook(sheets: readonly AccountantSheet[]): Buffer {
  const names = sheets.map(sheet => (sheet.th + ' ' + sheet.en).replace(/[\\/?*[\]:']/g, ' ').trim());
  if (names.some(name => name.length > 31)) throw new TypeError('A sheet name is too long.');
  if (new Set(names.map(name => name.toLowerCase())).size !== names.length) throw new TypeError('Two sheets have the same name.');
  const file = (name: string, body: string) => ({ name, bytes: Buffer.from(body, 'utf8') });
  return zipFile([
    file('[Content_Types].xml', `${head}<Types xmlns="${pack}content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`),
    file('_rels/.rels', `${head}<Relationships xmlns="${pack}relationships"><Relationship Id="rId1" Type="${rels}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    file('xl/workbook.xml', `${head}<workbook xmlns="${main}" xmlns:r="${rels}"><sheets>${names.map((name, i) => `<sheet name="${xml(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`),
    file('xl/_rels/workbook.xml.rels', `${head}<Relationships xmlns="${pack}relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rels}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${rels}/styles" Target="styles.xml"/></Relationships>`),
    file('xl/styles.xml', `${head}<styleSheet xmlns="${main}"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Tahoma"/></font><font><b/><sz val="11"/><name val="Tahoma"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="4"><xf xfId="0"/><xf xfId="0" fontId="1" applyFont="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf><xf xfId="0" numFmtId="4" applyNumberFormat="1"/><xf xfId="0" numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>`),
    ...sheets.map((sheet, i) => file(`xl/worksheets/sheet${i + 1}.xml`, sheetXml(sheet))),
  ], true);
}

/** A name that Windows, macOS and ZIP tools all accept, keeping the file type. */
export function paperName(folder: string, number: string, index: number, fileName: string): string {
  const clean = (value: string) => value.normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_').replace(/^[. ]+|[. ]+$/g, '') || 'file', name = clean(fileName), dot = name.lastIndexOf('.'), type = dot > 0 && name.length - dot <= 10 ? name.slice(dot) : '';
  return folder + '/' + [...clean(number)].slice(0, 40).join('') + ' - ' + index + ' - ' + [...name.slice(0, name.length - type.length)].slice(0, 60).join('') + type;
}
/** Keeps every download small enough to hold in memory. One larger file travels alone. */
export function paperParts<T extends { size: number }>(papers: readonly T[], maxBytes: number, maxFiles: number): T[][] {
  const parts: T[][] = [];
  let bytes = 0;
  for (const paper of papers) {
    if (!parts.length || bytes + paper.size > maxBytes || parts.at(-1)!.length >= maxFiles) { parts.push([]); bytes = 0; }
    parts.at(-1)!.push(paper); bytes += paper.size;
  }
  return parts;
}
