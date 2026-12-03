export type ScopeChoice = { id:string; categories:readonly string[]; permissions:readonly string[] };
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function identityLinkSources(permissions:readonly string[], choices:readonly ScopeChoice[], target:string) {
  const eligible=(c:ScopeChoice)=>c.categories.includes('identity')&&c.permissions.includes('hr.identity.manage');
  if(!permissions.includes('hr.identity.manage')||!choices.some(c=>c.id===target&&eligible(c)))return [];
  return choices.filter(eligible);
}
export function buildIdentityLink(target:string,employeeId:string,source:string,sourceEmployee:string,reason:string,requestId:string,allowed:readonly ScopeChoice[]) {
  const sourceId=sourceEmployee.trim(), verificationReason=reason.trim();
  if(![target,employeeId,source,sourceId,requestId].every(v=>uuid.test(v))||sourceId===employeeId||!allowed.some(c=>c.id===source)||!verificationReason||verificationReason.length>1000)return null;
  return {requestId,source:{companyId:source,employeeId:sourceId,verificationReason}};
}
export type IdentityLinkBody=NonNullable<ReturnType<typeof buildIdentityLink>>;
export function identityLinkSendAllowed(body:IdentityLinkBody|null,allowed:readonly ScopeChoice[],revalidating:boolean) {
  return !revalidating&&!!body&&allowed.some(c=>c.id===body.source.companyId);
}
export function assertEmployeePage<T extends {id:string}>(page:{items:T[];nextCursor:string|null},after:string) {
  if(page.items.length>100||page.items.some((row,i)=>!uuid.test(row.id)||row.id<=(i===0?after:page.items[i-1]!.id))||page.nextCursor!==(page.items.length===100?page.items[99]!.id:null))throw Error('HR_EMPLOYEE_PAGE_INTEGRITY');
  return page;
}
export function assertEmploymentHistory<T extends {employee:{id:string};employment:{currentVersion:number;revisions:readonly {id:string;version:number}[]}|null}>(history:T,employeeId:string) {
  const e=history.employment;
  if(history.employee.id!==employeeId||e&&(e.currentVersion!==e.revisions.length||e.currentVersion<1||new Set(e.revisions.map(r=>r.id)).size!==e.revisions.length||e.revisions.some((r,i)=>!uuid.test(r.id)||r.version!==i+1)))throw Error('HR_EMPLOYMENT_HISTORY_INTEGRITY');
  return history;
}
