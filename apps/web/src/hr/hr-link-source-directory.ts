/** Directory lookup requires the existing employment view permission as well
 * as source identity management. It never grants access to a private category. */
export function sourceDirectoryAllowed(actor:readonly string[],source:{categories:readonly string[];permissions:readonly string[]}|undefined,revalidating:boolean){
  return !revalidating&&!!source&&actor.includes('hr.identity.manage')&&actor.includes('hr.employment.view')&&source.categories.includes('identity')&&source.categories.includes('employment')&&source.permissions.includes('hr.identity.manage')&&source.permissions.includes('hr.employment.view');
}
export function eligibleLinkDirectoryRows<T extends {id:string;employeeCode:string;employeeName:string}>(rows:readonly T[],targetEmployeeId:string){
  return rows.filter(row=>row.id!==targetEmployeeId).map(row=>({id:row.id,employeeCode:row.employeeCode,employeeName:row.employeeName}));
}
