// Disposable preparation only. Explicit fixture values are not statutory rates,
// tax points, operational rules, journal commands or filing instructions.
const hold=()=>{throw Error('ACC05_SYNTHETIC_TAX_EVIDENCE_HOLD');};
const id=x=>typeof x==='string'&&x.length>0&&x.length<=200&&x.trim()===x;
const day=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&x>='1900-01-01'&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
const money=x=>{if(typeof x!=='string'||!/^(0|[1-9]\d{0,15})\.\d{2}$/.test(x))return hold();return BigInt(x.replace('.',''));};
const sourceKinds={INPUT_VAT:'SUPPLIER_INVOICE',OUTPUT_VAT:'CLIENT_INVOICE',WHT_OUT:'PAYMENT',WHT_IN:'PAYMENT'};
const key=(...v)=>JSON.stringify(v);
export function projectSyntheticTaxEvidence(scope,rules,facts){
 if(process.env.NODE_ENV!=='test'||scope?.fixture!=='DISPOSABLE_TAX_EVIDENCE_ONLY'||!id(scope.companyId)||!Array.isArray(rules)||!Array.isArray(facts)||rules.length>100||facts.length>1000)return hold();
 const registry=new Map(),versions=new Set(),groups=new Map();
 for(const r of rules){
  if(!r||r.companyId!==scope.companyId||!id(r.id)||!Object.hasOwn(sourceKinds,r.component)||r.sourceKind!==sourceKinds[r.component]||r.evidenceReference!=='DISPOSABLE_RULE_FIXTURE_ONLY'||!Number.isSafeInteger(r.version)||r.version<1||!day(r.from)||!(r.to===null||day(r.to)&&r.to>=r.from)||registry.has(r.id))return hold();
  const k=key(r.component,r.version);if(versions.has(k))return hold();versions.add(k);registry.set(r.id,r);
  const group=groups.get(r.component)??[];group.push(r);groups.set(r.component,group);
 }
 for(const group of groups.values()){
  group.sort((a,b)=>a.from.localeCompare(b.from));
  for(let i=1;i<group.length;i++)if(group[i-1].to===null||group[i-1].to>=group[i].from||group[i-1].version>=group[i].version)return hold();
 }
 const records=new Map(),sourceComponents=new Map();let replayCount=0;
 for(const f of facts){
  if(!f||f.companyId!==scope.companyId||!id(f.projectId)||!id(f.sourceId)||!id(f.sourceRevisionId)||!id(f.documentEvidenceId)||f.currencyCode!=='THB'||!Object.hasOwn(sourceKinds,f.component)||f.sourceKind!==sourceKinds[f.component]||!day(f.fixtureDate)||!id(f.ruleId)||f.correctionOf!==null)return hold();
  if(f.sourceState!=='APPROVED'&&(f.sourceState!=='ISSUED'||f.component!=='OUTPUT_VAT'))return hold();
  const r=registry.get(f.ruleId);if(!r||r.component!==f.component||r.sourceKind!==f.sourceKind||f.fixtureDate<r.from||r.to!==null&&f.fixtureDate>r.to)return hold();
  const base=money(f.base),component=money(f.componentAmount),gross=money(f.gross);
  if(base<=0n||component>base)return hold();
  // These are explicit supplied observations, not rate computations. WHT
  // records reconcile the fixture net against the stated gross, not tax law.
  const vat=f.component==='INPUT_VAT'||f.component==='OUTPUT_VAT';
  if(vat?base+component!==gross:base!==gross||money(f.net)!==gross-component)return hold();
  if(vat&&f.net!==null)return hold();
  const identity=key(scope.companyId,f.sourceKind,f.sourceId,f.sourceRevisionId,f.component,r.id);
  const family=key(scope.companyId,f.sourceKind,f.sourceId,f.component);
  const payload=key(f.projectId,f.sourceState,f.documentEvidenceId,f.fixtureDate,f.base,f.componentAmount,f.gross,f.net);
  if(records.has(identity)){if(records.get(identity).payload!==payload)return hold();replayCount++;continue;}
  // A different revision/rule for an existing source needs a separately
  // approved correction contract. Never count it as a new tax fact.
  if(sourceComponents.has(family))return hold();sourceComponents.set(family,identity);
  records.set(identity,{identity,payload,component:f.component,base,amount:component,gross});
 }
 const totals={};for(const component of Object.keys(sourceKinds)){const rows=[...records.values()].filter(x=>x.component===component);totals[component]={count:rows.length,baseSatang:rows.reduce((n,r)=>n+r.base,0n).toString(),componentSatang:rows.reduce((n,r)=>n+r.amount,0n).toString(),grossSatang:rows.reduce((n,r)=>n+r.gross,0n).toString()};}
 return {state:'SYNTHETIC_TAX_EVIDENCE_ONLY',uniqueCount:records.size,replayCount,totals,ruleApprovedForOperation:false,taxPointEstablished:false,statutoryCalculation:false,postingAuthorized:false,journalPosted:false,filingAuthorized:false,certificateIssued:false};
}
