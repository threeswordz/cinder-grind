import test from 'node:test';
import assert from 'node:assert/strict';
import {
  prepareSyntheticTaxEvidenceReview,
  projectBoundSyntheticTaxEvidence as run,
  reconcileSyntheticTaxLedgerEvidence,
  reconcileSyntheticTaxPeriodControls,
  verifySyntheticTaxEvidenceReview,
} from './tax-source-binding.mjs';
const companyId='00000000-0000-0000-0000-000000000001',projectId='00000000-0000-0000-0000-000000000002',sourceId='00000000-0000-0000-0000-000000000003';
const scope={fixture:'DISPOSABLE_TAX_EVIDENCE_ONLY',companyId};
const kinds={INPUT_VAT:['SUPPLIER_INVOICE',null],OUTPUT_VAT:['CLIENT_INVOICE',null],WHT_OUT:['PAYMENT','OUTBOUND'],WHT_IN:['PAYMENT','INBOUND']};
const fixture=(component='INPUT_VAT',id=sourceId)=>{
 const [sourceKind,direction]=kinds[component];
 const source={companyId,projectId,sourceId:id,sourceKind,sourceRevisionId:'a'.repeat(64),sourceState:'APPROVED',currencyCode:'THB',recordedAmount:'123.45',recordedDate:'2026-01-02',direction,sourceApprovalCorroborated:true,taxPointEstablished:false,taxBaseEstablished:false,taxDocumentVerified:false,settlementVerified:false,postingAuthorized:false,filingAuthorized:false};
 const rule={id:'rule-'+component,companyId,component,sourceKind,version:1,from:'2026-01-01',to:null,evidenceReference:'DISPOSABLE_RULE_FIXTURE_ONLY'};
 const fact={companyId,projectId,sourceId:id,sourceKind,sourceRevisionId:source.sourceRevisionId,sourceState:'APPROVED',currencyCode:'THB',component,documentEvidenceId:'fixture',fixtureDate:'2026-06-01',ruleId:rule.id,base:'100.00',componentAmount:'7.00',gross:component.includes('VAT')?'107.00':'100.00',net:component.includes('VAT')?null:'93.00',correctionOf:null,expectedRecordedAmount:source.recordedAmount,expectedRecordedDate:source.recordedDate,expectedDirection:direction};
 if(sourceKind==='PAYMENT'){source.paymentAllocationEvidence={pin:'c'.repeat(64),allocationCount:1,recordedAllocatedAmount:source.recordedAmount,recordedUnallocatedAmount:'0.00',settlementVerified:false};fact.expectedPaymentAllocationPin=source.paymentAllocationEvidence.pin;}
 return {source,rule,fact};
};
const deny=(rules,sources,facts,sc=scope)=>assert.throws(()=>run(sc,rules,sources,facts),/ACC05_SYNTHETIC_SOURCE_BINDING_HOLD/);
test('four source kinds/directions bind without inferring tax base or date',()=>{
 const xs=Object.keys(kinds).map((c,i)=>fixture(c,'00000000-0000-0000-0000-00000000000'+(3+i)));
 const r=run(scope,xs.map(x=>x.rule),xs.map(x=>x.source),xs.map(x=>x.fact));
 assert.equal(r.uniqueCount,4);assert.equal(r.selectedSourceCount,4);assert.equal(r.totals.INPUT_VAT.grossSatang,'10700');
 for(const k of ['databaseCompletenessProven','taxBaseEstablished','taxPointEstablished','taxDocumentVerified','settlementVerified','statutoryCalculation','postingAuthorized','filingAuthorized'])assert.equal(r[k],false);
});
test('source pins reject mismatched identity, revision, scope, amount, date and direction',()=>{
 const {rule,source,fact}=fixture();
 for(const patch of [{projectId:sourceId},{sourceId:projectId},{sourceRevisionId:'b'.repeat(64)},{expectedRecordedAmount:'123.46'},{expectedRecordedDate:'2026-01-03'},{expectedDirection:'OUTBOUND'},{sourceState:'DRAFT'},{currencyCode:'USD'}])deny([rule],[source],[{...fact,...patch}]);
 const w=fixture('WHT_OUT');deny([w.rule],[{...w.source,direction:'INBOUND'}],[w.fact]);
});
test('confirmed issuance supports output evidence while preserving the distinct approval path',()=>{
 const {source,rule,fact}=fixture('OUTPUT_VAT');
 const issued={...source,sourceState:'ISSUED',sourceApprovalCorroborated:false,sourceIssuanceCorroborated:true};
 const issuedFact={...fact,sourceState:'ISSUED'};
 const review=prepareSyntheticTaxEvidenceReview(scope,[rule],[issued],[issuedFact]);
 assert.equal(review.totals.OUTPUT_VAT.grossSatang,'10700');
 assert.equal(review.statutoryCalculation,false);
 assert.equal(review.taxPointEstablished,false);
 assert.equal(review.filingAuthorized,false);
 assert.notEqual(review.reviewPin,prepareSyntheticTaxEvidenceReview(scope,[rule],[source],[fact]).reviewPin);
 assert.equal(verifySyntheticTaxEvidenceReview(scope,[rule],[issued],[issuedFact],review.reviewPin).selectedSourceCount,1);
 deny([rule],[{...issued,sourceIssuanceCorroborated:false}],[issuedFact]);
 deny([rule],[{...issued,sourceApprovalCorroborated:true}],[issuedFact]);
 deny([rule],[issued],[fact]);
 const inbound=fixture('WHT_IN');
 deny([inbound.rule],[{...inbound.source,sourceState:'ISSUED',sourceApprovalCorroborated:false,sourceIssuanceCorroborated:true}],
  [{...inbound.fact,sourceState:'ISSUED'}]);
});
test('duplicate and unused sources, missing observation, and foreign Company fail closed',()=>{
 const {rule,source,fact}=fixture();deny([rule],[source,source],[fact]);deny([rule],[source],[]);deny([rule],[],[fact]);deny([rule],[{...source,companyId:projectId}],[fact]);
 const r=run(scope,[rule],[source],[fact,{...fact}]);assert.equal(r.uniqueCount,1);assert.equal(r.replayCount,1);
});
test('authority flags, malformed observations and non-test context fail closed',()=>{
 const {rule,source,fact}=fixture();
 for(const patch of [{sourceApprovalCorroborated:false},{taxPointEstablished:true},{taxDocumentVerified:true},{taxBaseEstablished:true},{settlementVerified:true},{postingAuthorized:true},{filingAuthorized:true},{recordedDate:'2026-02-30'},{recordedAmount:'0.00'},{sourceRevisionId:'short'}])deny([rule],[{...source,...patch}],[fact]);
 deny([rule],[source],[fact],{...scope,fixture:'operational'});const old=process.env.NODE_ENV;try{process.env.NODE_ENV='production';deny([rule],[source],[fact]);}finally{process.env.NODE_ENV=old;}
});

