import {prepareSyntheticPayrollCostSources} from './hr-payroll-cost-source';
import {reviewSyntheticPayrollCostSelection} from './hr-payroll-cost-selection';
import {reconcileSyntheticPayrollCostSelection} from './hr-payroll-cost-conservation';
import {verifySyntheticPayrollCostLineage,verifySyntheticPayrollCostDispositions} from './hr-payroll-cost-lineage';

type Draft=Parameters<typeof prepareSyntheticPayrollCostSources>[0]&Parameters<typeof reviewSyntheticPayrollCostSelection>[0]&Parameters<typeof verifySyntheticPayrollCostLineage>[0];
type Census=Parameters<typeof prepareSyntheticPayrollCostSources>[1];
type Choices=Parameters<typeof reviewSyntheticPayrollCostSelection>[1];
const restrictions={sourceCompletenessConfirmed:false,payableInputVerified:false,costAllocationAuthorized:false,calculationAuthorized:false,exportAuthorized:false,postingAuthorized:false} as const;
type HoldReason='NON_TEST_EXECUTION'|'CENSUS_RECONCILIATION_HOLD'|'SOURCE_DISPOSITION_HOLD'|'PARTITION_CONSERVATION_HOLD'|'SOURCE_LINEAGE_HOLD'|'SOURCE_DISPOSITION_VERIFICATION_HOLD';
const hold=(reason:HoldReason)=>({state:'SYNTHETIC_COST_REHEARSAL_HOLD' as const,reason,...restrictions});

/** Disposable end-to-end D13 rehearsal. A reconciled observation partition is
 * not a payable-input decision, allocation authorization, or posting approval.
 * Return only counts, not employee, location, revision or source identities. */
export function rehearseSyntheticPayrollCostSources(draft:Draft,census:Census,choices:Choices){
 const checked=verifyCostSources(draft,census,choices);
 if(!checked.selection)return checked.result;
 const {selection}=checked;
 const counts={observedAttendance:0,heldAttendance:0,observedOvertime:0,heldOvertime:0,observedZeroOvertime:0,heldZeroOvertime:0};
 for(const row of selection.rows){
  counts.observedAttendance+=row.observedAttendance.length;
  counts.heldAttendance+=row.heldAttendance.length;
  counts.observedOvertime+=row.observedOvertime.length;
  counts.heldOvertime+=row.heldOvertime.length;
  counts.observedZeroOvertime+=row.observedOvertime.filter(x=>x.recordedActualMinutes===0).length;
  counts.heldZeroOvertime+=row.heldOvertime.filter(x=>x.recordedActualMinutes===0).length;
 }
 return {state:'SYNTHETIC_COST_REHEARSAL_RECONCILED' as const,counts,...restrictions};
}

type SourceCheck =
 | {selection: NonNullable<ReturnType<typeof reviewSyntheticPayrollCostSelection>>; result?: never}
 | {selection?: never; result: ReturnType<typeof hold>};

function verifyCostSources(draft:Draft,census:Census,choices:Choices): SourceCheck {
 if(process.env.NODE_ENV!=='test')return {result:hold('NON_TEST_EXECUTION')};
 const prepared=prepareSyntheticPayrollCostSources(draft,census);
 if(!prepared)return {result:hold('CENSUS_RECONCILIATION_HOLD')};
 const selection=reviewSyntheticPayrollCostSelection(draft,choices);
 if(!selection)return {result:hold('SOURCE_DISPOSITION_HOLD')};
 if(!reconcileSyntheticPayrollCostSelection(selection,prepared))return {result:hold('PARTITION_CONSERVATION_HOLD')};
 if(!verifySyntheticPayrollCostLineage(draft,selection))return {result:hold('SOURCE_LINEAGE_HOLD')};
 if(!verifySyntheticPayrollCostDispositions(draft,selection,choices))return {result:hold('SOURCE_DISPOSITION_VERIFICATION_HOLD')};
 return {selection};
}

