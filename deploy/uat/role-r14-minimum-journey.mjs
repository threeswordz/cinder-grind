// SS14 / PM15: executable site threshold lifecycle, using caller-owned fixture transport.
import assert from 'node:assert/strict';
export async function runMinimumJourney({call,actors,projectId,siteId,secondSiteId,centralId,materialId,uomId,otherUomId,auditRows,physicalSnapshot,revokeMembership}){
 const {pm,store,foreman,unassigned,foreign}=actors;
 assert.equal(new Set(Object.values(actors).map(a=>a.id)).size,5);
 assert.equal(new Set([siteId,secondSiteId,centralId]).size,3);
 const root='/inventory/stock-minimums',site=id=>root+'/projects/'+projectId+'/sites/'+id,portfolio=root+'/portfolio-work-queue';
 const before=await physicalSnapshot();assert.deepEqual(await auditRows(),[]);
 const input={materialId,uomId,minimumQuantity:'3.2500',status:'ACTIVE',reason:'Synthetic threshold',expectedPreviousEventId:null};
 const set=(a,id,body=input,status=201,code,csrf=true)=>call(a,site(id),{method:'POST',body,status,code,csrf});
 const read=(a,id=siteId)=>call(a,site(id));
 const verifyPortfolio=async(active,shortage)=>{const p=await call(pm,portfolio);assert.equal(p.advisoryOnly,true);assert.equal(p.stockEffect,false);assert.equal(p.financeEffect,false);assert.equal(p.externalNotificationsSent,false);assert.deepEqual(p.projects.map(x=>x.id),[projectId]);const row=p.projects[0];assert.equal(row.activeSiteWarehouses,2);assert.equal(row.configuredMinimums,2);assert.equal(row.comparableActiveMinimums,active);assert.equal(row.belowMinimumSiteDimensions,shortage);assert.equal(row.minimumsRequireReview,0);assert.equal(row.pendingPurchaseRequests,null);assert.equal(row.pendingStockCounts,null);};
 assert.deepEqual((await read(store)).alerts,[]);
 await set(pm,siteId);await set(pm,secondSiteId,{...input,minimumQuantity:'1.5000'});
 const a=await read(store),b=await read(store,secondSiteId);assert.deepEqual(await read(pm),a);assert.equal(a.alerts.length,1);assert.equal(b.alerts.length,1);
 for(const [row,id,amount] of [[a.alerts[0],siteId,'3.2500'],[b.alerts[0],secondSiteId,'1.5000']]){assert.equal(row.warehouseId,id);assert.equal(row.materialId,materialId);assert.equal(row.uomId,uomId);assert.equal(row.minimumQuantity,amount);assert.equal(row.shortage,amount);assert.equal(row.available,'0.0000');assert.equal(row.belowMinimum,true);assert.equal(row.version,1);assert.equal(row.changedByUserId,pm.id);}
 assert.notEqual(a.alerts[0].lastEventId,b.alerts[0].lastEventId);await verifyPortfolio(2,2);
 const initial=await auditRows();assert.equal(initial.length,2);
 await set(store,siteId,input,403,'STOCK_MINIMUM_LIVE_PERMISSION_DENIED');
 await call(foreman,site(siteId),{status:403,code:'STOCK_MINIMUM_LIVE_PERMISSION_DENIED'});
 await call(unassigned,site(siteId),{status:403,code:'PROJECT_ACCESS_DENIED'});
 await call(foreign,site(siteId),{status:404,code:'PROJECT_NOT_FOUND'});
 await call(store,portfolio,{status:403,code:'STOCK_MINIMUM_LIVE_PERMISSION_DENIED'});
 await set(pm,siteId,input,403,'CSRF_TOKEN_INVALID',false);
 await set(pm,siteId,input,409,'STOCK_MINIMUM_STALE_VERSION');
 await set(pm,siteId,{...input,expectedPreviousEventId:b.alerts[0].lastEventId},409,'STOCK_MINIMUM_STALE_VERSION');
 await set(pm,siteId,{...input,uomId:otherUomId},422,'STOCK_MINIMUM_STOCK_UOM_REQUIRED');
 await set(pm,centralId,input,422,'STOCK_MINIMUM_ACTIVE_SITE_REQUIRED');
 assert.deepEqual(await auditRows(),initial);assert.deepEqual(await read(store),a);assert.deepEqual(await read(store,secondSiteId),b);
 const pause={...input,status:'PAUSED',expectedPreviousEventId:a.alerts[0].lastEventId};await set(pm,siteId,pause);
 const paused=await read(store);assert.equal(paused.alerts[0].status,'PAUSED');assert.equal(paused.alerts[0].version,2);assert.equal(paused.alerts[0].shortage,'0.0000');assert.equal(paused.alerts[0].belowMinimum,false);assert.deepEqual(await read(store,secondSiteId),b);await verifyPortfolio(1,1);
 const rows=await auditRows();assert.equal(rows.length,3);
 for(const row of rows){assert.equal(row.actorUserId,pm.id);assert.equal(row.action,'SET');assert.equal(row.newValues.effect,'ALERT_POLICY_ONLY_NO_STOCK_OR_FINANCE_POSTING');assert.equal(row.newValues.projectId,projectId);assert.equal(row.newValues.warehouseId,row.entityId);}
 const tail=rows.find(row=>row.id===paused.alerts[0].lastEventId);assert.equal(tail.newValues.previousEventId,a.alerts[0].lastEventId);assert.equal(tail.newValues.version,2);
 await set(pm,siteId,pause,409,'STOCK_MINIMUM_STALE_VERSION');
 await revokeMembership();await call(pm,site(siteId),{status:403,code:'PROJECT_ACCESS_DENIED'});await set(pm,siteId,{...pause,expectedPreviousEventId:tail.id},403,'PROJECT_ACCESS_DENIED');assert.deepEqual((await call(pm,portfolio)).projects,[]);
 assert.deepEqual(await read(store),paused);assert.deepEqual(await auditRows(),rows);assert.deepEqual(await physicalSnapshot(),before);
 return {policies:2,events:3,stockEffect:false,financeEffect:false};
}
