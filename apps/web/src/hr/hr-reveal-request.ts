/** A mounted protected editor owns at most one reveal request. Obsolete
 * responses are never accepted even if a transport ignores cancellation. */
export function createHrRevealRequest(){
 let current:AbortController|null=null;
 const invalidate=()=>{const prior=current;current=null;prior?.abort();};
 return {
  invalidate,
  begin(){invalidate();const controller=new AbortController();current=controller;return controller.signal;},
  accepts(signal:AbortSignal){return current?.signal===signal&&!signal.aborted;},
  finish(signal:AbortSignal){if(current?.signal===signal)current=null;},
 };
}
export function assertHrRevealVersion(requested:number,returned:number){
 if(!Number.isSafeInteger(requested)||requested<1||returned!==requested)throw Error('HR_REVEAL_VERSION_MISMATCH');
}
