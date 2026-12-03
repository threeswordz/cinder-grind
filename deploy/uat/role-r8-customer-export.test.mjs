import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {runCustomerExport} from './role-r8-customer-export.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const roles=['BEN','NANCY','JAI','STORE','PORN'];
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const candidateSha='8f1686643a6541a31e186c664e7178760a0a2cd3',treeSha='ecd41a4075227291b3db02c3e76cf46671f34dc9';
const csv=Buffer.from('\uFEFF"Version","State","Edit","Source revision","Description","Quantity","UOM","Rate","Amount","Currency","Raw quantity","Buffer quantity"\r\n"1","APPROVED","1","SYN","Fixture","2.0000","EA","10.0000","20.00","THB","2.0000","0.0000"\r\n');
const actors=Object.fromEntries(roles.map((r,i)=>[r,uuid(i+1)]));
const sessions=Object.fromEntries(roles.map(r=>[r,'erp_session=synthetic_fixture_'+r]));
const m={candidateSha,treeSha,purpose:'ISOLATED_SYNTHETIC_EXPORT',companyId:uuid(10),projectId:uuid(11),versionId:uuid(12),expectedExportSha256:hash(csv),actors};
const permissions=['budget.cost.full_view','budget.boq.view','budget.revision.view','budget.customer.view'];
const deny={code:'PERMISSION_DENIED',detail:'You do not have permission to perform this action.'};
async function fixture(change={},input={}){
 const calls=[],seen={};const server=createServer((req,res)=>{const role=roles.find(r=>sessions[r]===req.headers.cookie);calls.push([req.method,req.url,role]);const full=role==='BEN'||role==='NANCY';let status=200,headers={'Content-Type':'application/json'},value;
  if(req.url==='/api/v1/auth/me'){seen[role]=(seen[role]??0)+1;value={data:{id:actors[role],companyId:m.companyId,permissions:full?[...permissions]:['budget.quantity.view']}};if(change.actor===role)value.data.id=uuid(99);if(change.drift===role&&seen[role]===2)value.data.permissions.push('other.view');if(change.grant===role)value.data.permissions.push('budget.customer.view');}
  else if(req.url==='/api/v1/budget/customer/projects/'+m.projectId+'/versions/'+m.versionId+'/export'){if(full){headers={'Content-Type':'text/csv; charset=utf-8','Cache-Control':'private, no-store','Content-Disposition':'attachment; filename="customer-boq.csv"'};value=csv;if(change.export===role)value=Buffer.from('wrong');if(change.cache===role)delete headers['Cache-Control'];}else{status=403;value=deny;if(change.denial===role){status=401;value={code:'AUTHENTICATION_REQUIRED'};}if(change.leak===role)value={...deny,data:'PRIVATE_SENTINEL'};if(change.redirect===role){status=302;headers.Location='http://127.0.0.1:1/';}}}else{status=404;value={};}
  res.writeHead(status,headers);res.end(Buffer.isBuffer(value)?value:JSON.stringify(value));});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const manifestBytes=Buffer.from(JSON.stringify(m));try{const report=await runCustomerExport({baseUrl:'http://127.0.0.1:'+server.address().port+'/api/v1',manifestBytes,expectedManifestSha256:hash(manifestBytes),candidateSha,treeSha,sessions,...input});return {report,calls};}finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
}
const reject=async(change,input,code)=>{const {report}=await fixture(change,input);assert.equal(report.status,'BLOCKED');assert.equal(report.reason,'ROLE_R8_'+code);assert.deepEqual(report.evidence,[]);assert.equal(report.acceptedRequirements,0);assert.ok(!JSON.stringify(report).includes('PRIVATE_SENTINEL'));};
test('actual loopback HTTP: two exact exports and three authenticated denials, read only',async()=>{const {report,calls}=await fixture();assert.equal(report.status,'SYNTHETIC_EXPORT_SCENARIO_OBSERVED');assert.deepEqual(report.evidence.map(x=>x.status),[200,200,403,403,403]);assert.equal(report.requests,15);assert.equal(calls.length,15);assert.ok(calls.every(x=>x[0]==='GET'));assert.equal(report.runtimeIdentityVerified,false);assert.equal(report.acceptedRequirements,0);});
test('bad candidate and external digest stop before network',async()=>{for(const input of [{candidateSha:'f'.repeat(40)},{expectedManifestSha256:'f'.repeat(64)}]){const {report,calls}=await fixture({},input);assert.equal(report.status,'BLOCKED');assert.equal(calls.length,0);}});
test('non-loopback and arbitrary path prohibited',async()=>{for(const baseUrl of ['http://example.invalid/api/v1','http://127.0.0.1:9999/admin']){const {report,calls}=await fixture({},{baseUrl});assert.equal(report.reason,'ROLE_R8_LOOPBACK');assert.equal(calls.length,0);}});
test('duplicate sessions rejected before transport',async()=>{const {report,calls}=await fixture({},{sessions:{...sessions,PORN:sessions.BEN}});assert.equal(report.reason,'ROLE_R8_SESSIONS');assert.equal(calls.length,0);});
test('identity swap and unexpected restricted role grant fail closed',async()=>{await reject({actor:'PORN'}, {},'ACTOR');await reject({grant:'JAI'}, {},'AUTHORITY');});
test('exact export bytes and private no-store required',async()=>{await reject({export:'NANCY'}, {},'EXPORT');await reject({cache:'BEN'}, {},'EXPORT');});
test('401 cannot count as business denial and response leak blocks',async()=>{await reject({denial:'STORE'}, {},'DENIAL');await reject({leak:'PORN'}, {},'DENIAL_SHAPE');});
test('authority drift after export discards all positive evidence',async()=>{await reject({drift:'PORN'}, {},'AUTHORITY_DRIFT');});
test('redirect is never followed',async()=>{await reject({redirect:'JAI'}, {},'TRANSPORT');});
