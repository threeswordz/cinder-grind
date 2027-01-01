import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validD02DecisionTransition as valid} from './xp-budget-decision-transition.ts';
const exposure=(remaining,pending,actual='10',budget='100',total=(BigInt(remaining)+BigInt(pending)+BigInt(actual)).toString())=>({
 approvedBudget:budget,recognizedActual:actual,remainingCommitment:remaining,pendingReservation:pending,exposure:total,
});
const project=(e,category='one')=>({projectId:'project',...e,categories:[{category,...e}]});
const from=(e)=>[project(e)];
test('approval atomically exchanges reserved increment for current commitment',()=>{
 assert.equal(valid(from(exposure('40','20')),from(exposure('60','0')),'AMENDMENT_APPROVAL'),true);
 assert.equal(valid(from(exposure('40','20')),from(exposure('61','0')),'AMENDMENT_APPROVAL'),false);
 assert.equal(valid(from(exposure('40','20')),from(exposure('40','21')),'AMENDMENT_APPROVAL'),false);
});
test('cancellation releases pending or approved commitment; rejection retains approved commitment',()=>{
 assert.equal(valid(from(exposure('40','20')),from(exposure('40','0')),'CANCELLATION'),true);
 assert.equal(valid(from(exposure('40','20')),from(exposure('0','0')),'CANCELLATION'),true);
 assert.equal(valid(from(exposure('40','20')),from(exposure('41','0')),'CANCELLATION'),false);
 assert.equal(valid(from(exposure('40','20')),from(exposure('39','0')),'REJECTION'),false);
 assert.equal(valid(from(exposure('40','20')),from(exposure('40','0')),'REJECTION'),true);
});
test('actual, budget and category/project substitution cannot be concealed in aggregate',()=>{
 const before=project(exposure('40','20'));
 assert.equal(valid([before],from(exposure('40','0','11')),'CANCELLATION'),false);
 assert.equal(valid([before],from(exposure('40','0','10','101')),'CANCELLATION'),false);
 assert.equal(valid([before],[project(exposure('40','0'),'two')],'CANCELLATION'),false);
 assert.equal(valid([before],[{...before,projectId:'other'}],'CANCELLATION'),false);
 assert.equal(valid([before],[{...before,categories:[before.categories[0],before.categories[0]]}],'CANCELLATION'),false);
});
test('exact decimal comparisons reject malformed amounts and fractional excess',()=>{
 const before=project(exposure('40','20'));
 assert.equal(valid([before],[project(exposure('60','0','10','100','70.00000000000000000001'))],'AMENDMENT_APPROVAL'),false);
 assert.equal(valid([before],[project(exposure('60','0','10','100','70.000'))],'AMENDMENT_APPROVAL'),true);
 assert.equal(valid([before],[project(exposure('60','0','10','100','NaN'))],'AMENDMENT_APPROVAL'),false);
});

test('internally inconsistent totals or omitted category exposure cannot authorize a terminal decision',()=>{
 const before=project(exposure('40','20'));
 const replaced=project(exposure('61','0','10','100','70'));
 assert.equal(valid([before],[replaced],'AMENDMENT_APPROVAL'),false);
 const after=project(exposure('60','0'));
 assert.equal(valid([before],[{...after,categories:[{...after.categories[0],remainingCommitment:'59',exposure:'69'}]}],'AMENDMENT_APPROVAL'),false);
 assert.equal(valid([{...before,projectId:''}],[{...after,projectId:''}],'AMENDMENT_APPROVAL'),false);
 const over=project(exposure('90','20'));
 assert.equal(valid([over],[after],'CANCELLATION'),false);
});

