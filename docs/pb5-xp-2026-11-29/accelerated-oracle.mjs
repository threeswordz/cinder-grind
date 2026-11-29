// Documentation-only extension; runs unchanged baseline plus independent reference vectors.
import './oracle.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const {fixture:f}=JSON.parse(readFileSync(new URL('./vectors.json',import.meta.url),'utf8'));
const all={company:f.company,active:true,projects:['A','B'],action:true};
const aOnly={...all,projects:['A']};
const fail=code=>{throw Error(code)};
function fixture(){
  const remaining={...f.allocations}, stock={}, events=new Map(), reversed=new Map();
  const source={revision:1,approved:true,cancelled:false,demandActive:{A:true,B:true}};
  const snapshot=()=>JSON.stringify({remaining,stock,events:[...events],reversed:[...reversed],source});
  function authorize(actor,projects,action=false){
    if(actor.company!==f.company||!actor.active||!projects.every(p=>actor.projects.includes(p))||(action&&!actor.action))fail('SCOPE');
  }
  function move(p,w,q){const k=w+'/'+p;stock[k]=(stock[k]??0)+q;if(stock[k]===0)delete stock[k];}
  function post(key,p,q,w,meta={},actor=all){
    authorize(actor,[p],true);
    const {revision=1,company=f.company,supplier=f.supplier,award=f.awards[p],uom=f.uom}=meta;
    const payload=JSON.stringify([p,q,w,revision,company,supplier,award,uom]);
    if(events.has(key)){if(events.get(key).payload!==payload)fail('REPLAY_CONFLICT');return 'REPLAY';}
    if(!Object.hasOwn(remaining,p)||company!==f.company||supplier!==f.supplier||award!==f.awards[p]||uom!==f.uom)fail('SOURCE');
    if(!source.approved||source.cancelled)fail('INACTIVE_PO');
    if(revision!==source.revision)fail('STALE_SOURCE');
    if(!source.demandActive[p])fail('INACTIVE_DEMAND');
    if(!Number.isSafeInteger(q)||q<=0)fail('QUANTITY');
    if(!Object.hasOwn(f.warehouses,w)||(f.warehouses[w]!==null&&f.warehouses[w]!==p))fail('WAREHOUSE');
    if(q>remaining[p])fail('CAP');
    remaining[p]-=q;move(p,w,q);events.set(key,{p,q,w,payload});return 'POSTED';
  }
  function reverse(key,original,reason,override={},actor=all){
    const row=events.get(original);if(!row)fail('SOURCE');authorize(actor,[row.p],true);
    const payload=JSON.stringify([original,reason]);
    if(Object.keys(override).length)fail('ORIGINAL_ONLY');
    if(reversed.has(key)){if(reversed.get(key)!==payload)fail('REPLAY_CONFLICT');return 'REPLAY';}
    if([...reversed.values()].some(v=>JSON.parse(v)[0]===original))fail('ALREADY_REVERSED');
    if((stock[row.w+'/'+row.p]??0)<row.q)fail('STOCK');
    move(row.p,row.w,-row.q);remaining[row.p]+=row.q;reversed.set(key,payload);return 'REVERSED';
  }
  function projection(actor,p){authorize(actor,[p]);return {project:p,allocation:f.allocations[p],remaining:remaining[p],commitmentMinor:f.allocations[p]*f.unitMinor,stock:Object.fromEntries(Object.entries(stock).filter(([k])=>k.endsWith('/'+p)))};}
  function consolidated(actor){authorize(actor,Object.keys(remaining));return {quantity:20,commitmentMinor:200000};}
  function deny(code,fn){const before=snapshot();assert.throws(fn,e=>e.message===code);assert.equal(snapshot(),before,'denial mutated reference state');}
  function unchanged(fn){const before=snapshot();assert.equal(fn(),'REPLAY');assert.equal(snapshot(),before,'replay mutated reference state');}
  function check(){for(const [p,q] of Object.entries(f.allocations)){assert.equal(remaining[p]+Object.entries(stock).filter(([k])=>k.endsWith('/'+p)).reduce((n,[,v])=>n+v,0),q);assert.ok(remaining[p]>=0);}}
  return {remaining,stock,source,post,reverse,projection,consolidated,deny,unchanged,check};
}
const cases=[
 ['normalized-exact-replay',s=>{s.post('g','A',10,'CENTRAL');s.unchanged(()=>s.post('g','A',10,'CENTRAL',{uom:'bag',award:'AW-A',revision:1}));assert.deepEqual(s.remaining,{A:8,B:2});}],
 ['changed-replay-fields',s=>{s.post('g','A',10,'CENTRAL');for(const call of [()=>s.post('g','A',9,'CENTRAL'),()=>s.post('g','A',10,'SITE_A'),()=>s.post('g','B',10,'CENTRAL'),()=>s.post('g','A',10,'CENTRAL',{revision:2}),()=>s.post('g','A',10,'CENTRAL',{award:'AW-B'})])s.deny('REPLAY_CONFLICT',call);}],
 ['reverse-one-partial-not-all',s=>{s.post('g1','A',10,'CENTRAL');s.post('g2','A',8,'SITE_A');s.post('g3','B',2,'CENTRAL');s.reverse('r1','g1','correction');assert.deepEqual(s.remaining,{A:10,B:0});assert.deepEqual(s.stock,{'SITE_A/A':8,'CENTRAL/B':2});s.unchanged(()=>s.reverse('r1','g1','correction'));s.deny('REPLAY_CONFLICT',()=>s.reverse('r1','g1','different reason'));s.deny('REPLAY_CONFLICT',()=>s.reverse('r1','g2','correction'));s.deny('ALREADY_REVERSED',()=>s.reverse('r2','g1','correction'));s.post('g4','A',10,'SITE_A');assert.deepEqual(s.stock,{'SITE_A/A':18,'CENTRAL/B':2});}],
 ['no-reversal-reallocation',s=>{s.post('g','A',10,'CENTRAL');for(const override of [{q:4},{p:'B'},{w:'SITE_A'}])s.deny('ORIGINAL_ONLY',()=>s.reverse('r','g','correction',override));}],
 ['stale-approved-revision',s=>{s.source.revision=2;s.deny('STALE_SOURCE',()=>s.post('g','A',10,'CENTRAL'));s.post('g','A',10,'CENTRAL',{revision:2});assert.deepEqual(s.remaining,{A:8,B:2});}],
 ['cancelled-po',s=>{s.source.cancelled=true;s.deny('INACTIVE_PO',()=>s.post('g','A',1,'SITE_A'));}],
 ['unapproved-po',s=>{s.source.approved=false;s.deny('INACTIVE_PO',()=>s.post('g','B',1,'SITE_B'));}],
 ['inactive-demand',s=>{s.source.demandActive.A=false;s.deny('INACTIVE_DEMAND',()=>s.post('g','A',1,'SITE_A'));s.post('g','B',2,'SITE_B');}],
 ['scope-safe-projection',s=>{s.post('g1','A',10,'CENTRAL');s.post('g2','B',2,'CENTRAL');assert.deepEqual(s.projection(aOnly,'A'),{project:'A',allocation:18,remaining:8,commitmentMinor:180000,stock:{'CENTRAL/A':10}});s.deny('SCOPE',()=>s.projection(aOnly,'B'));s.deny('SCOPE',()=>s.consolidated(aOnly));assert.deepEqual(s.consolidated(all),{quantity:20,commitmentMinor:200000});}],
 ['replay-revoked-and-cross-company',s=>{s.post('g','B',2,'CENTRAL');s.deny('SCOPE',()=>s.post('g','B',2,'CENTRAL',{},aOnly));s.deny('SCOPE',()=>s.post('g','B',2,'CENTRAL',{},{...all,active:false}));s.deny('SCOPE',()=>s.projection({...all,company:'C2'},'B'));s.deny('SCOPE',()=>s.reverse('r','g','correction',{},aOnly));s.deny('SCOPE',()=>s.post('x','A',1,'CENTRAL',{},{...all,action:false}));}],
 ['competing-receipts-either-order',s=>{for(const order of [['x','y'],['y','x']]){const t=fixture();t.post(order[0],'A',10,'SITE_A');t.deny('CAP',()=>t.post(order[1],'A',10,'CENTRAL'));assert.deepEqual(t.remaining,{A:8,B:2});t.check();}s.post('x','A',10,'CENTRAL');s.post('y','A',8,'SITE_A');assert.deepEqual(s.remaining,{A:0,B:2});}],
 ['reversal-releases-only-original-capacity',s=>{s.post('x','A',18,'SITE_A');s.post('y','B',2,'SITE_B');s.reverse('r','y','correction');s.deny('CAP',()=>s.post('z','A',1,'SITE_A'));s.post('z','B',2,'CENTRAL');assert.deepEqual(s.remaining,{A:0,B:0});}]
];
for(const [id,run] of cases){const s=fixture();run(s);s.check();console.log('PASS accelerated',id);}
console.log(cases.length+'/'+cases.length+' accelerated synthetic cases; competing orders are serialized, not PostgreSQL concurrency');
