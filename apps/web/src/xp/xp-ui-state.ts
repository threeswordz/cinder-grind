import {useRef,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {effectiveUiQueryScope} from '../role-ui/role-workspace-policy';
export type XpActor={userId:string;companyId:string;permissions:string[];roleCodes:string[]};
export function xpUiScope(a:XpActor){return effectiveUiQueryScope(a.userId,a.companyId,a.permissions)+':'+[...a.roleCodes].sort().join(',');}
export function useXpRead<T>(scope:string,key:unknown[],queryFn:()=>Promise<T>,enabled=true){
 return useQuery({queryKey:['xp',scope,...key],queryFn,enabled,retry:false,gcTime:0,staleTime:0,refetchOnWindowFocus:true});
}
type Outcome={data:unknown};
export function useXpCommand(scope:string,onSaved:(data:unknown)=>void){
 const cache=useQueryClient();
 const intent=useRef<(()=>Promise<Outcome>)|null>(null);
 const running=useRef(false);
 const [busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false);
 const run=async()=>{
  if(running.current||!intent.current)return;
  running.current=true;setBusy(true);setUncertain(false);
  try{const result=await intent.current();intent.current=null;await cache.invalidateQueries({queryKey:['xp',scope]});onSaved(result.data);}
  catch{setUncertain(true);}
  finally{running.current=false;setBusy(false);}
 };
 return {busy,uncertain,locked:busy||uncertain,
  send:(work:()=>Promise<Outcome>)=>{if(intent.current||running.current)return;intent.current=work;void run();},
  retry:()=>{void run();},refresh:async()=>{if(running.current)return;intent.current=null;setUncertain(false);await cache.invalidateQueries({queryKey:['xp',scope]});}};
}
export function savedId(value:unknown){return value&&typeof value==='object'&&'id' in value&&typeof value.id==='string'?value.id:null;}