type FixtureCost = Readonly<{
 employeeId: string;
 suppliedTHB: string;
 unassignedTHB: string;
}>;
type FixtureAttribution = Readonly<Pick<Choices[number], 'employeeId'|'workDate'|'projectId'|'kind'|'sourceId'> & {
 suppliedTHB: string;
}>;
type Fixture = Readonly<{
 fixture: 'DISPOSABLE_PAYROLL_COST_ATTRIBUTION_ONLY';
 period: Draft['period'];
 costs: readonly FixtureCost[];
 attributions: readonly FixtureAttribution[];
}>;

function satang(amount: string): bigint | null {
 return typeof amount === 'string' && /^(0|[1-9]\d{0,15})\.\d{2}$/.test(amount)
  ? BigInt(amount.replace('.', ''))
  : null;
}

function attributionKey(
 row: Pick<FixtureAttribution, 'employeeId'|'workDate'|'projectId'>,
 kind: FixtureAttribution['kind'],
 sourceId: string,
) {
 return JSON.stringify([row.employeeId, row.workDate, row.projectId, kind, sourceId]);
}

/** Reconcile independently supplied fixture amounts against observed source
 * identities. The caller supplies both attributed and unassigned amounts. */
export function reconcileSyntheticPayrollCostAttributions(draft:Draft,census:Census,choices:Choices,fixture:Fixture) {
 const checked = verifyCostSources(draft,census,choices);
 if (!checked.selection) return checked.result;
 if (fixture?.fixture !== 'DISPOSABLE_PAYROLL_COST_ATTRIBUTION_ONLY' || !fixture.period ||
     fixture.period.start !== draft.period.start || fixture.period.end !== draft.period.end ||
     fixture.period.scheduledPayDate !== draft.period.scheduledPayDate ||
     !Array.isArray(fixture.costs) || !Array.isArray(fixture.attributions) ||
     fixture.costs.length !== draft.rows.length || fixture.attributions.length > choices.length) return null;

 const workers = new Set(draft.rows.map(row => row.employeeId));
 const costs = new Map<string, {supplied: bigint; unassigned: bigint; attributed: bigint}>();
 for (const cost of fixture.costs) {
  if (!cost || !workers.delete(cost.employeeId)) return null;
  const supplied = satang(cost.suppliedTHB);
  const unassigned = satang(cost.unassignedTHB);
  if (supplied === null || unassigned === null || unassigned > supplied) return null;
  costs.set(cost.employeeId, {supplied, unassigned, attributed: 0n});
 }

 const observed = new Set<string>();
 for (const row of checked.selection.rows) {
  for (const line of row.observedAttendance) observed.add(attributionKey(row, 'ATTENDANCE', line.lineId));
  for (const entry of row.observedOvertime) observed.add(attributionKey(row, 'ACTUAL_OVERTIME', entry.actualEvidenceId));
 }
 for (const entry of fixture.attributions) {
  if (!entry || !observed.delete(attributionKey(entry, entry.kind, entry.sourceId))) return null;
  const cost = costs.get(entry.employeeId);
  const amount = satang(entry.suppliedTHB);
  if (!cost || amount === null) return null;
  cost.attributed += amount;
 }

 let totalAttributed = 0n;
 let totalUnassigned = 0n;
 for (const cost of costs.values()) {
  if (cost.attributed + cost.unassigned !== cost.supplied) return null;
  totalAttributed += cost.attributed;
  totalUnassigned += cost.unassigned;
 }
 return {
  state: 'SYNTHETIC_COST_ATTRIBUTION_REHEARSAL_RECONCILED' as const,
  workerCount: costs.size,
  attributionCount: fixture.attributions.length,
  attributedSatang: totalAttributed.toString(),
  unassignedSatang: totalUnassigned.toString(),
  ...restrictions,
 };
}

type FixtureLedgerLine = Readonly<{
 kind: 'PROJECT' | 'OFFICE' | 'UNASSIGNED';
 projectId: string | null;
 accountId: string;
 amountTHB: string;
}>;

