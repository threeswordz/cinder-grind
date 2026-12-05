// Only known aborted transaction conditions may instruct a fresh request.
// Do not automatically retry a human action or infer a rollback from a network
// error or a duplicate key. The caller keeps its existing storage cleanup rule.
type KnownError=Readonly<{code:string;meta?:Readonly<Record<string,unknown>>|undefined}>;
export function isXpDispatchTransactionAbort(error:KnownError):boolean{
 return error.code==='P2034'||(error.code==='P2010'&&typeof error.meta?.code==='string'&&
  ['40001','40P01','55P03'].includes(error.meta.code));
}
export async function runXpDispatchOnce<T>(work:()=>Promise<T>,known:(error:unknown)=>KnownError|undefined,retry:()=>Error):Promise<T>{
 try{return await work();}
 catch(error){
  const recognized=known(error);
  if(recognized&&isXpDispatchTransactionAbort(recognized))throw retry();
  throw error;
 }
}
