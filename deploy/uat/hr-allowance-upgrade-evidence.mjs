// DEC-049 additive upgrade evidence. Run against owned disposable databases only.
// Inputs are catalog/row fingerprints captured by the historical upgrade runner.
// Never infer preservation from counts alone.
import assert from 'node:assert/strict';
const table='public.hr_payroll_allowance_sources';
const digest=/^[a-f0-9]{64}$/;
const valid=v=>v&&Number.isSafeInteger(v.rows)&&v.rows>=0&&digest.test(v.digest);
export function assertAllowanceUpgrade(before,after){
  assert.ok(before&&after&&typeof before==='object'&&typeof after==='object');
  assert.ok(!Object.hasOwn(before,table),'allowance table must be absent in predecessor');
  assert.deepEqual(Object.keys(after).sort(),[...Object.keys(before),table].sort());
  assert.ok(Object.keys(before).length>0,'empty predecessor inventory');
  let populated=false;
  for(const key of Object.keys(before)){
    assert.ok(valid(before[key])&&valid(after[key]),'invalid fingerprint: '+key);
    assert.deepEqual(after[key],before[key],'historical drift: '+key);
    populated ||= before[key].rows>0;
  }
  assert.ok(populated,'populated predecessor required');
  assert.ok(valid(after[table]));
  assert.equal(after[table].rows,0,'new allowance source must be empty');
  return {historicalTables:Object.keys(before).length,preserved:true,newTableEmpty:true};
}

// Adapt the existing PostgreSQL snapshot runner's exact count/digest format.
// Reject unsafe integer conversions and noncanonical names before comparison.
export function assertAllowanceSnapshotUpgrade(before,after){
  const normalize=snapshot=>{
    assert.ok(snapshot && snapshot.tables && typeof snapshot.tables==='object');
    return Object.fromEntries(Object.entries(snapshot.tables).map(([name,value])=>{
      assert.match(name,/^[a-z_]+$/);
      assert.equal(typeof value.count,'string');
      assert.match(value.count,/^(0|[1-9][0-9]*)$/);
      const rows=Number(value.count);
      assert.ok(Number.isSafeInteger(rows));
      return ['public.'+name,{rows,digest:value.digest}];
    }));
  };
  return assertAllowanceUpgrade(normalize(before),normalize(after));
}
