/** Retry only a database-confirmed rollback; never retry an uncertain commit.
 * The caller must open a fresh transaction and re-read actor/workflow every time. */
export type RollbackCode={code:string;sqlState?:string};
export function isHrRequestRollback(error:RollbackCode) {
  return error.code==='P2034'||error.code==='P2002'||error.code==='P2010'&&['40001','40P01'].includes(error.sqlState??'');
}
export async function runHrRequestTransaction<T>(attempt:()=>Promise<T>,classify:(error:unknown)=>RollbackCode|null,exhausted:()=>never) {
  for(let i=0;i<4;i++){
    try{return await attempt();}catch(error){
      const classified=classify(error);
      if(!classified||!isHrRequestRollback(classified))throw error;
      if(i===3)return exhausted();
    }
  }
  return exhausted();
}
