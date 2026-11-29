// Documentation-only synthetic oracle. Not runtime, not a DB or policy implementation.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const {fixture:f,cases} = JSON.parse(readFileSync(new URL('./vectors.json',import.meta.url),'utf8'));
for(const c of cases){
  const remaining={...f.allocations}, stock={}, posts=new Map(), reversals=new Map();
  const commitment=()=>Object.fromEntries(Object.entries(f.allocations).map(([p,q])=>[p,q*f.unitMinor]));
  const snapshot=()=>JSON.stringify({remaining,stock,posts:[...posts],reversals:[...reversals],commitment:commitment()});
  const fail=(code)=>{throw new Error(code)};
  const move=(p,w,q)=>{const k=w+'/'+p;stock[k]=(stock[k]??0)+q;if(stock[k]===0)delete stock[k]};
  const op=([kind,...args])=>{
    if(kind==='checkpoint'){assert.deepEqual(remaining,args[0]);return;}
    if(kind==='deny'){const before=snapshot();assert.throws(()=>op(args[0]),e=>e.message===args[1]);assert.equal(snapshot(),before);return;}
    if(kind==='finance')fail('POLICY_HOLD');
    if(kind==='view'){const [p,expected]=args;assert.deepEqual({allocation:f.allocations[p],commitmentMinor:commitment()[p],stock:Object.fromEntries(Object.entries(stock).filter(([k])=>k.endsWith('/'+p)))},expected);return;}
    if(kind==='post'){
      const [key,p,q,w,meta={}]=args;
      const payload=JSON.stringify([p,q,w,meta]);
      if(posts.has(key)){if(posts.get(key).payload!==payload)fail('REPLAY_CONFLICT');return;}
      if(meta.actorProjects&&!meta.actorProjects.includes(p))fail('SCOPE');
      if(!(p in f.allocations)||(meta.company??f.company)!==f.company||(meta.supplier??f.supplier)!==f.supplier||(meta.award??f.awards[p])!==f.awards[p]||(meta.uom??f.uom)!==f.uom)fail('SOURCE');
      if(!Number.isSafeInteger(q)||q<=0)fail('QUANTITY');
      if(!(w in f.warehouses)||(f.warehouses[w]!==null&&f.warehouses[w]!==p))fail('WAREHOUSE');
      if(q>remaining[p])fail('CAP');
      remaining[p]-=q;move(p,w,q);posts.set(key,{p,q,w,payload,reversed:false});return;
    }
    if(kind==='reverse'){
      const [key,original]=args;
      if(reversals.has(key)){if(reversals.get(key)!==original)fail('REPLAY_CONFLICT');return;}
      const row=posts.get(original);if(!row)fail('SOURCE');if(row.reversed)fail('ALREADY_REVERSED');
      if((stock[row.w+'/'+row.p]??0)<row.q)fail('STOCK');
      move(row.p,row.w,-row.q);remaining[row.p]+=row.q;row.reversed=true;reversals.set(key,original);return;
    }
    fail('UNKNOWN_STEP');
  };
  assert.deepEqual(commitment(),{A:180000,B:20000});
  assert.equal(Object.values(commitment()).reduce((a,b)=>a+b,0),200000);
  for(const step of c.steps)op(step);
  assert.deepEqual(remaining,c.expect.remaining,c.id);
  assert.deepEqual(stock,c.expect.stock,c.id);
  for(const [p,q] of Object.entries(f.allocations))assert.equal(Object.entries(stock).filter(([k])=>k.endsWith('/'+p)).reduce((sum,[,v])=>sum+v,0)+remaining[p],q);
  console.log('PASS',c.id);
}
console.log(cases.length+'/'+cases.length+' synthetic cases; no runtime proof');