test('review remains stable across input order and exact delivery retries', () => {
  const input = fixture();
  const output = fixture('OUTPUT_VAT', '00000000-0000-0000-0000-000000000004');
  const review = prepareSyntheticTaxEvidenceReview(scope, [input.rule, output.rule],
    [input.source, output.source], [input.fact, output.fact]);
  assert.match(review.reviewPin, /^[a-f0-9]{64}$/);
  assert.deepEqual(verifySyntheticTaxEvidenceReview(scope, [output.rule, input.rule],
    [output.source, input.source], [output.fact, input.fact, { ...input.fact }], review.reviewPin), {
    state: 'SYNTHETIC_TAX_EVIDENCE_REVIEW_VERIFIED',
    reviewPin: review.reviewPin,
    selectedSourceCount: 2,
    postingAuthorized: false,
    filingAuthorized: false,
    certificateIssued: false,
  });
});

test('withholds a review when selected evidence changes even if amounts and totals match', () => {
  const { source, rule, fact } = fixture();
  const review = prepareSyntheticTaxEvidenceReview(scope, [rule], [source], [fact]);
  const changedRevision = 'b'.repeat(64);
  const changes = [
    { rules: [rule], sources: [source], facts: [{ ...fact, documentEvidenceId: 'replacement' }] },
    { rules: [{ ...rule, from: '2026-02-01' }], sources: [source], facts: [fact] },
    {
      rules: [rule],
      sources: [{ ...source, sourceRevisionId: changedRevision }],
      facts: [{ ...fact, sourceRevisionId: changedRevision }],
    },
  ];
  for (const { rules, sources, facts } of changes) {
    assert.deepEqual(run(scope, rules, sources, facts).totals, review.totals);
    assert.throws(() => verifySyntheticTaxEvidenceReview(scope, rules, sources, facts, review.reviewPin),
      /ACC05_SYNTHETIC_SOURCE_BINDING_HOLD/);
  }
  assert.throws(() => prepareSyntheticTaxEvidenceReview(scope, [rule], [], []), /ACC05_SYNTHETIC_SOURCE_BINDING_HOLD/);
});

