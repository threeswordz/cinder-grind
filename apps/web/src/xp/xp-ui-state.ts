import {useState} from 'react';
import {XpCommandAttempt} from './xp-command-attempt';
import {queryOptions,useQuery,useQueryClient} from '@tanstack/react-query';
import {effectiveUiQueryScope} from '../role-ui/role-workspace-policy';
import {ApiError} from '../api/client';
import {shouldRetryXpRead,xpReadRetryDelay} from './xp-read-retry';
export type XpActor={userId:string;companyId:string;permissions:string[];roleCodes:string[]};
export function xpUiScope(a:XpActor){return effectiveUiQueryScope(a.userId,a.companyId,a.permissions)+':'+[...a.roleCodes].sort().join(',');}
export function xpReadOptions<T>(scope:string,key:unknown[],queryFn:()=>Promise<T>,enabled=true){
 return queryOptions({queryKey:['xp',scope,...key],queryFn,enabled,retry:(failureCount,error)=>error instanceof ApiError&&shouldRetryXpRead(failureCount,error.status,error.code),retryDelay:xpReadRetryDelay,gcTime:0,staleTime:0,refetchOnWindowFocus:true});
}
export function useXpRead<T>(scope:string,key:unknown[],queryFn:()=>Promise<T>,enabled=true){
 const q=useQuery(xpReadOptions(scope,key,queryFn,enabled));
 return {...q,data:enabled&&!q.isError&&!q.isFetching?q.data:undefined};
}
type Outcome={data:unknown};
export function useXpCommand(scope:string,onSaved:(data:unknown)=>void){
 const cache=useQueryClient();
 const [attempt]=useState(()=>new XpCommandAttempt<Outcome>());
 const [status,setStatus]=useState(attempt.status);
 const changed=()=>setStatus(attempt.status);
 const refreshCache=()=>cache.invalidateQueries({queryKey:['xp',scope]},{throwOnError:true});
 return {...status,
  send:(work:()=>Promise<Outcome>,canReplay=false)=>{void attempt.send(work,canReplay,result=>onSaved(result.data),refreshCache,changed);},
  retry:()=>{void attempt.retry(refreshCache,changed);},
  refresh:()=>attempt.refresh(refreshCache,changed)};
}
export function savedId(value:unknown){return value&&typeof value==='object'&&'id' in value&&typeof value.id==='string'?value.id:null;}
