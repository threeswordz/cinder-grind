// DATA01/02 disposable PostgreSQL transaction binding. No CLI and no writer
// implementation: the Coordinator must supply canonical transaction-aware
// service primitives preserving live authority and audit in this exact tx.
import {requireFixtureUrl,isDataIntakeFixture,readOwnedMasterSnapshot} from './data-intake-disposable-target.mjs';
import {executeSyntheticMasterTransaction} from './data-master-transaction.mjs';
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const hold=()=>({status:'HOLD',code:'DISPOSABLE_CANONICAL_TRANSACTION_HOLD',actualImport:false,productionAuthorized:false});
export async function executeOwnedCanonicalMasterTransaction(input,{prisma,canonicalCreate}={}){
 try{
  const {url,identity,companyCode,expectedCompanyId,...plan}=structuredClone(input);
  if(typeof identity!=='string'||!/^[a-f0-9]{32}$/u.test(identity)||typeof expectedCompanyId!=='string'||!UUID.test(expectedCompanyId)||typeof canonicalCreate!=='function')return hold();
  requireFixtureUrl(url,identity);
  const adapter={transaction:fn=>prisma.$transaction(async tx=>{
   let readBound=false;
   return fn({
    proveFixture:async()=>({identity,companyCode,disposable:await isDataIntakeFixture(tx,identity)}),
    snapshot:async scope=>{
     if(scope!==companyCode)throw Error('SCOPE');
     const result=await readOwnedMasterSnapshot(tx,identity,companyCode,expectedCompanyId);
     if(result.hold)throw Error('SNAPSHOT');
     readBound=true;return result.target;
    },
    create:async(kind,row,scope)=>{
     if(!readBound||scope!==companyCode||row.companyCode!==companyCode)throw Error('SCOPE');
     // The service must revalidate the live actor/permissions and record its
     // canonical audit using tx. Never wrap independently committing methods.
     return canonicalCreate({tx,kind,row,companyCode,companyId:expectedCompanyId});
    },
   });
  },{isolationLevel:'Serializable'})};
  return await executeSyntheticMasterTransaction({...plan,identity,companyCode},adapter);
 }catch{return hold();}
}
