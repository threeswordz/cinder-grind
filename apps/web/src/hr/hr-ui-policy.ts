/** HR1-A presentation guards. Only backend-issued target Company choices are valid.
 * This does not create a grant, switch the fixed login role or authorize an API.
 */
export type HrCompanyChoice = {
  id: string;
  categories: readonly string[];
  permissions: readonly string[];
};

export function employmentCompanies<T extends HrCompanyChoice>(companies: readonly T[]): T[] {
  return companies.filter(company => company.categories.includes('employment') &&
    company.permissions.includes('hr.employment.view'));
}

export function selectedHrCompany(requestedId: string, companies: readonly HrCompanyChoice[]): string {
  if (requestedId) return companies.some(company => company.id === requestedId) ? requestedId : '';
  return companies[0]?.id ?? '';
}

export function selectedHrEmployee(
  requestedId: string, currentPage: readonly { id: string }[],
): string {
  return requestedId && currentPage.some(employee => employee.id === requestedId) ? requestedId : '';
}

/** Before the user edits a form, missing values are not mistakes yet. Any other error always shows. */
export function visibleFieldError<E extends string>(error: E | undefined, started: boolean): E | undefined {
  return error === 'required' && !started ? undefined : error;
}

/** Filter only the authorized, already loaded page; never search private fields. */
export function filterHrEmployeePage<T extends {employeeCode:string;employeeName:string;jobTitle?:string|null;isActive?:boolean}>(page:readonly T[], search:string, status:'all'|'active'|'inactive'='all'):T[] {
  const term=search.trim().normalize('NFC').toLowerCase();
  return page.filter(row=>(status==='all'||row.isActive===(status==='active'))&&(!term||[row.employeeCode,row.employeeName,row.jobTitle??''].some(value=>value.normalize('NFC').toLowerCase().includes(term))));
}