export type FixturePayrollDebitMapping = Omit<FixtureLedgerLine, 'amountTHB'>;

type FixtureLedgerDraft = Readonly<{
 fixture: 'DISPOSABLE_PAYROLL_LEDGER_REVIEW_ONLY';
 period: Draft['period'];
 ruleRevisionId: string;
 debitLines: readonly FixtureLedgerLine[];
 balancingCredit: Readonly<{accountId: string; amountTHB: string}>;
}>;

type FixtureLedgerRule = Readonly<{
 id: string;
 debitAccountIds: readonly string[];
 creditAccountId: string;
}>;

const ledgerIdentity = (value: unknown): value is string =>
 typeof value === 'string' && value.length > 0 && value.length <= 200 && value.trim() === value;
const ledgerGroup = (kind: FixtureLedgerLine['kind'], projectId: string | null) =>
 JSON.stringify([kind, projectId]);

/** Reconcile Finance's supplied fixture draft to the same observed payroll
 * sources. Return company totals only. Account selection, payable amounts
 * and operational entries remain outside the rehearsal. */
export function reconcileSyntheticPayrollLedgerReview(
 draft: Draft, census: Census, choices: Choices, fixture: Fixture,
 ledger: FixtureLedgerDraft, rule: FixtureLedgerRule,
 debitMappings?: readonly FixturePayrollDebitMapping[],
) {
 const costs = reconcileSyntheticPayrollCostAttributions(draft, census, choices, fixture);
 if (costs?.state !== 'SYNTHETIC_COST_ATTRIBUTION_REHEARSAL_RECONCILED') return costs;
 if (ledger?.fixture !== 'DISPOSABLE_PAYROLL_LEDGER_REVIEW_ONLY' || !ledger.period ||
     ledger.period.start !== draft.period.start || ledger.period.end !== draft.period.end ||
     ledger.period.scheduledPayDate !== draft.period.scheduledPayDate || !ledgerIdentity(ledger.ruleRevisionId) ||
     !Array.isArray(ledger.debitLines) || ledger.debitLines.length > fixture.attributions.length + 1 ||
     rule?.id !== ledger.ruleRevisionId || !Array.isArray(rule.debitAccountIds) ||
     rule.debitAccountIds.length === 0 || rule.debitAccountIds.length > 1000 ||
     !rule.debitAccountIds.every(ledgerIdentity) || !ledgerIdentity(rule.creditAccountId) ||
     ledger.balancingCredit?.accountId !== rule.creditAccountId) return null;
 const debitAccounts = new Set(rule.debitAccountIds);
 if (debitAccounts.size !== rule.debitAccountIds.length || debitAccounts.has(rule.creditAccountId)) return null;

 const expected = new Map<string, bigint>();
 for (const entry of fixture.attributions) {
  const value = satang(entry.suppliedTHB);
  if (value === null) return null;
  if (value === 0n) continue;
  const group = ledgerGroup(entry.projectId === null ? 'OFFICE' : 'PROJECT', entry.projectId);
  expected.set(group, (expected.get(group) ?? 0n) + value);
 }
 const unassignedSatang = BigInt(costs.unassignedSatang);
 if (unassignedSatang > 0n) expected.set(ledgerGroup('UNASSIGNED', null), unassignedSatang);
 if (!expected.size || expected.size !== ledger.debitLines.length) return null;

 const accountByGroup = new Map<string, string>();
 if (debitMappings !== undefined) {
  if (!Array.isArray(debitMappings) || debitMappings.length !== expected.size) return null;
  for (const mapping of debitMappings) {
   if (!mapping || !debitAccounts.has(mapping.accountId)) return null;
   const group = ledgerGroup(mapping.kind, mapping.projectId);
   if (!expected.has(group) || accountByGroup.has(group)) return null;
   accountByGroup.set(group, mapping.accountId);
  }
 }

 let debitSatang = 0n;
 for (const line of ledger.debitLines) {
  if (!line || !debitAccounts.has(line.accountId) ||
      (line.kind === 'PROJECT' ? !ledgerIdentity(line.projectId) : line.projectId !== null)) return null;
  const group = ledgerGroup(line.kind, line.projectId);
  const amount = satang(line.amountTHB);
  if (amount === null || expected.get(group) !== amount ||
      (debitMappings !== undefined && accountByGroup.get(group) !== line.accountId)) return null;
  expected.delete(group);
  debitSatang += amount;
 }

 const creditSatang = satang(ledger.balancingCredit.amountTHB);
 if (expected.size || creditSatang !== debitSatang ||
     debitSatang !== BigInt(costs.attributedSatang) + unassignedSatang) return null;
 return {
  state: 'SYNTHETIC_PAYROLL_LEDGER_REVIEW_RECONCILED' as const,
  debitSatang: debitSatang.toString(),
  creditSatang: creditSatang.toString(),
  debitLineCount: ledger.debitLines.length,
  journalPosted: false as const,
  ...restrictions,
 };
}