import {validD02PoFamilyTransition as family} from './xp-budget-decision-transition.ts';
const head=(poNumber,orderId,revisionNo,cancelled=false)=>({poNumber,orderId,revisionNo,cancelled,currencyCode:'THB',lineCount:1,approvalInstanceId:'approval-'+orderId});
const commitment=(orderId,revisionNo,amount,award='award')=>({orderId,revisionNo,projectId:'project',currencyCode:'THB',quotationAwardId:award,line:{id:'line-'+orderId,amount,wbsId:'wbs',costCodeId:'materials'}});
const unrelated=head('Q','q',0),unrelatedLine=commitment('q',0,'90','other-award');
const snap=(h,lines)=>({familyHeads:[h,unrelated],commitments:[...lines,unrelatedLine],affectedProjectIds:['project'],budgets:[{id:'budget',projectId:'project',revisionNo:0,currencyCode:'THB'}]});
const prior=head('P','p0',0),replacement=head('P','p1',1);
const priorSnapshot=snap(prior,[commitment('p0',0,'120')]);
test('PO source lineage permits only immediate selected amendment and retains unrelated commitments',()=>{
 const next=snap(replacement,[commitment('p1',1,'96')]);
 assert.equal(family(priorSnapshot,next,'p1','AMENDMENT_APPROVAL'),true);
 assert.equal(family(priorSnapshot,snap(replacement,[commitment('p1',1,'140')]),'p1','AMENDMENT_APPROVAL'),true);
 assert.equal(family(priorSnapshot,next,'q','AMENDMENT_APPROVAL'),false);
 assert.equal(family(priorSnapshot,snap({...replacement,revisionNo:2},[commitment('p1',2,'96')]),'p1','AMENDMENT_APPROVAL'),false);
 assert.equal(family(priorSnapshot,snap({...replacement,approvalInstanceId:prior.approvalInstanceId},[commitment('p1',1,'96')]),'p1','AMENDMENT_APPROVAL'),false);
 assert.equal(family(priorSnapshot,{...next,commitments:[next.commitments[0],{...unrelatedLine,line:{...unrelatedLine.line,amount:'66'}}]},'p1','AMENDMENT_APPROVAL'),false);
 assert.equal(family(priorSnapshot,snap(replacement,[{...commitment('p1',1,'96'),line:{...commitment('p1',1,'96').line,costCodeId:'other'}}]),'p1','AMENDMENT_APPROVAL'),false);
});
test('protected cancellation cannot revive an older revision or release another family',()=>{
 const cancelled=snap({...replacement,cancelled:true},[]),before=snap(replacement,[commitment('p1',1,'96')]);
 assert.equal(family(before,cancelled,'p1','CANCELLATION'),true);
 assert.equal(family(before,snap({...prior,cancelled:true},[]),'p1','CANCELLATION'),false);
 assert.equal(family(before,{...cancelled,commitments:[]},'p1','CANCELLATION'),false);
 assert.equal(family(before,snap({...replacement,cancelled:true},[commitment('p1',1,'96')]),'p1','CANCELLATION'),false);
 assert.equal(family(before,{...cancelled,affectedProjectIds:['foreign']},'p1','CANCELLATION'),false);
});

import {validD02PoRejectionTransition as rejection} from './xp-budget-decision-transition.ts';
test('direct rejection retains every approved source, including the predecessor',()=>{
 assert.equal(rejection(priorSnapshot,JSON.parse(JSON.stringify(priorSnapshot)),'p1'),true);
 assert.equal(rejection(priorSnapshot,priorSnapshot,'p0'),false);
 assert.equal(rejection(priorSnapshot,priorSnapshot,''),false);
 assert.equal(rejection(priorSnapshot,snap(replacement,[commitment('p1',1,'96')]),'p1'),false);
 assert.equal(rejection(priorSnapshot,snap(prior,[commitment('p0',0,'119')]),'p1'),false);
 assert.equal(rejection(priorSnapshot,{...priorSnapshot,affectedProjectIds:['foreign']},'p1'),false);
 assert.equal(rejection({...priorSnapshot,budgets:[{id:'b1'}]},{...priorSnapshot,budgets:[{id:'b2'}]},'p1'),false);
});

