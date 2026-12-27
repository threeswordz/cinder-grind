// Display/entry validation only; the server remains authoritative for reservation,
// immutability, validation, authorization and allocation.
export const resetRules = ['NONE', 'YEARLY', 'MONTHLY'] as const;
export type ResetRule = typeof resetRules[number];
type Invalid = { ok: false; message: string };
type Configuration = { formatTemplate: string; resetRule: ResetRule };
type ConfigResult = Invalid | ({ ok: true; startingValue: number; preview: string } & Configuration);
const invalid = (message: string): Invalid => ({ ok: false, message });
export function prepareSequenceConfig(template: string, reset: string, start: string, at: Date): ConfigResult {
  const formatTemplate = template.trim(), groups = formatTemplate.match(/#+/g) ?? [];
  if (formatTemplate.length > 120 || groups.length !== 1 || !/^[A-Za-z0-9._/#-]+$/.test(formatTemplate)) return invalid('Use one number group (#) and only letters, digits, dot, underscore, slash or hyphen.');
  if (!resetRules.includes(reset as ResetRule)) return invalid('Choose an approved reset rule.');
  if (!/^\d{1,10}$/.test(start) || !Number.isSafeInteger(Number(start)) || Number(start) < 1 || Number(start) > 2147483646) return invalid('Starting value must be a whole number from 1 to 2147483646.');
  if (!Number.isFinite(at.valueOf())) return invalid('The preview date is invalid.');
  const year = String(at.getUTCFullYear()), yy = year.slice(-2), mm = String(at.getUTCMonth() + 1).padStart(2, '0');
  // Same display grammar as the existing server: adjacent tokens first,
  // retaining a literal Y prefix in e.g. PAYYYMM-###.
  const startingValue = Number(start);
  const preview = formatTemplate.replaceAll('YYYYMM', year + mm).replaceAll('YYMM', yy + mm)
    .replaceAll('YYYY', year).replaceAll('YY', yy).replaceAll('MM', mm)
    .replace(/#+/, group => String(startingValue).padStart(group.length, '0'));
  return { ok: true, formatTemplate, resetRule: reset as ResetRule, startingValue, preview };
}
export function prepareSequenceCreate(entity: string, code: string, template: string, reset: string, start: string, at: Date) {
  const entityType = entity.trim(), sequenceCode = code.trim(), safe = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
  if (!safe.test(entityType) || entityType.length > 100) return invalid('Enter a valid entity type (maximum 100 characters).');
  if (!safe.test(sequenceCode) || sequenceCode.length > 80) return invalid('Enter a valid sequence code (maximum 80 characters).');
  const config = prepareSequenceConfig(template, reset, start, at);
  if (!config.ok) return config;
  return { ok: true as const, body: { entityType, sequenceCode, formatTemplate: config.formatTemplate, resetRule: config.resetRule, startingValue: config.startingValue }, preview: config.preview };
}
type Sequence = { configurationEditable?: boolean; nextValue: number; lastPeriodKey: string | null; formatTemplate: string; resetRule: string };
export const canEditSequence = (row: Sequence): boolean => row.configurationEditable === true && row.nextValue === 1 && row.lastPeriodKey === null;
export function prepareSequenceEdit(row: Sequence, template: string, reset: string, at: Date) {
  if (!canEditSequence(row)) return invalid('This sequence is not eligible for editing.');
  const config = prepareSequenceConfig(template, reset, '1', at);
  if (!config.ok) return config;
  if (config.formatTemplate === row.formatTemplate && config.resetRule === row.resetRule) return invalid('Change the format or reset rule before saving.');
  return { ok: true as const, body: { formatTemplate: config.formatTemplate, resetRule: config.resetRule }, preview: config.preview };
}
