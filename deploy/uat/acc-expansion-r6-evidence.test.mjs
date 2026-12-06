import test from 'node:test';
import {apMatch,assertReplay} from '../../apps/api/src/accounting/acc02-three-way-evidence.mjs';
import {assetEvidence} from '../../apps/api/src/accounting/acc06-asset-register-evidence.mjs';
function apFixture(){
 const scope={companyId:'c',projectId:'p',supplierId:'s',currencyCode:'THB'};
 return {snapshotId:'snapshot1',invoice:{...scope,id:'inv',sourceVersion:'iv1',state:'DRAFT',totalAmount:'10.01',lines:[{id:'l1',invoiceId:'inv',companyId:'c',projectId:'p',poLineId:'pl',receiptItemId:'ri',amount:'5.00'},{id:'l2',invoiceId:'inv',companyId:'c',projectId:'p',poLineId:'pl',receiptItemId:'ri',amount:'5.01'}]},poLines:[{...scope,id:'pl',poId:'po',sourceVersion:'pv1',scopeKind:'SINGLE_PROJECT',uomId:'u',materialId:'m',quantity:'3.0000',unitPrice:'5.0050',amount:'15.01500000'}],receiptItems:[{...scope,id:'ri',receiptId:'gr',poLineId:'pl',poId:'po',sourceVersion:'rv1',uomId:'u',materialId:'m',quantity:'2',posted:true,reversed:false}]};
}
function assetFixture(){
 const v={companyId:'c',equipmentId:'e',equipmentCode:'CG12345',purchaseDate:'2026-01-01',acquisitionValueTHB:'100.05',evidenceReference:'receipt-a',recordedByUserId:'u',reason:'initial',recordedBaseLocation:'warehouse',createdAt:'2026-01-01T10:00:00.000Z'};
 return {snapshotId:'s',companyId:'c',equipmentId:'e',equipmentCode:'CG12345',currentVersionId:'v2',versions:[{...v,id:'v2',version:2,previousVersionId:'v1',acquisitionValueTHB:'100.06',reason:'correction'},{...v,id:'v1',version:1,previousVersionId:null}]};
}
function eq(a,b){if(JSON.stringify(a)!==JSON.stringify(b))throw Error('assertion: '+JSON.stringify(a)+' != '+JSON.stringify(b))}
function throws(fn,code){let error;try{fn()}catch(e){error=e}if(error?.message!==code)throw Error('expected '+code+', got '+error?.message)}
function freeze(x){if(x&&typeof x==='object'){Object.values(x).forEach(freeze);Object.freeze(x)}return x}
function apInvalid(edit){const s=apFixture();edit(s);throws(()=>apMatch(s),'ACC02_EVIDENCE_INVALID')}
function assetInvalid(edit){const s=assetFixture();edit(s);throws(()=>assetEvidence(s),'ACC06_EVIDENCE_INVALID')}
test("AP exact satang and eight-decimal product; receipt counted once",()=>{const e=apMatch(apFixture());eq(e.invoiceTotal,'10.01');eq(e.comparisons[0].linkedPostedQuantity,'2.0000');eq(e.comparisons[0].invoiceMinusLinkedValue,'0.00000000');eq(e.invoiceQuantityAvailable,false);eq(e.matchApproved,false);eq(e.liabilityRecognized,false)});
test("AP deterministic order and no mutation on frozen source",()=>{const s=apFixture(),before=JSON.stringify(s);const e=apMatch(freeze(s));eq(JSON.stringify(s),before);const t=apFixture();t.invoice.lines.reverse();eq(apMatch(t),e)});
test("AP reversed receipt excluded without liability conclusion",()=>{const s=apFixture();s.receiptItems[0].reversed=true;const e=apMatch(s);eq(e.comparisons[0].linkedPostedQuantity,'0.0000');eq(e.comparisons[0].invoiceMinusLinkedValue,'10.01000000');eq(e.rows[0].linkEvidence,'RECEIPT_NOT_CURRENTLY_POSTED')});
test("AP unposted receipt evidence only",()=>{const s=apFixture();s.receiptItems[0].posted=false;eq(apMatch(s).comparisons[0].linkedPostedQuantity,'0.0000')});
test("AP GR-only link derives PO source without guessing quantity",()=>{const s=apFixture();s.invoice.lines.forEach(l=>l.poLineId=null);eq(apMatch(s).rows[0].poLineId,'pl')});
test("AP PO-only evidence does not infer receipt",()=>{const s=apFixture();s.invoice.lines.forEach(l=>l.receiptItemId=null);s.receiptItems=[];eq(apMatch(s).rows[0].linkEvidence,'PO_ONLY')});
test("AP unlinked amount preserved as unmatched evidence",()=>{const s=apFixture();s.invoice.lines.forEach(l=>{l.poLineId=null;l.receiptItemId=null});s.receiptItems=[];s.poLines=[];eq(apMatch(s).rows[0].linkEvidence,'UNLINKED')});
test("AP header reconciliation mismatch",()=>apInvalid(s=>s.invoice.totalAmount='10.02'));
test("AP rejects duplicate invoice row",()=>apInvalid(s=>s.invoice.lines.push(s.invoice.lines[0])));
test("AP rejects duplicate receipt row",()=>apInvalid(s=>s.receiptItems.push(s.receiptItems[0])));
test("AP rejects duplicate PO row",()=>apInvalid(s=>s.poLines.push(s.poLines[0])));
test("AP rejects foreign project",()=>apInvalid(s=>s.receiptItems[0].projectId='other'));
test("AP rejects foreign supplier",()=>apInvalid(s=>s.poLines[0].supplierId='other'));
test("AP rejects foreign invoice line company",()=>apInvalid(s=>s.invoice.lines[0].companyId='other'));
test("AP rejects unsupported currency",()=>apInvalid(s=>s.invoice.currencyCode='USD'));
test("AP rejects cross-project PO until approved adapter",()=>apInvalid(s=>s.poLines[0].scopeKind='MULTI_PROJECT'));
test("AP rejects receipt UOM mismatch",()=>apInvalid(s=>s.receiptItems[0].uomId='other'));
test("AP rejects receipt material mismatch",()=>apInvalid(s=>s.receiptItems[0].materialId='other'));
test("AP rejects receipt PO mismatch",()=>apInvalid(s=>s.receiptItems[0].poId='other'));
test("AP rejects missing pinned receipt",()=>apInvalid(s=>s.receiptItems=[]));
test("AP rejects missing pinned PO",()=>apInvalid(s=>s.poLines=[]));
test("AP rejects extra unreferenced source",()=>apInvalid(s=>s.poLines.push({...s.poLines[0],id:'extra'})));
test("AP rejects invalid PO amount product",()=>apInvalid(s=>s.poLines[0].amount='15.01500001'));
test("AP rejects floating input",()=>apInvalid(s=>s.invoice.lines[0].amount=5));
test("AP rejects excessive amount scale",()=>apInvalid(s=>s.invoice.lines[0].amount='5.001'));
test("AP rejects inconsistent reversed state",()=>apInvalid(s=>{s.receiptItems[0].posted=false;s.receiptItems[0].reversed=true}));
test("AP over-receipt is observed not approved",()=>{const s=apFixture();s.receiptItems[0].quantity='4';const e=apMatch(s);eq(e.comparisons[0].linkedQuantityMinusOrder,'1.0000');eq(e.matchApproved,false)});
test("AP exact replay rejects changed source pin; failed replay leaves evidence untouched",()=>{const s=apFixture(),e=freeze(apMatch(s)),before=JSON.stringify(e);eq(assertReplay(apMatch,s,e),e);s.poLines[0].sourceVersion='pv2';throws(()=>assertReplay(apMatch,s,e),'ACC_EXPANSION_EVIDENCE_CHANGED');eq(JSON.stringify(e),before)});
test("asset version chain and acquisition basis",()=>{const e=assetEvidence(assetFixture());eq(e.history.map(x=>x.id),['v1','v2']);eq(e.current.acquisitionValueTHB,'100.06');eq(e.invoiceVerified,false);eq(e.depreciationCalculated,false)});
test("asset frozen input deterministic replay",()=>{const s=assetFixture(),before=JSON.stringify(s);const e=assetEvidence(freeze(s));eq(JSON.stringify(s),before);const t=assetFixture();t.versions.reverse();eq(assertReplay(assetEvidence,t,e),e)});
test("asset null value retained not zero",()=>{const s=assetFixture();s.versions[0].acquisitionValueTHB=null;eq(assetEvidence(s).current.acquisitionValueTHB,null)});
test("asset empty register not invented",()=>{const s=assetFixture();s.versions=[];s.currentVersionId=null;eq(assetEvidence(s).current,null)});
test("asset stale head rejected",()=>assetInvalid(s=>s.currentVersionId='v1'));
test("asset version gap rejected",()=>assetInvalid(s=>s.versions[0].version=3));
test("asset predecessor mismatch rejected",()=>assetInvalid(s=>s.versions[0].previousVersionId='x'));
test("asset duplicate ID rejected",()=>assetInvalid(s=>s.versions[0].id='v1'));
test("asset foreign company rejected",()=>assetInvalid(s=>s.versions[0].companyId='other'));
test("asset foreign equipment rejected",()=>assetInvalid(s=>s.versions[0].equipmentId='other'));
test("asset code mismatch rejected",()=>assetInvalid(s=>s.versions[0].equipmentCode='CG99999'));
test("asset invalid date rejected",()=>assetInvalid(s=>s.versions[0].purchaseDate='2026-02-30'));
test("asset amount precision rejected",()=>assetInvalid(s=>s.versions[0].acquisitionValueTHB='100.001'));
test("asset missing evidence reference rejected",()=>assetInvalid(s=>s.versions[0].evidenceReference=''));
test("asset same-version altered amount replay denied without evidence change",()=>{const s=assetFixture(),e=freeze(assetEvidence(s)),before=JSON.stringify(e);s.versions[0].acquisitionValueTHB='101';throws(()=>assertReplay(assetEvidence,s,e),'ACC_EXPANSION_EVIDENCE_CHANGED');eq(JSON.stringify(e),before)});
test("asset canonical reason up to 1000 characters retained",()=>{const s=assetFixture();s.versions[0].reason='r'.repeat(1000);eq(assetEvidence(s).current.reason.length,1000)});
test("asset oversized reason rejected",()=>assetInvalid(s=>s.versions[0].reason='r'.repeat(1001)));
test("asset nullable base location preserved",()=>{const s=assetFixture();s.versions[0].recordedBaseLocation=null;eq(assetEvidence(s).current.recordedBaseLocation,null)});
test("asset base location length checked",()=>assetInvalid(s=>s.versions[0].recordedBaseLocation='x'.repeat(301)));
test("asset invalid source timestamp rejected",()=>assetInvalid(s=>s.versions[0].createdAt='2026-02-30T10:00:00.000Z'));
test("asset base location drift changes replay",()=>{const s=assetFixture(),e=freeze(assetEvidence(s));s.versions[0].recordedBaseLocation='site';throws(()=>assertReplay(assetEvidence,s,e),'ACC_EXPANSION_EVIDENCE_CHANGED')});
test("asset timestamp drift changes replay",()=>{const s=assetFixture(),e=freeze(assetEvidence(s));s.versions[0].createdAt='2026-01-01T10:00:00.001Z';throws(()=>assertReplay(assetEvidence,s,e),'ACC_EXPANSION_EVIDENCE_CHANGED')});