import {validD02CoveredCertificationSubmission as coveredCertification} from './xp-budget-decision-transition.ts';
test('covered certification submission cannot create, release or move cost exposure',()=>{
 const before=from(exposure('40','20'));
 assert.equal(coveredCertification(before,before),true);
 assert.equal(coveredCertification(before,from(exposure('40','0'))),false);
 assert.equal(coveredCertification(before,from(exposure('41','20'))),false);
 assert.equal(coveredCertification(before,from(exposure('30','20','20'))),false);
 assert.equal(coveredCertification(before,[project(exposure('40','20'),'other')]),false);
 assert.equal(coveredCertification(before,from(exposure('40','20','10','101'))),false);
 assert.equal(coveredCertification([],[]),false);
});

import {validD06ReviewedBudgetRevision as reviewed} from './xp-budget-decision-transition.ts';
const revision=(id,revisionNo,projectId='project')=>({id,revisionNo,projectId,currencyCode:'THB'});
const initialRevision={...priorSnapshot,budgets:[revision('budget-1',1)]};
const newRevision={...priorSnapshot,budgets:[revision('budget-2',2)]};
test('reviewed revision changes the exact selected budget but no exposure',()=>{
 const before=from(exposure('40','20','10','100'));
 const after=from(exposure('40','20','10','125'));
 assert.equal(reviewed(initialRevision,newRevision,before,after,'budget-2'),true);
 assert.equal(reviewed(initialRevision,newRevision,before,after,'wrong'),false);
 assert.equal(reviewed(initialRevision,{...newRevision,budgets:[revision('budget-2',0)]},before,after,'budget-2'),false);
 assert.equal(reviewed(initialRevision,{...newRevision,commitments:[]},before,after,'budget-2'),false);
 assert.equal(reviewed(initialRevision,newRevision,before,from(exposure('40','20','10','60')),'budget-2'),false);
});
test('budget revision cannot move or release obligations into newly revised categories',()=>{
 const before=from(exposure('40','20'));
 const after=from(exposure('40','20','10','125'));
 assert.equal(reviewed(initialRevision,newRevision,before,from(exposure('39','20','10','125')),'budget-2'),false);
 assert.equal(reviewed(initialRevision,newRevision,before,from(exposure('39','20','11','125')),'budget-2'),false);
 assert.equal(reviewed(initialRevision,newRevision,before,[project(exposure('40','20','10','125'),'other')],'budget-2'),false);
 const extra={...after[0],approvedBudget:'135',categories:[...after[0].categories,{category:'empty',...exposure('0','0','0','10')}]};
 assert.equal(reviewed(initialRevision,newRevision,before,[extra],'budget-2'),true);
 assert.equal(reviewed(initialRevision,newRevision,[extra],after,'budget-2'),true);
});
test('other project approved source and exposure cannot be substituted',()=>{
 const old={...initialRevision,budgets:[...initialRevision.budgets,revision('other-1',1,'other')]};
 const next={...newRevision,budgets:[...newRevision.budgets,revision('other-1',1,'other')]};
 const other={...project(exposure('10','0','0','100')),projectId:'other'};
 const before=[...from(exposure('40','20')),other],after=[...from(exposure('40','20','10','125')),other];
 assert.equal(reviewed(old,next,before,after,'budget-2'),true);
 assert.equal(reviewed(old,{...next,budgets:[revision('budget-2',2),revision('other-2',2,'other')]},before,after,'budget-2'),false);
 assert.equal(reviewed(old,next,before,[after[0],{...project(exposure('10','0','0','110')),projectId:'other'}],'budget-2'),false);
});

