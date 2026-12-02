import {createContext,createElement,useContext,useEffect,useRef,useState,type ReactNode} from 'react';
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
 const error=q.error;
 // Retained data can keep a form mounted with no visible output. It must
 // never authorize an action or keep a form after a definitive denial.
 const canRetain=!error||!(error instanceof ApiError)||error.status>=500||
  shouldRetryXpRead(0,error.status,error.code);
 return {...q,retainedData:canRetain?q.data:undefined,data:enabled&&!q.isError&&!q.isFetching?q.data:undefined};
}
type Outcome={data:unknown};
type CommandContext={scope:string;status:XpCommandAttempt<Outcome>['status'];send:(work:()=>Promise<Outcome>,replay:boolean,onSaved:(data:unknown)=>void)=>void;retry:()=>void;refresh:()=>Promise<void>};
const XpCommands=createContext<CommandContext|null>(null);
// Each actor-scoped workspace owns one transaction lane. Detail panels may
// unmount while protected reads are unavailable; their intent must not vanish.
export function XpCommandBoundary({scope,children}:{scope:string;children:ReactNode}){
 const cache=useQueryClient();
 const [attempt]=useState(()=>new XpCommandAttempt<Outcome>());
 const [status,setStatus]=useState(attempt.status);
 const live=useRef(false);
 useEffect(()=>{live.current=true;return ()=>{live.current=false;};},[]);
 const changed=()=>{if(live.current)setStatus(attempt.status);};
 const refreshCache=()=>cache.invalidateQueries({queryKey:['xp',scope]},{throwOnError:true});
 const value:CommandContext={scope,status,
  send:(work,replay,onSaved)=>{if(live.current)void attempt.send(work,replay,result=>{if(live.current)onSaved(result.data);},refreshCache,changed);},
  retry:()=>{if(live.current)void attempt.retry(refreshCache,changed);},
  refresh:()=>live.current?attempt.refresh(refreshCache,changed):Promise.resolve()};
 return createElement(XpCommands.Provider,{value},children);
}
export function useXpCommand(scope:string,onSaved:(data:unknown)=>void){
 const context=useContext(XpCommands);
 if(!context||context.scope!==scope)throw Error('XP command scope boundary missing');
 return {...context.status,
  send:(work:()=>Promise<Outcome>,canReplay=false)=>context.send(work,canReplay,onSaved),
  retry:context.retry,refresh:context.refresh};
}
export function savedId(value:unknown){return value&&typeof value==='object'&&'id' in value&&typeof value.id==='string'?value.id:null;}