export type SyntheticPayrollStatementFixture = Readonly<{
 fixture: 'DISPOSABLE_PAYROLL_STATEMENT_TOTALS_ONLY';
 period: Draft['period'];
 rows: readonly Readonly<{
  employeeId: string;
  grossTHB: string;
  employeeDeductionsTHB: string;
  netTHB: string;
  employerChargesTHB: string;
 }>[];
}>;

/** Independently supplied arithmetic evidence only. No wage, tax, contribution,
 * allowance, entitlement or payment policy is derived here. No individual
 * amounts or worker identifiers leave the review. */
export function reconcileSyntheticPayrollStatementTotals(costs: Fixture, statement: SyntheticPayrollStatementFixture) {
 if (process.env.NODE_ENV !== 'test' || costs?.fixture !== 'DISPOSABLE_PAYROLL_COST_ATTRIBUTION_ONLY' ||
     statement?.fixture !== 'DISPOSABLE_PAYROLL_STATEMENT_TOTALS_ONLY' || !costs.period || !statement.period ||
     statement.period.start !== costs.period.start || statement.period.end !== costs.period.end ||
     statement.period.scheduledPayDate !== costs.period.scheduledPayDate ||
     !Array.isArray(costs.costs as unknown) || !Array.isArray(statement.rows as unknown) ||
     costs.costs.length < 1 || costs.costs.length > 1000 || costs.costs.length !== statement.rows.length) return null;
 const population = new Map<string, bigint>();
 for (const cost of costs.costs) {
  if (!cost || !ledgerIdentity(cost.employeeId) || population.has(cost.employeeId)) return null;
  const amount = satang(cost.suppliedTHB);
  if (amount === null) return null;
  population.set(cost.employeeId, amount);
 }
 let gross = 0n, deductions = 0n, net = 0n, employerCharges = 0n, employerCost = 0n;
 for (const row of statement.rows) {
  if (!row || !population.has(row.employeeId)) return null;
  const g = satang(row.grossTHB), d = satang(row.employeeDeductionsTHB);
  const n = satang(row.netTHB), e = satang(row.employerChargesTHB);
  if (g === null || d === null || n === null || e === null ||
      d + n !== g || g + e !== population.get(row.employeeId)) return null;
  population.delete(row.employeeId);
  gross += g; deductions += d; net += n; employerCharges += e; employerCost += g + e;
 }
 if (population.size || deductions + net !== gross || gross + employerCharges !== employerCost) return null;
 return {
  state: 'SYNTHETIC_PAYROLL_STATEMENT_TOTALS_RECONCILED' as const,
  workerCount: statement.rows.length, grossSatang: gross.toString(),
  employeeDeductionsSatang: deductions.toString(), netSatang: net.toString(),
  employerChargesSatang: employerCharges.toString(), employerCostSatang: employerCost.toString(),
  ...restrictions, payslipIssued: false as const, bankExportCreated: false as const,
 };
}