import {validD04MappedCertificationDecision as mappedCertification} from './xp-budget-decision-transition.ts';
test('covered certification approval moves exactly reviewed allocation to actual, not new exposure',()=>{
 const before=from(exposure('100','0','0','150')),after=from(exposure('60','0','40','150'));
 const allocation=[{category:'one',amount:'40'}];
 assert.equal(mappedCertification(before,after,'project','40',allocation,'APPROVE'),true);
 assert.equal(mappedCertification(before,after,'project','39',allocation,'APPROVE'),false);
 assert.equal(mappedCertification(before,from(exposure('61','0','39','150')),'project','40',allocation,'APPROVE'),false);
 assert.equal(mappedCertification(before,from(exposure('60','1','40','150')),'project','40',allocation,'APPROVE'),false);
 assert.equal(mappedCertification(before,[project(exposure('60','0','40','150'),'other')],'project','40',allocation,'APPROVE'),false);
 assert.equal(mappedCertification(before,after,'project','40',[{category:'other',amount:'40'}],'APPROVE'),false);
 assert.equal(mappedCertification(before,after,'project','40',[{category:'one',amount:'20'},{category:'one',amount:'20'}],'APPROVE'),false);
});
test('covered rejection cannot release commitment or move cost exposure; multi-category approval exact',()=>{
 const before=from(exposure('100','0','0','150')),allocation=[{category:'one',amount:'40'}];
 assert.equal(mappedCertification(before,before,'project','40',allocation,'REJECT'),true);
 assert.equal(mappedCertification(before,from(exposure('60','0','0','150')),'project','40',allocation,'REJECT'),false);
 const a={...project(exposure('100','0','0','150')),categories:[{category:'one',...exposure('60','0','0','90')},{category:'two',...exposure('40','0','0','60')}]};
 const b={...project(exposure('60','0','40','150')),categories:[{category:'one',...exposure('30','0','30','90')},{category:'two',...exposure('30','0','10','60')}]};
 assert.equal(mappedCertification([a],[b],'project','40',[{category:'one',amount:'30'},{category:'two',amount:'10'}],'APPROVE'),true);
 assert.equal(mappedCertification([a],[b],'project','40',[{category:'one',amount:'10'},{category:'two',amount:'30'}],'APPROVE'),false);
});

import {validD02PoDecisionScope as decisionScope} from './xp-budget-decision-transition.ts';
test('PO decision cannot substitute equal-value approved budget evidence or duplicate awards',()=>{
 const after=snap(replacement,[commitment('p1',1,'140')]);
 assert.equal(family(priorSnapshot,{...after,budgets:[{...after.budgets[0],id:'different'}]},'p1','AMENDMENT_APPROVAL'),false);
 const line=commitment('p1',1,'140');
 assert.equal(family(priorSnapshot,snap({...replacement,lineCount:2},[line,{...line,line:{...line.line,id:'another'}}]),'p1','AMENDMENT_APPROVAL'),false);
 assert.equal(family(priorSnapshot,snap(replacement,[{...line,revisionNo:2}]),'p1','AMENDMENT_APPROVAL'),false);
 assert.equal(family(priorSnapshot,snap(replacement,[{...line,line:{...line.line,amount:'NaN'}}]),'p1','AMENDMENT_APPROVAL'),false);
});
test('protected consolidated amendment and cancellation hold unrelated category and Project exposure',()=>{
 const dim=JSON.stringify(['wbs','materials']), other=JSON.stringify(['wbs','other']);
 const a={...project(exposure('50','20','10','200')),categories:[{category:dim,...exposure('40','20','10','100')},{category:other,...exposure('10','0','0','100')}]};
 const b={...project(exposure('70','0','10','200')),categories:[{category:dim,...exposure('60','0','10','100')},{category:other,...exposure('10','0','0','100')}]};
 const foreign={...project(exposure('5','0','0','100'),dim),projectId:'unrelated'};
 const before={...priorSnapshot,affectedProjectIds:['project','unrelated']};
 const after={...snap(replacement,[commitment('p1',1,'140')]),affectedProjectIds:['project','unrelated']};
 assert.equal(decisionScope(before,after,[a,foreign],[b,foreign],'p1','AMENDMENT_APPROVAL'),true);
 const moved={...b,...exposure('69','0','10','200'),categories:[b.categories[0],{category:other,...exposure('9','0','0','100')}]};
 assert.equal(decisionScope(before,after,[a,foreign],[moved,foreign],'p1','AMENDMENT_APPROVAL'),false);
 assert.equal(decisionScope(before,after,[a,foreign],[b,{...project(exposure('4','0','0','100'),dim),projectId:'unrelated'}],'p1','AMENDMENT_APPROVAL'),false);
 const cancelled={...snap({...prior,cancelled:true},[]),affectedProjectIds:['project','unrelated']};
 const afterCancel={...project(exposure('10','0','10','200')),categories:[{category:dim,...exposure('0','0','10','100')},b.categories[1]]};
 assert.equal(decisionScope(before,cancelled,[a,foreign],[afterCancel,foreign],'p0','CANCELLATION'),true);
 assert.equal(decisionScope(before,cancelled,[a,foreign],[afterCancel,{...project(exposure('4','0','0','100'),dim),projectId:'unrelated'}],'p0','CANCELLATION'),false);
});
test('two allocated Projects atomically advance the same family and cannot swap award lineage',()=>{
 const dim=JSON.stringify(['wbs','materials']);
 const two=(order,revision,value)=>({...commitment(order,revision,value,'award-two'),projectId:'second',line:{...commitment(order,revision,value).line,id:'line-second-'+order}});
 const old={...prior,lineCount:2},next={...replacement,lineCount:2};
 const oldSnapshot={...snap(old,[commitment('p0',0,'40'),two('p0',0,'30')]),affectedProjectIds:['project','second']};
 const newSnapshot={...snap(next,[commitment('p1',1,'60'),two('p1',1,'25')]),affectedProjectIds:['project','second']};
 const make=(pid,remaining,pending)=>({...project(exposure(remaining,pending,'0','100'),dim),projectId:pid});
 const before=[make('project','40','20'),make('second','30','0')],after=[make('project','60','0'),make('second','25','0')];
 assert.equal(decisionScope(oldSnapshot,newSnapshot,before,after,'p1','AMENDMENT_APPROVAL'),true);
 const swapped={...newSnapshot,commitments:newSnapshot.commitments.map(c=>c.orderId==='p1'?{...c,projectId:c.projectId==='project'?'second':'project'}:c)};
 assert.equal(decisionScope(oldSnapshot,swapped,before,after,'p1','AMENDMENT_APPROVAL'),false);
 assert.equal(decisionScope(oldSnapshot,newSnapshot,before,[make('project','60','0'),make('second','31','0')],'p1','AMENDMENT_APPROVAL'),false);
});

