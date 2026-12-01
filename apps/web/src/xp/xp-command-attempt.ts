// A write and its subsequent read refresh are separate outcomes. A known
// successful write must never be replayed merely because synchronization failed.
type Intent<T>={work:()=>Promise<T>;replaySafe:boolean;onSaved:(result:T)=>void};
type Refresh=()=>Promise<unknown>;
export class XpCommandAttempt<T>{
 private intent:Intent<T>|null=null;
 private notify:(()=>void)|null=null;
 private running=false;
 private uncertain=false;
 get status(){return {busy:this.running,uncertain:this.uncertain,
  canRetry:!this.running&&this.uncertain&&this.intent?.replaySafe===true,
  locked:this.running||this.uncertain};}
 async send(work:()=>Promise<T>,replaySafe:boolean,onSaved:(result:T)=>void,refresh:Refresh,changed:()=>void){
  if(this.running||this.uncertain||this.intent)return;
  this.intent={work,replaySafe,onSaved};
  await this.run(refresh,changed);
 }
 async retry(refresh:Refresh,changed:()=>void){
  if(!this.status.canRetry)return;
  await this.run(refresh,changed);
 }
 async refresh(refresh:Refresh,changed:()=>void){
  if(this.running||!this.uncertain)return;
  // The operator chose reconciliation instead of resending an uncertain write.
  this.intent=null;
  this.running=true;changed();
  try{await this.synchronize(refresh);this.uncertain=false;}
  catch{this.uncertain=true;}
  finally{this.running=false;changed();}
 }
 private async synchronize(refresh:Refresh){
  await refresh();
  const notify=this.notify;this.notify=null;notify?.();
 }
 private async run(refresh:Refresh,changed:()=>void){
  const intent=this.intent;if(this.running||!intent)return;
  this.running=true;this.uncertain=false;changed();
  try{
   const result=await intent.work();
   this.intent=null;
   this.notify=()=>intent.onSaved(result);
   await this.synchronize(refresh);
  }catch{this.uncertain=true;}
  finally{this.running=false;changed();}
 }
}
