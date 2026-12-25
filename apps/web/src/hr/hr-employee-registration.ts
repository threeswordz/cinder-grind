export type RegistrationFields = {
  employeeCode: string; employeeName: string; jobTitle: string;
  payBasis: 'MONTHLY' | 'DAILY'; employmentForm: 'PROBATION' | 'PERMANENT' | 'FIXED_TERM' | 'TEMPORARY';
  siteKind: 'OFFICE' | 'SITE'; startDate: string; endDate: string; projectId: string;
  hiringApprovalReference: string; reason: string;
  predecessorCompanyId: string; predecessorEmployeeId: string; verificationReason: string;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const day = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= '0001-01-01' &&
  Number.isFinite(Date.parse(value+'T00:00:00Z')) && new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
export type RegistrationError = 'required' | 'tooLong' | 'invalid' | 'dateOrder' | 'sourceDenied';
export type RegistrationErrors = Partial<Record<keyof RegistrationFields | 'requestId', RegistrationError>>;
export function employeeRegistrationErrors(fields: RegistrationFields, requestId: string, identitySources: readonly string[]): RegistrationErrors {
  const errors: RegistrationErrors = {};
  const required = (key: keyof RegistrationFields, max: number) => {
    const value=fields[key].trim();
    if(!value)errors[key]='required';else if(value.length>max)errors[key]='tooLong';
  };
  required('employeeCode',50); required('employeeName',200);
  if(fields.jobTitle.trim().length>150)errors.jobTitle='tooLong';
  required('hiringApprovalReference',200); required('reason',1000);
  if(!uuid.test(requestId))errors.requestId='invalid';
  // Reject embedded control characters in employee identifiers before submission.
  if(!errors.employeeCode&&/[\u0000-\u001f\u007f]/.test(fields.employeeCode.trim()))errors.employeeCode='invalid';
  if(!['MONTHLY','DAILY'].includes(fields.payBasis))errors.payBasis='invalid';
  if(!['PROBATION','PERMANENT','FIXED_TERM','TEMPORARY'].includes(fields.employmentForm))errors.employmentForm='invalid';
  if(!['OFFICE','SITE'].includes(fields.siteKind))errors.siteKind='invalid';
  if(!fields.startDate)errors.startDate='required';else if(!day(fields.startDate))errors.startDate='invalid';
  if(fields.endDate!==''&&!day(fields.endDate))errors.endDate='invalid';
  else if(fields.endDate!==''&&!errors.startDate&&fields.endDate<fields.startDate)errors.endDate='dateOrder';
  const project=fields.projectId.trim();
  if(project!==''&&!uuid.test(project))errors.projectId='invalid';
  const source=fields.predecessorCompanyId, employee=fields.predecessorEmployeeId.trim(), verification=fields.verificationReason.trim();
  if(source||employee||verification){
    if(!source)errors.predecessorCompanyId='required';
    else if(!uuid.test(source))errors.predecessorCompanyId='invalid';
    else if(!identitySources.includes(source))errors.predecessorCompanyId='sourceDenied';
    if(!employee)errors.predecessorEmployeeId='required';else if(!uuid.test(employee))errors.predecessorEmployeeId='invalid';
    required('verificationReason',1000);
  }
  return errors;
}
export function prepareEmployeeRegistration(fields: RegistrationFields, requestId: string, identitySources: readonly string[]) {
  if(Object.keys(employeeRegistrationErrors(fields,requestId,identitySources)).length)return null;
  const code=fields.employeeCode.trim(), name=fields.employeeName.trim(), job=fields.jobTitle.trim();
  const approval=fields.hiringApprovalReference.trim(), reason=fields.reason.trim(), project=fields.projectId.trim();
  const source=fields.predecessorCompanyId, employee=fields.predecessorEmployeeId.trim(), verification=fields.verificationReason.trim();
  const linking=Boolean(source||employee||verification);
  return {requestId,employeeCode:code,employeeName:name,jobTitle:job||null,facts:{payBasis:fields.payBasis,employmentForm:fields.employmentForm,
    siteKind:fields.siteKind,startDate:fields.startDate,endDate:fields.endDate||null,projectId:project||null,hiringApprovalReference:approval,reason},
    ...(linking?{predecessor:{companyId:source,employeeId:employee,verificationReason:verification}}:{})};
}
export type RegistrationBody = NonNullable<ReturnType<typeof prepareEmployeeRegistration>>;
export function registrationSendAllowed(body: RegistrationBody | null, revalidating: boolean, identitySources: readonly string[]) {
  return !revalidating&&!!body&&(!body.predecessor||identitySources.includes(body.predecessor.companyId));
}
export function registrationFailure(status: number | undefined) {
  if(status===401||status===403||status===404)return 'DENIED';
  if(status===400||status===409||status===422)return 'REJECTED';
  return 'UNCERTAIN';
}