import {validD02ConsolidatedCancellation as consolidatedCancel} from './xp-budget-consolidated-cancellation.ts';
function v2Cancellation(){
 const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
 const companyId=uuid(1),orderId=uuid(2),sourceProjects=[uuid(3),uuid(4)],maker=uuid(5),pm=uuid(6),ben=uuid(7),caseId=uuid(8);
 const cancelledAt=new Date('2026-12-21T10:00:00.000Z'),orderUpdatedAt='2026-12-21T09:00:00.000Z';
 const evidence='Synthetic supplier consent',reason='PUR10 verified Ben cancellation; supplier evidence: '+evidence;
 const events=['PROPOSE','PM_FORWARD','BEN_APPROVE','FINALIZE'].map((action,i)=>({id:uuid(9+i),action,actorUserId:[maker,pm,ben,ben][i],actorCompanyId:companyId,
  newValues:{schemaVersion:2,scopeKind:'CONSOLIDATED',sourceProjects:[...sourceProjects],caseId,companyId,orderId,poNumber:'PO-T',revisionNo:1,orderUpdatedAt,
   version:i+1,previousEventId:i===0?null:uuid(8+i),makerUserId:maker,pmUserId:i===0?null:pm,benUserId:i<2?null:ben,
   status:['PM_PENDING','BEN_PENDING','BEN_APPROVED','FINALIZED'][i],...(i<3?{effect:'NO_PO_CHANGE',note:'Reviewed evidence'}:
   {effect:'PO_CANCELLED',poCancelled:true,financePosted:false,supplierAgreementEvidence:evidence,supplierAgreed:true,noDepositOrPenalty:true,noDeliveryOrInvoice:true})}}));
 return {companyId,orderId,poNumber:'PO-T',revisionNo:1,sourceProjects,state:'APPROVED',cancelledBy:ben,cancelledAt,reason,events,
  audits:[{actorUserId:ben,actorCompanyId:companyId,oldValues:{lifecycleState:'APPROVED'},newValues:{lifecycleState:'CANCELLED',cancelledAt:cancelledAt.toISOString(),cancellationReason:reason}}]};
}
test('consolidated cancellation requires complete V2 reciprocal evidence with three distinct retained actors',()=>{
 const f=v2Cancellation();assert.equal(consolidatedCancel(f),true);
 assert.equal(consolidatedCancel({...f,events:[...f.events].reverse()}),true);
 assert.equal(consolidatedCancel({...f,events:f.events.slice(0,3)}),false);
 assert.equal(consolidatedCancel({...f,events:[...f.events,f.events[3]]}),false);
 assert.equal(consolidatedCancel({...f,sourceProjects:f.sourceProjects.slice(0,1)}),false);
 assert.equal(consolidatedCancel({...f,state:'CANCELLED'}),false);
 assert.equal(consolidatedCancel({...f,audits:[{...f.audits[0],actorCompanyId:f.sourceProjects[0]}]}),false);
});
test('consolidated cancellation holds V1, changed allocations, stale/forked events, false attestation and actor substitution',()=>{
 for(const change of [v=>{v.schemaVersion=1;v.projectId=v.sourceProjects[0];},v=>{v.sourceProjects.reverse();},v=>{v.previousEventId=null;},
  v=>{v.orderUpdatedAt='2026-12-22T00:00:00.000Z';},v=>{v.financePosted=true;},v=>{v.noDepositOrPenalty=false;},v=>{v.benUserId=v.makerUserId;},
  v=>{v.supplierAgreementEvidence='Other supplier agreement';}]){
  const f=v2Cancellation();change(f.events[3].newValues);assert.equal(consolidatedCancel(f),false);
 }
 const f=v2Cancellation();f.events[1].actorCompanyId=f.sourceProjects[0];assert.equal(consolidatedCancel(f),false);
 const g=v2Cancellation();g.events[1].actorUserId=g.events[0].actorUserId;assert.equal(consolidatedCancel(g),false);
});

