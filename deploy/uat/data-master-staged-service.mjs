// Synthetic staged write path; uses only the existing owned canonical service.
import {buildStagedMasterWriteRequest} from './data-master-staged-plan.mjs';
import {executeAuditedOwnedCanonicalMasterServiceTransaction} from './data-master-pg-transaction.mjs';
import {syntheticReceiptBinding,runSyntheticReceiptJournal} from './data-owned-receipt-journal.mjs';
import {requireFixtureUrl} from './data-intake-disposable-target.mjs';
const hold=()=>({status:'HOLD',code:'SYNTHETIC_STAGED_SERVICE_HOLD',actualImport:false,productionAuthorized:false});
export async function executeJournaledStagedMasterImport(input,{master,context,workspace}={}){
 try{
  const args=structuredClone(input),ctx=structuredClone(context);
  if(!args||args.expectedAuditFingerprint!==undefined||typeof master?.withOwnedCanonicalMasterCreateTransaction!=='function'||ctx?.auth?.companyId!==args.expectedCompanyId||process.env.NODE_ENV!=='test'||process.env.DATA_INTAKE_CANONICAL_IMPORT_TEST!=='YES'||args.url!==process.env.DATA_INTAKE_FIXTURE_DATABASE_URL)return hold();
  requireFixtureUrl(args.url,args.identity);
  const request=buildStagedMasterWriteRequest(args);if(!request)return hold();
  request.url=args.url;
  const binding=syntheticReceiptBinding(request,ctx,args.expectedStageFingerprint);if(!binding)return hold();
  const result=await runSyntheticReceiptJournal({workspace,binding,execute:pin=>executeAuditedOwnedCanonicalMasterServiceTransaction({...request,...(pin===undefined?{}:{expectedAuditFingerprint:pin})},{master,context:ctx})});
  if(result.status==='HOLD')return result;
  return {...result,stageFingerprint:args.expectedStageFingerprint,deferredInsertCount:args.plan.deferredInsertCount,deferredWritesAuthorized:false};
 }catch{return hold();}
}