test('reconciles a disposable ledger extract for all four components and binds exact entries', () => {
  const fixtures = Object.keys(kinds).map((component, index) =>
    fixture(component, '00000000-0000-0000-0000-00000000000' + (3 + index)));
  const rules = fixtures.map(row => row.rule);
  const observations = fixtures.map(row => row.source);
  const facts = fixtures.map(row => row.fact);
  const lines = facts.map((fact, index) => ({
    companyId, projectId: fact.projectId, sourceKind: fact.sourceKind, sourceId: fact.sourceId,
    sourceRevisionId: fact.sourceRevisionId, component: fact.component, ruleId: fact.ruleId,
    documentEvidenceId: fact.documentEvidenceId, currencyCode: 'THB', componentAmount: fact.componentAmount,
    entryId: '00000000-0000-0000-0000-00000000001' + index,
  }));
  const ledger = { fixture: 'DISPOSABLE_TAX_LEDGER_ONLY', companyId, lines };
  const receipt = reconcileSyntheticTaxLedgerEvidence(scope, rules, observations, facts, ledger);
  assert.equal(receipt.state, 'SYNTHETIC_TAX_LEDGER_EVIDENCE_MATCHED');
  assert.equal(receipt.matchedLineCount, 4);
  assert.equal(receipt.postingAuthorized, false);
  assert.equal(receipt.filingAuthorized, false);
  assert.equal(reconcileSyntheticTaxLedgerEvidence(scope, rules.toReversed(), observations.toReversed(),
    [...facts.toReversed(), facts[0]], { ...ledger, lines: lines.toReversed() }, receipt.reviewPin).matchedLineCount, 4);

  for (const change of [
    rows => { rows[0].projectId = sourceId; },
    rows => { rows[0].sourceRevisionId = 'b'.repeat(64); },
    rows => { rows[0].documentEvidenceId = 'foreign-evidence'; },
    rows => { rows[0].ruleId = rows[1].ruleId; },
    rows => { rows[0].entryId = rows[1].entryId; },
    rows => { rows[0].entryId = companyId; },
    rows => { rows[0].componentAmount = '6.00'; rows[1].componentAmount = '8.00'; },
    rows => { rows.pop(); },
  ]) {
    const changed = structuredClone(lines);
    change(changed);
    assert.throws(() => reconcileSyntheticTaxLedgerEvidence(scope, rules, observations, facts,
      { ...ledger, lines: changed }, receipt.reviewPin), /ACC05_SYNTHETIC_SOURCE_BINDING_HOLD/);
  }
});

