// Synthetic staged write path; uses only the existing owned canonical service.
import {buildStagedMasterWriteRequest} from './data-master-staged-plan.mjs';
import {executeAuditedOwnedCanonicalMasterServiceTransaction} from './data-master-pg-transaction.mjs';
import {syntheticReceiptBinding,runSyntheticReceiptJournal} from './data-owned-receipt-journal.mjs';
import {requireFixtureUrl,isDataIntakeFixture} from './data-intake-disposable-target.mjs';
import {assertOwnedMasterIncidentEdges} from './data-master-residual-owned-readback.mjs';
const hold=()=>({status:'HOLD',code:'SYNTHETIC_STAGED_SERVICE_HOLD',actualImport:false,productionAuthorized:false});
export async function executeJournaledStagedMasterImport(input,{master,context,workspace}={}){
 try{
  const args=structuredClone(input),ctx=structuredClone(context);
  if(!args||args.expectedAuditFingerprint!==undefined||typeof master?.withOwnedCanonicalMasterCreateTransaction!=='function'||ctx?.auth?.companyId!==args.expectedCompanyId||process.env.NODE_ENV!=='test'||process.env.DATA_INTAKE_CANONICAL_IMPORT_TEST!=='YES'||args.url!==process.env.DATA_INTAKE_FIXTURE_DATABASE_URL)return hold();
  requireFixtureUrl(args.url,args.identity);
  const request=buildStagedMasterWriteRequest(args);if(!request)return hold();
  request.url=args.url;
  const binding=syntheticReceiptBinding(request,ctx,args.expectedStageFingerprint);if(!binding)return hold();
  // Preserve the service-owned Serializable transaction and canonical audit path.
  // The scoped forward projection alone cannot detect foreign reverse links.
  // Check both before the first write and after the audited callback, before
  // the service commits. A failure throws inside the same transaction.
  const guarded={withOwnedCanonicalMasterCreateTransaction:(boundContext,target,work)=>master.withOwnedCanonicalMasterCreateTransaction(boundContext,target,async({tx,canonicalCreate})=>{
   if(target.identity!==args.identity||target.companyId!==args.expectedCompanyId||target.companyCode!==args.companyCode||!await isDataIntakeFixture(tx,args.identity))throw Error('SYNTHETIC_STAGED_INCIDENT_HOLD');
   await assertOwnedMasterIncidentEdges(tx,target.companyId);
   const value=await work({tx,canonicalCreate});
   await assertOwnedMasterIncidentEdges(tx,target.companyId);
   return value;
  })};
  const result=await runSyntheticReceiptJournal({workspace,binding,execute:pin=>executeAuditedOwnedCanonicalMasterServiceTransaction({...request,...(pin===undefined?{}:{expectedAuditFingerprint:pin})},{master:guarded,context:ctx})});
  if(result.status==='HOLD')return result;
  return {...result,stageFingerprint:args.expectedStageFingerprint,deferredInsertCount:args.plan.deferredInsertCount,deferredWritesAuthorized:false};
 }catch{return hold();}
}
