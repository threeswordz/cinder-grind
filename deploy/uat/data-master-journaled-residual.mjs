// Round 8: connect the existing staged import receipt to the paired read-only
// residual adapter. Never derive an original audit pin from current DB data.
import {requireFixtureUrl} from './data-intake-disposable-target.mjs';
import {reconstructSyntheticResidual} from './data-master-residual-state.mjs';
import {syntheticReceiptBinding,readSealedSyntheticReceipt} from './data-owned-receipt-journal.mjs';
import {pinOwnedResidualReadback,reconcileOwnedResidualReadback} from './data-master-residual-owned-readback.mjs';
const SHA=/^[a-f0-9]{64}$/u;
const need=v=>{if(!v)throw Error('SYNTHETIC_JOURNALED_RESIDUAL_HOLD');};
const hold=()=>({status:'HOLD',code:'SYNTHETIC_JOURNALED_RESIDUAL_HOLD',actualImport:false,deferredWritesAuthorized:false,productionAuthorized:false});
const fields=['companyKey','companyCode','expectedCompanyId','source','before','expectedStageFingerprint','actorId','correlationId','workspace'];
export async function reconcileJournaledOwnedResidualReadback(input,{prisma}={}){
 try{
  const {identity,url,scopes,expectedScopeFingerprint}=structuredClone(input);
  need(process.env.NODE_ENV==='test'&&url===process.env.DATA_INTAKE_FIXTURE_DATABASE_URL&&typeof identity==='string'&&/^[a-f0-9]{32}$/u.test(identity)&&typeof expectedScopeFingerprint==='string'&&SHA.test(expectedScopeFingerprint));requireFixtureUrl(url,identity);
  need(Array.isArray(scopes)&&scopes.length===2&&scopes.every(s=>s&&Object.keys(s).length===fields.length&&fields.every(k=>Object.hasOwn(s,k))));
  for(const k of ['companyKey','companyCode','expectedCompanyId','correlationId'])need(new Set(scopes.map(s=>s[k])).size===2);
  const pinned=[];
  for(const {workspace,...scope} of scopes){
   const {plan}=reconstructSyntheticResidual({...scope,identity});
   const binding=syntheticReceiptBinding({identity,expectedCompanyId:scope.expectedCompanyId,expectedOwnedPlanFingerprint:plan.ownedStagePlanFingerprint,expectedPlanFingerprint:plan.stage.planFingerprint,receipt:plan.stage},{auth:{userId:scope.actorId},correlationId:scope.correlationId},scope.expectedStageFingerprint);need(binding);
   const receipt=await readSealedSyntheticReceipt({workspace,binding});need(receipt.status==='SYNTHETIC_SEALED_RECEIPT_READ');
   pinned.push({...scope,expectedAuditFingerprint:receipt.auditFingerprint});
  }
  // The original scope fingerprint must come from the independently retained
  // successful write receipts. Do not issue a new pin from the journal today.
  need(pinOwnedResidualReadback({identity,scopes:pinned})===expectedScopeFingerprint);
  const result=await reconcileOwnedResidualReadback({identity,url,scopes:pinned,expectedScopeFingerprint},{prisma});need(result.status==='SYNTHETIC_OWNED_RESIDUAL_RECONCILED'&&result.originalStageAuditVerified===true&&result.scopeFingerprint===expectedScopeFingerprint);
  return {...result,journalReceiptsVerified:true};
 }catch{return hold();}
}