type SyntheticPayrollComponentKind = 'GROSS' | 'EMPLOYEE_DEDUCTION' | 'EMPLOYER_CHARGE';
export type SyntheticPayrollOutputControlFixture = Readonly<{
 fixture: 'DISPOSABLE_PAYROLL_OUTPUT_CONTROL_ONLY';
 period: Draft['period'];
 componentRows: readonly Readonly<{
  employeeId: string;
  evidenceId: string;
  kind: SyntheticPayrollComponentKind;
  amountTHB: string;
 }>[];
 paymentRows: readonly Readonly<{
  employeeId: string;
  evidenceId: string;
  amountTHB: string;
 }>[];
}>;

/** Reconcile independently supplied synthetic component and net-payment
 * controls per worker, including explicit zero controls. This is not a
 * payslip, bank format, payment instruction, withholding or wage formula. */
export function reconcileSyntheticPayrollOutputControls(
 costs: Fixture, statement: SyntheticPayrollStatementFixture, controls: SyntheticPayrollOutputControlFixture,
) {
 const totals = reconcileSyntheticPayrollStatementTotals(costs, statement);
 if (!totals || controls?.fixture !== 'DISPOSABLE_PAYROLL_OUTPUT_CONTROL_ONLY' || !controls.period ||
     controls.period.start !== statement.period.start || controls.period.end !== statement.period.end ||
     controls.period.scheduledPayDate !== statement.period.scheduledPayDate ||
     !Array.isArray(controls.componentRows) || controls.componentRows.length > 10000 ||
     !Array.isArray(controls.paymentRows) || controls.paymentRows.length !== statement.rows.length) return null;

 const workers = new Map(statement.rows.map(row => [row.employeeId, {
  row, amounts: {GROSS: 0n, EMPLOYEE_DEDUCTION: 0n, EMPLOYER_CHARGE: 0n},
  kinds: new Set<SyntheticPayrollComponentKind>(),
 }]));
 const componentIds = new Set<string>();
 for (const line of controls.componentRows) {
  const worker = workers.get(line?.employeeId);
  if (!worker || !ledgerIdentity(line.evidenceId) || componentIds.has(line.evidenceId) ||
      (line.kind !== 'GROSS' && line.kind !== 'EMPLOYEE_DEDUCTION' && line.kind !== 'EMPLOYER_CHARGE')) return null;
  const amount = satang(line.amountTHB);
  if (amount === null) return null;
  componentIds.add(line.evidenceId);
  const kind: SyntheticPayrollComponentKind = line.kind;
  worker.amounts[kind] += amount;
  worker.kinds.add(kind);
 }
 for (const {row, amounts, kinds} of workers.values()) {
  if (kinds.size !== 3 || amounts.GROSS !== satang(row.grossTHB) ||
      amounts.EMPLOYEE_DEDUCTION !== satang(row.employeeDeductionsTHB) ||
      amounts.EMPLOYER_CHARGE !== satang(row.employerChargesTHB)) return null;
 }
 const paymentIds = new Set<string>();
 let net = 0n, zeroNetCount = 0;
 for (const line of controls.paymentRows) {
  const worker = workers.get(line?.employeeId);
  // A component evidence row cannot also serve as an independent payment control.
  if (!worker || !ledgerIdentity(line.evidenceId) || componentIds.has(line.evidenceId) ||
      paymentIds.has(line.evidenceId)) return null;
  const amount = satang(line.amountTHB);
  if (amount === null || amount !== satang(worker.row.netTHB)) return null;
  workers.delete(line.employeeId);
  paymentIds.add(line.evidenceId);
  net += amount;
  if (amount === 0n) zeroNetCount++;
 }
 if (workers.size !== 0 || net.toString() !== totals.netSatang) return null;
 return {
  ...totals,
  state: 'SYNTHETIC_PAYROLL_OUTPUT_CONTROLS_RECONCILED' as const,
  componentCount: componentIds.size, paymentControlCount: paymentIds.size, zeroNetCount,
  paymentAuthorized: false as const,
 };
}