test('reconciles independent project/month/component controls without inferring tax points or netting VAT/WHT', () => {
 const xs=[fixture('INPUT_VAT'),fixture('INPUT_VAT','00000000-0000-0000-0000-000000000004'),
  fixture('OUTPUT_VAT','00000000-0000-0000-0000-000000000005'),
  fixture('WHT_OUT','00000000-0000-0000-0000-000000000006')];
 const otherProject='00000000-0000-0000-0000-000000000007';
 xs[1].source.projectId=otherProject; xs[1].fact.projectId=otherProject; xs[1].fact.fixtureDate='2026-07-01';
 const rules=[xs[0].rule,xs[2].rule,xs[3].rule], observations=xs.map(x=>x.source), facts=xs.map(x=>x.fact);
 const ledger={fixture:'DISPOSABLE_TAX_LEDGER_ONLY',companyId,lines:facts.map((f,i)=>({
  companyId,projectId:f.projectId,sourceKind:f.sourceKind,sourceId:f.sourceId,sourceRevisionId:f.sourceRevisionId,
  component:f.component,ruleId:f.ruleId,documentEvidenceId:f.documentEvidenceId,currencyCode:'THB',
  componentAmount:f.componentAmount,entryId:'00000000-0000-0000-0000-00000000002'+i,
 }))};
 const controls={fixture:'DISPOSABLE_TAX_PERIOD_CONTROL_ONLY',companyId,rows:[
  {fixtureMonth:'2026-06',projectId,component:'INPUT_VAT',count:1,baseSatang:'10000',componentSatang:'700',grossSatang:'10700'},
  {fixtureMonth:'2026-07',projectId:otherProject,component:'INPUT_VAT',count:1,baseSatang:'10000',componentSatang:'700',grossSatang:'10700'},
  {fixtureMonth:'2026-06',projectId,component:'OUTPUT_VAT',count:1,baseSatang:'10000',componentSatang:'700',grossSatang:'10700'},
  {fixtureMonth:'2026-06',projectId,component:'WHT_OUT',count:1,baseSatang:'10000',componentSatang:'700',grossSatang:'10000'},
 ]};
 const check=(c=controls,pin)=>reconcileSyntheticTaxPeriodControls(scope,rules,observations,facts,ledger,c,pin);
 const receipt=check();
 assert.equal(receipt.state,'SYNTHETIC_TAX_PERIOD_CONTROLS_MATCHED');
 assert.equal(receipt.controlCount,4); assert.equal(receipt.taxPointEstablished,false);
 assert.equal(receipt.filingAuthorized,false); assert.equal(receipt.journalPosted,false);
 assert.equal(reconcileSyntheticTaxPeriodControls(scope,rules.toReversed(),observations.toReversed(),
  [...facts.toReversed(),facts[0]],{...ledger,lines:ledger.lines.toReversed()},
  {...controls,rows:controls.rows.toReversed()},receipt.reviewPin).reviewPin,receipt.reviewPin);
 for(const mutate of [
  c=>{c.companyId=sourceId;},c=>{c.rows.pop();},c=>{c.rows[1]=c.rows[0];},
  c=>{c.rows[1].fixtureMonth='2026-06';},c=>{c.rows[1].projectId=projectId;},
  c=>{c.rows[0].componentSatang='699';c.rows[1].componentSatang='701';},
  c=>{c.rows[0].baseSatang='010000';},c=>{c.rows[0].count=2;},
 ]){const changed=structuredClone(controls);mutate(changed);assert.throws(()=>check(changed),/ACC05_SYNTHETIC_SOURCE_BINDING_HOLD/);}
 assert.throws(()=>check(controls,'f'.repeat(64)),/ACC05_SYNTHETIC_SOURCE_BINDING_HOLD/);
});

test('WHT review requires exact fully allocated recorded evidence; neither payment total nor a stale membership pin suffices',()=>{
 const {rule,source,fact}=fixture('WHT_OUT');
 const review=prepareSyntheticTaxEvidenceReview(scope,[rule],[source],[fact]);
 for(const paymentAllocationEvidence of [undefined,{...source.paymentAllocationEvidence,pin:'d'.repeat(64)},
  {...source.paymentAllocationEvidence,allocationCount:0},{...source.paymentAllocationEvidence,recordedAllocatedAmount:'100.00',recordedUnallocatedAmount:'23.45'},
  {...source.paymentAllocationEvidence,settlementVerified:true}])deny([rule],[{...source,paymentAllocationEvidence}],[fact]);
 deny([rule],[source],[{...fact,expectedPaymentAllocationPin:undefined}]);
 const latest={...source,paymentAllocationEvidence:{...source.paymentAllocationEvidence,pin:'d'.repeat(64)}};
 const updated={...fact,expectedPaymentAllocationPin:latest.paymentAllocationEvidence.pin};
 assert.notEqual(prepareSyntheticTaxEvidenceReview(scope,[rule],[latest],[updated]).reviewPin,review.reviewPin);
 assert.throws(()=>verifySyntheticTaxEvidenceReview(scope,[rule],[latest],[updated],review.reviewPin),/HOLD/);
});
