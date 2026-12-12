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
 if(process.env.NODE_ENV!=='test')return hold('NON_TEST_EXECUTION');
 const prepared=prepareSyntheticPayrollCostSources(draft,census);
 if(!prepared)return hold('CENSUS_RECONCILIATION_HOLD');
 const selection=reviewSyntheticPayrollCostSelection(draft,choices);
 if(!selection)return hold('SOURCE_DISPOSITION_HOLD');
 if(!reconcileSyntheticPayrollCostSelection(selection,prepared))return hold('PARTITION_CONSERVATION_HOLD');
 if(!verifySyntheticPayrollCostLineage(draft,selection))return hold('SOURCE_LINEAGE_HOLD');
 if(!verifySyntheticPayrollCostDispositions(draft,selection,choices))return hold('SOURCE_DISPOSITION_VERIFICATION_HOLD');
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
