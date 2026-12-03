// DATA01/02 disposable PostgreSQL transaction binding. The explicit service
// path owns the actual authority/transaction boundary; the recording seam is
// retained for contract tests. Neither exposes a CLI or production writer.
import {requireFixtureUrl,isDataIntakeFixture,readOwnedMasterSnapshot} from './data-intake-disposable-target.mjs';
import {executeSyntheticMasterTransaction} from './data-master-transaction.mjs';
import {acceptsOwnedCanonicalPlan} from './data-owned-canonical-pin.mjs';
import {withOwnedCanonicalAuditProof} from './data-owned-audit-bound.mjs';
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const hold=()=>({status:'HOLD',code:'DISPOSABLE_CANONICAL_TRANSACTION_HOLD',actualImport:false,productionAuthorized:false});

async function executeOwned(input,open){
 try{
  const {url,identity,companyCode,expectedCompanyId,...plan}=structuredClone(input);
  if(typeof identity!=='string'||!/^[a-f0-9]{32}$/u.test(identity)||typeof expectedCompanyId!=='string'||!UUID.test(expectedCompanyId)||typeof companyCode!=='string'||!/^SYN_[A-Z0-9_]{1,46}$/u.test(companyCode)||typeof open!=='function')return hold();
  requireFixtureUrl(url,identity);
  const target={identity,companyCode,companyId:expectedCompanyId};
  const adapter={transaction:fn=>open(target,async(tx,canonicalCreate)=>{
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
     return canonicalCreate(kind,row);
    },
   });
  })};
  return await executeSyntheticMasterTransaction({...plan,identity,companyCode},adapter);
 }catch{return hold();}
}

// Recording seam for the existing adapter contract tests. Never a real writer.
export async function executeOwnedCanonicalMasterTransaction(input,{prisma,canonicalCreate}={}){
 if(typeof canonicalCreate!=='function'||typeof prisma?.$transaction!=='function')return hold();
 return executeOwned(input,(target,work)=>prisma.$transaction(tx=>work(tx,(kind,row)=>canonicalCreate({tx,kind,row,companyCode:target.companyCode,companyId:target.companyId})),{isolationLevel:'Serializable'}));
}

// Actual internal MasterDataService path; the service owns its transaction,
// fixture identity, fresh authority and scoped canonical audit writes. Do not
// call the public independently committing create methods from this callback.
export async function executeOwnedCanonicalMasterServiceTransaction(input,{master,context}={}){
 if(!acceptsOwnedCanonicalPlan(input)||typeof master?.withOwnedCanonicalMasterCreateTransaction!=='function'||!context?.auth||
    context.auth.companyId!==input?.expectedCompanyId||
    process.env.NODE_ENV!=='test'||process.env.DATA_INTAKE_CANONICAL_IMPORT_TEST!=='YES'||
    input?.url!==process.env.DATA_INTAKE_FIXTURE_DATABASE_URL)return hold();
 return executeOwned(input,(target,work)=>master.withOwnedCanonicalMasterCreateTransaction(context,target,({tx,canonicalCreate})=>work(tx,canonicalCreate)));
}

// Additional owned fixture path: require independently retained audit evidence
// on replay. Preserve the existing accepted canonical adapter and its callers.
export async function executeAuditedOwnedCanonicalMasterServiceTransaction(input,{master,context}={}){
 try{
  const plan=structuredClone(input),ctx=structuredClone(context);
  if(typeof master?.withOwnedCanonicalMasterCreateTransaction!=='function')return hold();
  const audited={withOwnedCanonicalMasterCreateTransaction:(boundContext,target,work)=>master.withOwnedCanonicalMasterCreateTransaction(boundContext,target,({tx,canonicalCreate})=>withOwnedCanonicalAuditProof({tx,canonicalCreate,context:boundContext,plan,work}))};
  return await executeOwnedCanonicalMasterServiceTransaction(plan,{master:audited,context:ctx});
 }catch{return hold();}
}
