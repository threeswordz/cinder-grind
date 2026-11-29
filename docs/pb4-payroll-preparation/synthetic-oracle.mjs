// PREPARATION ONLY. Standalone, no dependencies, no ERP/runtime/CI registration.
// Run: node docs/pb4-payroll-preparation/synthetic-oracle.mjs
function run() {
  // Entire oracle is deliberately offline and fixture-only; no ERP imports or I/O.
  const results = [];
  const fail = code => { throw new Error(code); };
  const check = (condition, code) => { if (!condition) fail(code); };
  const eq = (a,b) => check(JSON.stringify(a) === JSON.stringify(b), `EXPECTED ${JSON.stringify(b)} GOT ${JSON.stringify(a)}`);
  const blocked = (fn, code) => {
    let error;
    try { fn(); } catch (e) { error = e.message; }
    eq(error, code);
  };
  const test = (id, name, fn) => {
    try { fn(); results.push({id,name,status:"PASS"}); }
    catch(e) { results.push({id,name,status:"FAIL",error:e.message}); }
  };
  const nat = n => { check(Number.isSafeInteger(n) && n >= 0,"INVALID_INTEGER"); return BigInt(n); };
  const gcd = (a,b) => { a=a<0n?-a:a; while(b){const t=a%b;a=b;b=t;}return a; };
  const frac = (n,d=1n) => {
    check(d>0n,"INVALID_DENOMINATOR");const g=gcd(n,d);return [n/g,d/g];
  };
  const show = ([n,d]) => `${n}/${d}`;
  const add = ([a,b],[c,d]) => frac(a*d+c*b,b*d);
  const scale = ([a,b],n,d=1n) => frac(a*n,b*d);
  const money = n => frac(nat(n));
  const finalSatang = value => {
    const [n,d]=scale(value,100n);
    check(d===1n,"D12_ROUNDING_UNRESOLVED");
    return n.toString();
  };
  const date = value => {
    check(typeof value==="string" && /^\d{4}-\d{2}-\d{2}$/.test(value),"INVALID_DATE");
    const t=new Date(`${value}T00:00:00.000Z`);
    check(Number.isFinite(t.getTime()) && t.toISOString().slice(0,10)===value,"INVALID_DATE");
    return t;
  };
  const iso = d => d.toISOString().slice(0,10);
  const period = (year,month,half) => {
    check(Number.isInteger(year)&&year>=2000&&year<=2098&&Number.isInteger(month)&&month>=1&&month<=12&&(half===1||half===2),"INVALID_PERIOD");
    const end=half===1?15:new Date(Date.UTC(year,month,0)).getUTCDate();
    const start=half===1?1:16;
    return {start:iso(new Date(Date.UTC(year,month-1,start))),end:iso(new Date(Date.UTC(year,month-1,end))),days:end-start+1,payDate:iso(new Date(Date.UTC(year,month-1+(half===2?1:0),half===1?20:5)))};
  };
  const monthly = (salary,p,eligible) => {
    const s=money(salary); nat(eligible);
    check(eligible<=p.days,"INVALID_ELIGIBILITY");
    return eligible===p.days?scale(s,1n,2n):scale(s,BigInt(eligible),30n);
  };
  const daily = (wage,minutes) => {
    const m=nat(minutes);check(m<=480n,"INVALID_NORMAL_MINUTES");
    return scale(money(wage),m,480n);
  };
  const rounded = (kind,minutes) => {
    nat(minutes);const full=Math.floor(minutes/60)*60,r=minutes%60;
    check(kind==="OT"||kind==="LATE","INVALID_ROUNDING_KIND");
    const increment=kind==="OT"?(r<30?0:r<56?30:60):(r===0?0:r<=35?30:60);
    check(Number.isSafeInteger(full+increment),"INVALID_INTEGER");return full+increment;
  };
  const actualOT = (requested,actual,reason) => {
    nat(requested);check(actual!==null&&actual!==undefined,"ACTUAL_MISSING");nat(actual);
    check(actual<=requested||(typeof reason==="string"&&reason.trim().length>0),"EXCESS_REASON_REQUIRED");
    return {raw:actual,rounded:rounded("OT",actual)};
  };
  const hourly = (kind,amount) => {
    check(kind==="MONTHLY"||kind==="DAILY","INVALID_WAGE_TYPE");
    return scale(money(amount),1n,kind==="MONTHLY"?240n:8n);
  };
  const lateMagnitude = (kind,amount,minutes) => scale(hourly(kind,amount),BigInt(rounded("LATE",minutes)),60n);
  const scheduledMinutes = (start,end,breakMinutes) => {
    nat(start);nat(end);nat(breakMinutes);check(end<=1440&&end>=start+breakMinutes,"INVALID_SHIFT");return end-start-breakMinutes;
  };
  const weeklyRest = (kind,day) => {
    check(kind==="OFFICE"||kind==="SITE","INVALID_WORKPLACE"); const d=date(day).getUTCDay();
    return d===0||(kind==="OFFICE"&&d===6);
  };
  const workerEligible = (day,lastWorked,verified) => {
    check(verified===true&&typeof lastWorked==="string","WORK_EVIDENCE_MISSING");
    return date(day).getTime()<=date(lastWorked).getTime();
  };
  const classification = classes => {
    check(Array.isArray(classes)&&classes.length===1&&["PAID_LEAVE","UNPAID_LEAVE","ABSENT","LATE"].includes(classes[0]),"CLASSIFICATION_UNRESOLVED");
    return classes[0]; // No statutory deduction or leave entitlement calculated.
  };
  const positionMonthly = (amount,payDay) => {
    check(payDay===5||payDay===20,"INVALID_PAY_DAY");return payDay===20?money(amount):money(0);
  };
  const pickupAllowance = (payDay,fullEligibleSingleRole) => {
    check(fullEligibleSingleRole===true,"D07_ENTITLEMENT_UNRESOLVED");
    check(payDay===5||payDay===20,"INVALID_PAY_DAY");return payDay===5?add(money(300),money(600)):money(0);
  };
  const paused = component => {
    check(["SUBSISTENCE","ATTENDANCE_BONUS"].includes(component),"UNKNOWN_COMPONENT");
    return {state:"PAUSED",lines:[]};
  };
  const monthCap = (cap,prior,candidate,workMonth,priorMonth) => {
    const c=nat(cap),p=nat(prior),v=nat(candidate);
    check(/^\d{4}-\d{2}$/.test(workMonth)&&/^\d{4}-\d{2}$/.test(priorMonth),"INVALID_WORK_MONTH");
    date(`${workMonth}-01`);date(`${priorMonth}-01`);
    check(priorMonth===workMonth,"WORK_MONTH_MISMATCH");
    check(p<=c,"PRIOR_EXCEEDS_CAP");const remaining=c-p,allowed=v<remaining?v:remaining;
    return {allowed:allowed.toString(),adjustment:(v-allowed).toString(),flag:v>allowed};
  };
  const rule = (versions,key,day) => {
    const when=date(day).getTime();
    check(key.startsWith("SYN-"),"NON_SYNTHETIC_RULE");
    const matching=versions.filter(v=>v.key===key&&v.company==="SYN-CO-A");
    for(const v of matching){
      const from=date(v.from).getTime(),to=date(v.to).getTime();
      check(from<to,"INVALID_RULE_INTERVAL");
    }
    const applicable=matching.filter(v=>date(v.from).getTime()<=when&&when<date(v.to).getTime());
    check(applicable.length!==0,"RULE_MISSING");
    check(applicable.length===1,"RULE_OVERLAP");
    const v=applicable[0];
    check(v.state==="APPROVED_SYNTHETIC"&&v.verified===true&&v.version?.startsWith("SYN-")&&v.evidence?.startsWith("SYN-")&&v.approval?.startsWith("SYN-")&&v.basis==="WORK_DATE","RULE_UNAPPROVED");
    return v.version; // Version selection only, never a statutory formula.
  };
  const version = (key,from,to,versionId,approved=true) => Object.freeze({key,company:"SYN-CO-A",from,to,version:versionId,state:approved?"APPROVED_SYNTHETIC":"DRAFT",verified:approved,evidence:"SYN-EVIDENCE",approval:"SYN-APPROVAL",basis:"WORK_DATE"});
  const opening = (value,evidence,cutoff) => {
    if(value===null||value===undefined)return {coverage:"UNKNOWN",amount:null};
    nat(value);check(typeof evidence==="string"&&evidence.startsWith("SYN-"),"OPENING_EVIDENCE_MISSING");date(cutoff);
    return {coverage:"EVIDENCED_AT_CUTOFF",amount:String(value)};
  };
  const welfare = (employee,employer,employeeOpening,employerOpening) => {
    check(employeeOpening!==null&&employerOpening!==null,"OPENING_UNKNOWN");
    const e=nat(employee),r=nat(employer),ce=nat(employeeOpening)+e,cr=nat(employerOpening)+r;
    return {periodTotal:String(e+r),employee:String(ce),employer:String(cr),total:String(ce+cr)};
  };
  const allocate = (amount,minutes) => {
    const total=minutes.reduce((s,n)=>s+nat(n),0n);check(total>0n,"ZERO_ALLOCATION_DENOMINATOR");
    return minutes.map(n=>scale(amount,nat(n),total));
  };
  const delta = (oldAmount,newAmount) => String(nat(newAmount)-nat(oldAmount));
  const outstanding = (approved,paid) => {
    const a=nat(approved),p=nat(paid);check(p<=a,"OVERPAYMENT");return a-p;
  };
  const batchTotal = (amounts,declaredCount,declaredTotal) => {
    const total=amounts.reduce((s,n)=>s+nat(n),0n);
    check(amounts.length===declaredCount&&total===nat(declaredTotal),"BATCH_CONTROL_MISMATCH");
    return String(total);
  };
  // Explicitly not implementations of other lanes: refusal to make any runtime claim.
  const delegated = capability => {
    check(["APPROVAL","CORRECTION","PAYMENT","LINKAGE","REPLAY","EXPORT","PRIVACY","POSTING","STATUTORY"].includes(capability),"UNKNOWN_BOUNDARY");
    fail(`OUTSIDE_PB4_${capability}`);
  };

  test("F01","first half, holiday fixed date",()=>{const p=period(2027,2,1);eq(p,{start:"2027-02-01",end:"2027-02-15",days:15,payDate:"2027-02-20"});eq(date(p.payDate).getUTCDay(),6);});
  test("F02","nonleap February",()=>eq(period(2027,2,2),{start:"2027-02-16",end:"2027-02-28",days:13,payDate:"2027-03-05"}));
  test("F03","leap February, Sunday payment",()=>{const p=period(2028,2,2);eq(p,{start:"2028-02-16",end:"2028-02-29",days:14,payDate:"2028-03-05"});eq(date(p.payDate).getUTCDay(),0);});
  test("F04","December rollover and invalid dates",()=>{eq(period(2027,12,2),{start:"2027-12-16",end:"2027-12-31",days:16,payDate:"2028-01-05"});blocked(()=>period(2027,13,1),"INVALID_PERIOD");blocked(()=>date("2027-02-29"),"INVALID_DATE");});
  test("F05","full first half",()=>eq(show(monthly(30000,period(2027,2,1),15)),"15000/1"));
  test("F06","full second half irrespective of February length",()=>{eq(show(monthly(30000,period(2027,2,2),13)),"15000/1");eq(show(monthly(30000,period(2028,2,2),14)),"15000/1");});
  test("F07","three eligible days, refuse excess",()=>{eq(show(monthly(30000,period(2027,2,1),3)),"3000/1");blocked(()=>monthly(30000,period(2027,2,1),16),"INVALID_ELIGIBILITY");});
  test("F08","January partial 12 days",()=>eq(show(monthly(30000,period(2027,1,2),12)),"12000/1"));
  test("F09","daily full shift",()=>eq(show(daily(800,480)),"800/1"));
  test("F10","daily half shift",()=>eq(show(daily(800,240)),"400/1"));
  test("F11","exact fraction, no normal-time rounding",()=>{eq(show(daily(800,181)),"905/3");blocked(()=>finalSatang(daily(800,181)),"D12_ROUNDING_UNRESOLVED");blocked(()=>daily(800,481),"INVALID_NORMAL_MINUTES");});
  test("F12","last verified site day; no office inference",()=>{eq(workerEligible("2027-02-17","2027-02-17",true),true);eq(workerEligible("2027-02-18","2027-02-17",true),false);blocked(()=>workerEligible("2027-02-17",null,false),"WORK_EVIDENCE_MISSING");});
  test("F13","working minutes and distinct weekends",()=>{eq(scheduledMinutes(480,1020,60),480);eq(weeklyRest("OFFICE","2027-02-20"),true);eq(weeklyRest("SITE","2027-02-20"),false);eq(weeklyRest("SITE","2027-02-21"),true);});
  test("F14","absent actual is not requested time",()=>{blocked(()=>actualOT(120,null,""),"ACTUAL_MISSING");blocked(()=>actualOT(120,undefined,""),"ACTUAL_MISSING");});
  test("F15","actual zero is legitimate",()=>eq(actualOT(120,0,""),{raw:0,rounded:0}));
  test("F16","excess requires nonblank reason",()=>{blocked(()=>actualOT(120,150,""),"EXCESS_REASON_REQUIRED");blocked(()=>actualOT(120,150,"  "),"EXCESS_REASON_REQUIRED");});
  test("F17","excess actual retained, money still blocked",()=>{eq(actualOT(120,150,"SYN-REASON"),{raw:150,rounded:150});blocked(()=>delegated("STATUTORY"),"OUTSIDE_PB4_STATUTORY");});
  test("F18","exact bases without multiplier",()=>{eq(show(hourly("DAILY",800)),"100/1");eq(show(hourly("MONTHLY",30000)),"125/1");blocked(()=>delegated("STATUTORY"),"OUTSIDE_PB4_STATUTORY");});
  const boundaries=[[0,0,0],[1,0,30],[29,0,30],[30,30,30],[35,30,30],[36,30,60],[55,30,60],[56,60,60],[59,60,60],[60,60,60]];
  for(const [raw,ot,late] of boundaries) test("F19",`exact boundary ${raw} and preceding full hour`,()=>{eq(rounded("OT",raw),ot);eq(rounded("LATE",raw),late);eq(rounded("OT",raw+60),ot+60);eq(rounded("LATE",raw+60),late+60);});
  test("F19","source examples and invalid inputs",()=>{eq([rounded("OT",80),rounded("LATE",80),rounded("OT",110),rounded("LATE",110)],[60,90,90,120]);for(const bad of [-1,1.5,NaN,Infinity,"30"])blocked(()=>rounded("OT",bad),"INVALID_INTEGER");blocked(()=>rounded("NORMAL",30),"INVALID_ROUNDING_KIND");});
  test("F20","candidate late magnitudes, not statutory approval",()=>{eq(finalSatang(lateMagnitude("MONTHLY",30000,80)),"18750");eq(finalSatang(lateMagnitude("DAILY",800,80)),"15000");});
  test("F21","classification conflict refuses; no legal deduction",()=>{eq(classification(["PAID_LEAVE"]),"PAID_LEAVE");eq(classification(["UNPAID_LEAVE"]),"UNPAID_LEAVE");blocked(()=>classification([]),"CLASSIFICATION_UNRESOLVED");blocked(()=>classification(["ABSENT","LATE"]),"CLASSIFICATION_UNRESOLVED");});
  test("F22","position allowance payment timing and daily proportion",()=>{eq(show(positionMonthly(1000,20)),"1000/1");eq(show(positionMonthly(1000,5)),"0/1");eq(show(daily(50,240)),"25/1");});
  test("F23","confirmed pickup rates, no stacking or partial default",()=>{eq(show(pickupAllowance(5,true)),"900/1");eq(show(pickupAllowance(20,true)),"0/1");blocked(()=>pickupAllowance(5,false),"D07_ENTITLEMENT_UNRESOLVED");});
  test("F24","accommodation and food split",()=>{const half=scale(add(money(2000),money(1000)),1n,2n);eq(show(half),"1500/1");eq(show(add(half,half)),"3000/1");});
  test("F25","paused components remain absent, not zero-valued lines",()=>{eq(paused("SUBSISTENCE"),{state:"PAUSED",lines:[]});eq(paused("ATTENDANCE_BONUS"),{state:"PAUSED",lines:[]});});
  test("F26","synthetic cap crossing and explicit adjustment",()=>eq(monthCap(1000,600,550,"2027-02","2027-02"),{allowed:"400",adjustment:"150",flag:true}));
  test("F27","work month isolated, no tax inference",()=>{eq(monthCap(1000,1000,100,"2027-02","2027-02").allowed,"0");eq(monthCap(1000,0,100,"2027-03","2027-03").allowed,"100");blocked(()=>monthCap(1000,600,550,"2027-03","2027-02"),"WORK_MONTH_MISMATCH");blocked(()=>monthCap(1000,1001,1,"2027-02","2027-02"),"PRIOR_EXCEEDS_CAP");});
  test("F28","effective boundary and frozen historical version",()=>{const k="SYN-TEST",a=version(k,"2027-01-01","2027-03-01","SYN-V1"),b=version(k,"2027-03-01","2028-01-01","SYN-V2");const frozen=rule([a,b],k,"2027-02-28");eq(frozen,"SYN-V1");eq(rule([a,b],k,"2027-03-01"),"SYN-V2");eq(frozen,"SYN-V1");});
  for(const k of ["SYN-TAX","SYN-SSO","SYN-WELFARE"])test("F29",`${k}: missing, expired, unapproved, overlapping and wrong scope`,()=>{
    const a=version(k,"2027-01-01","2027-03-01","SYN-A"),b=version(k,"2027-02-01","2027-04-01","SYN-B",false),day="2027-02-20";
    blocked(()=>rule([],k,day),"RULE_MISSING");blocked(()=>rule([a],k,"2027-03-01"),"RULE_MISSING");
    blocked(()=>rule([b],k,day),"RULE_UNAPPROVED");blocked(()=>rule([a,b],k,day),"RULE_OVERLAP");
    blocked(()=>rule([a,{...b,state:"APPROVED_SYNTHETIC",verified:true}],k,day),"RULE_OVERLAP");
    blocked(()=>rule([{...a,company:"SYN-CO-B"}],k,day),"RULE_MISSING");
    blocked(()=>rule([{...a,approval:null}],k,day),"RULE_UNAPPROVED");
    blocked(()=>rule([{...a,verified:false}],k,day),"RULE_UNAPPROVED");
    blocked(()=>rule([{...a,from:"2027-03-01"}],k,day),"INVALID_RULE_INTERVAL");
    blocked(()=>rule([a],"REAL-RULE",day),"NON_SYNTHETIC_RULE");
  });
  test("F30","separate welfare totals with known opening",()=>{eq(welfare(20,30,100,200),{periodTotal:"50",employee:"120",employer:"230",total:"350"});blocked(()=>welfare(20,30,null,200),"OPENING_UNKNOWN");});
  test("F31","unknown vs evidenced zero vs known opening",()=>{eq(opening(null,null,null),{coverage:"UNKNOWN",amount:null});eq(opening(0,"SYN-SOURCE","2027-01-31"),{coverage:"EVIDENCED_AT_CUTOFF",amount:"0"});eq(opening(100,"SYN-SOURCE","2027-01-31").amount,"100");blocked(()=>opening(0,null,"2027-01-31"),"OPENING_EVIDENCE_MISSING");});
  test("F32","exact tie and fractional components, no rounding mode invented",()=>{const tie=frac(1005n,1000n);eq(show(tie),"201/200");blocked(()=>finalSatang(tie),"D12_ROUNDING_UNRESOLVED");blocked(()=>finalSatang(frac(-1005n,1000n)),"D12_ROUNDING_UNRESOLVED");eq(finalSatang(add(tie,tie)),"201");});
  test("F33","actual minute allocation, exact conservation",()=>{const outputs=[800,100,50].map(n=>allocate(money(n),[384,96]));eq(outputs.map(a=>a.map(show)),[["640/1","160/1"],["80/1","20/1"],["40/1","10/1"]]);eq(show(outputs.flat().reduce(add,frac(0n))),"950/1");});
  test("F34","zero denominator and residual policy unresolved",()=>{blocked(()=>allocate(money(800),[0,0]),"ZERO_ALLOCATION_DENOMINATOR");const a=allocate(frac(1n,100n),[1,1,1]);eq(a.map(show),["1/300","1/300","1/300"]);eq(show(a.reduce(add,frac(0n))),"1/100");for(const x of a)blocked(()=>finalSatang(x),"D12_ROUNDING_UNRESOLVED");});
  test("F35","delegated approval boundary only",()=>blocked(()=>delegated("APPROVAL"),"OUTSIDE_PB4_APPROVAL"));
  test("F36","delegated revision/return boundary only",()=>blocked(()=>delegated("CORRECTION"),"OUTSIDE_PB4_CORRECTION"));
  test("F37","correction difference only, no mutation",()=>{eq(delta(1000,1100),"100");eq(delta(1100,1000),"-100");blocked(()=>delegated("CORRECTION"),"OUTSIDE_PB4_CORRECTION");});
  test("F38","outstanding arithmetic only",()=>{eq(String(outstanding(1000,600)),"400");blocked(()=>outstanding(1000,1001),"OVERPAYMENT");blocked(()=>delegated("PAYMENT"),"OUTSIDE_PB4_PAYMENT");});
  test("F39","delegated canonical input linkage refusal",()=>blocked(()=>delegated("LINKAGE"),"OUTSIDE_PB4_LINKAGE"));
  test("F40","delegated persistence/concurrency refusal",()=>blocked(()=>delegated("REPLAY"),"OUTSIDE_PB4_REPLAY"));
  test("F41","delegated payslip and authorization refusal",()=>blocked(()=>delegated("EXPORT"),"OUTSIDE_PB4_EXPORT"));
  test("F42","synthetic batch controls only",()=>{eq(batchTotal([70000,30000],2,100000),"100000");blocked(()=>batchTotal([70000,30000],1,100000),"BATCH_CONTROL_MISMATCH");blocked(()=>batchTotal([70000,30000],2,99999),"BATCH_CONTROL_MISMATCH");blocked(()=>delegated("EXPORT"),"OUTSIDE_PB4_EXPORT");});
  test("F43","delegated privacy/custody refusal",()=>blocked(()=>delegated("PRIVACY"),"OUTSIDE_PB4_PRIVACY"));
  test("F44","delegated posting refusal; no GL operation",()=>blocked(()=>delegated("POSTING"),"OUTSIDE_PB4_POSTING"));
  return {suite:"PB4_OFFLINE_SYNTHETIC_ORACLE",vectors:[...new Set(results.map(x=>x.id))].length,passed:results.filter(x=>x.status==="PASS").length,failed:results.filter(x=>x.status==="FAIL").length,results};
}
const report = run();
console.log(JSON.stringify(report, null, 2));
if (report.failed || report.vectors !== 44) process.exitCode = 1;
