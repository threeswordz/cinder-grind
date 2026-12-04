import test from 'node:test';
import assert from 'node:assert/strict';
import {runMinimumJourney} from './role-r14-minimum-journey.mjs';
// Deliberately synthetic transport; no Nest, authenticated runtime or DB claim.
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
function fixture(fault){
 const actors=Object.fromEntries(['pm','store','foreman','unassigned','foreign'].map((k,i)=>[k,{id:id(i+1)}]));
 const [projectId,siteId,secondSiteId,centralId,materialId,uomId,otherUomId]=[10,11,12,13,14,15,16].map(id);
 const rows=[],states=new Map(),physical=[],calls=[];let revoked=false;
 const clone=x=>structuredClone(x);
 async function call(a,path,options={}){
  const {method='GET',body,status=200,code}=options;calls.push({a,path,...options});
  if(status>=400){if(fault==='denied-write'&&code==='STOCK_MINIMUM_STALE_VERSION')rows.push({id:id(999)});return;}
  if(path.endsWith('portfolio-work-queue')){const active=[...states.values()].filter(x=>x.status==='ACTIVE').length;return {advisoryOnly:true,stockEffect:false,financeEffect:false,externalNotificationsSent:false,projects:revoked?[]:[{id:projectId,activeSiteWarehouses:2,configuredMinimums:2,comparableActiveMinimums:active,belowMinimumSiteDimensions:fault==='portfolio'?99:active,minimumsRequireReview:0,pendingPurchaseRequests:null,pendingStockCounts:null}]};}
  const site=path.split('/').at(-1);assert.ok([siteId,secondSiteId].includes(site));
  if(method==='GET')return {alerts:states.has(site)?[clone(states.get(site))]:[]};
  assert.equal(a.id,actors.pm.id);const prior=states.get(site),version=(prior?.version??0)+1;assert.equal(body.expectedPreviousEventId,prior?.lastEventId??null);
  const eventId=id(100+rows.length),row={id:eventId,entityId:site,actorUserId:actors.pm.id,action:'SET',newValues:{...body,projectId,warehouseId:site,version,previousEventId:prior?.lastEventId??null,effect:'ALERT_POLICY_ONLY_NO_STOCK_OR_FINANCE_POSTING'}};rows.push(row);
  states.set(site,{...body,projectId,warehouseId:site,version,lastEventId:eventId,changedByUserId:actors.pm.id,available:'0.0000',shortage:body.status==='ACTIVE'?body.minimumQuantity:'0.0000',belowMinimum:body.status==='ACTIVE'});
  if(body.status==='PAUSED'){if(fault==='wrong-site')states.get(secondSiteId).version++;if(fault==='physical')physical.push('stock');if(fault==='audit')row.newValues.previousEventId=id(999);}
 }
 return {args:{actors,projectId,siteId,secondSiteId,centralId,materialId,uomId,otherUomId,call,auditRows:async()=>clone(rows),physicalSnapshot:async()=>clone(physical),revokeMembership:async()=>{revoked=true;}},calls,rows};
}
test('drives two site thresholds, exact pause, portfolio and revoked membership',async()=>{const f=fixture();assert.deepEqual(await runMinimumJourney(f.args),{policies:2,events:3,stockEffect:false,financeEffect:false});assert.equal(f.rows.length,3);assert.ok(f.calls.some(c=>c.code==='STOCK_MINIMUM_STOCK_UOM_REQUIRED'));assert.ok(f.calls.some(c=>c.csrf===false));});
for(const fault of ['denied-write','portfolio','wrong-site','physical','audit'])test('fails closed on '+fault,async()=>{await assert.rejects(()=>runMinimumJourney(fixture(fault).args));});
test('rejects actor alias before transport',async()=>{const f=fixture();f.args.actors.store=f.args.actors.pm;await assert.rejects(()=>runMinimumJourney(f.args));assert.equal(f.calls.length,0);});