import {validD04SubcontractRelease as release} from './xp-budget-decision-transition.ts';
const view=(projectId,rows,totals,otherExposure='[]')=>({projectId,actual:totals[0],remaining:totals[1],otherExposure,
 categories:rows.map(([category,actual,remaining])=>({category,actual,remaining}))});
test('a subcontract release shifts only the target value and lands on the pinned categories',()=>{
 const other=view('other',[['x','5','5']],['5','5']),rows=[['one','0','100']];
 // before totals still contain the target; before categories already exclude it.
 const cases=[[['40','60'],{actual:'40',released:'0',restored:'40'}],[['0','150'],{actual:'0',released:'50',restored:'0'}],
  [['0','90'],{actual:'0',released:'0',restored:'10'}]];
 for(const [totals,shift] of cases){
  const target={projectId:'p',...shift},before=[view('p',rows,totals),other],after=[view('p',rows,['0','100.00']),other];
  assert.equal(release(before,after,target),true);
  assert.equal(release(before,[after[1],after[0]],target),true);
  for(const bad of [
   [view('p',[['one','0','99']],['0','99']),other],[view('p',[['two','0','100']],['0','100']),other],
   [view('p',[['one','0','60'],['two','0','40']],['0','100']),other],[view('p',rows,['0','101']),other],
   [view('p',rows,['0','100'],'["moved"]'),other],[after[0],view('other',[['x','5','4']],['5','4'])],[after[0]],[after[0],after[0]]])
   assert.equal(release(before,bad,target),false,JSON.stringify(bad));
  for(const wrong of [{...target,released:'1'},{...target,actual:'-1'},{...target,actual:'NaN'},{...target,projectId:'absent'},{...target,projectId:'other'},{...target,projectId:''}])
   assert.equal(release(before,after,wrong),false,JSON.stringify(wrong));
 }
});
