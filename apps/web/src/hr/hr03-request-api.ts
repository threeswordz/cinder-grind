import {z} from 'zod';
import {apiRequest} from '../api/client';
import {readLeaveYear} from './hr-leave-year-policy';
const uuid=z.string().uuid();
const day=z.object({workDate:z.string(),leavePortion:z.enum(['FULL_DAY','HALF_AM','HALF_PM']).nullable(),
 requestedOvertimeMinutes:z.number().int().positive().nullable(),actualOvertimeMinutes:z.null()});
const evidenceDay=z.discriminatedUnion('status',[
 z.object({workDate:z.string(),capturedMinutes:z.null(),status:z.literal('NOT_CAPTURED')}),
 z.object({workDate:z.string(),capturedMinutes:z.null(),status:z.literal('NOT_AVAILABLE')}),
 z.object({workDate:z.string(),capturedMinutes:z.number().int().min(0).max(1440),status:z.literal('CURRENT_SOURCE')}),
 z.object({workDate:z.string(),capturedMinutes:z.number().int().min(0).max(1440),status:z.literal('STALE_SOURCE')}),
 z.object({workDate:z.string(),capturedMinutes:z.number().int().min(0).max(1440),status:z.literal('HISTORICAL_REQUEST')}),
]);
const row=z.object({revisionId:uuid,requestId:uuid,version:z.number().int().positive(),current:z.boolean(),
 operation:z.enum(['REQUEST','CORRECTION','CANCELLATION']),resubmittedFromRevisionId:uuid.nullable(),
 leaveType:z.string().nullable(),reason:z.string(),state:z.enum(['SUBMITTED','APPROVED','REJECTED','RETURNED','CANCELLED']),
 step:z.number().int().positive(),canReview:z.boolean(),canResubmit:z.boolean(),canAmend:z.boolean(),effectiveApproved:z.object({revisionId:uuid,version:z.number().int().positive(),
 leaveType:z.string().nullable(),days:z.array(day).min(1).max(366)}).nullable(),days:z.array(day).max(366),
 actualEvidence:z.array(evidenceDay).max(366).optional(),decisions:z.array(z.object({action:z.enum(['APPROVE','REJECT','RETURN']),actionAt:z.string(),step:z.number().int().positive().nullable(),comment:z.string().nullable()}))});
const listing=z.object({employeeId:uuid,employeeCode:z.string(),employeeName:z.string(),kind:z.enum(['LEAVE','OVERTIME']),
 canMake:z.boolean(),items:z.array(row).max(50),nextCursor:uuid.nullable(),nextBeforeVersion:z.number().int().positive().nullable()});
export type Hr03Listing=z.infer<typeof listing>;
export type Hr03Row=z.infer<typeof row>;
export type Hr03Day={workDate:string;leavePortion:'FULL_DAY'|'HALF_AM'|'HALF_PM'}|{workDate:string;requestedOvertimeMinutes:number};
export type Hr03Command={requestId:string;revisionId:string;employeeId:string;expectedVersion:number;operation:'REQUEST'|'RESUBMISSION'|'CORRECTION'|'CANCELLATION';reason:string;leaveType?:string;days:Hr03Day[]};
export type Hr03Decision={expectedVersion:number;expectedStep:number;action:'APPROVE'|'REJECT'|'RETURN';reason?:string};
const route=(scopeId:string)=>'/hr/request-scopes/'+encodeURIComponent(scopeId);
export type Hr03ListPage={after?:string;requestId?:never;beforeVersion?:never}|{requestId:string;beforeVersion?:number;after?:never};
export async function listHr03(scopeId:string,page:Hr03ListPage={}) {
 const params=new URLSearchParams();
 if(page.requestId){params.set('requestId',page.requestId);if(page.beforeVersion!==undefined)params.set('beforeVersion',String(page.beforeVersion));}
 else if(page.after)params.set('after',page.after);
 const suffix=params.toString();
 const result=await apiRequest<unknown>(route(scopeId)+'/requests'+(suffix?'?'+suffix:''),{cache:'no-store'});
 return z.object({data:listing}).parse(result).data;
}
export async function submitHr03(scopeId:string,command:Hr03Command) {
 const result=await apiRequest<unknown>(route(scopeId)+'/requests',{method:'POST',body:JSON.stringify(command),cache:'no-store'});
 return z.object({data:z.object({requestId:uuid,revisionId:uuid,version:z.number().int().positive(),approvalInstanceId:uuid})}).parse(result).data;
}
export async function decideHr03(scopeId:string,revisionId:string,command:Hr03Decision) {
 const result=await apiRequest<unknown>(route(scopeId)+'/revisions/'+encodeURIComponent(revisionId)+'/decisions',{method:'POST',body:JSON.stringify(command),cache:'no-store'});
 return z.object({data:z.object({revisionId:uuid,approvalInstanceId:uuid,recordedAction:z.enum(['APPROVE','REJECT','RETURN'])})}).parse(result).data;
}
export async function readHr03LeaveYear(scopeId:string,expected:{employeeId:string;year:number}) {
 return readLeaveYear(await apiRequest<unknown>(route(scopeId)+'/leave-year?year='+expected.year,{cache:'no-store'}),expected);
}
