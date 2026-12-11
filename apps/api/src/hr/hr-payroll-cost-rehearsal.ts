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
