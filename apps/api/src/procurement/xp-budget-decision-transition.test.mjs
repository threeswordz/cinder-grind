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
