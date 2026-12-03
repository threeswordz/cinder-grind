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
export function prepareEmployeeRegistration(fields: RegistrationFields, requestId: string, identitySources: readonly string[]) {
  const code=fields.employeeCode.trim(), name=fields.employeeName.trim(), job=fields.jobTitle.trim();
  const approval=fields.hiringApprovalReference.trim(), reason=fields.reason.trim(), project=fields.projectId.trim();
  const source=fields.predecessorCompanyId, employee=fields.predecessorEmployeeId.trim(), verification=fields.verificationReason.trim();
  if(!uuid.test(requestId)||!code||code.length>50||!name||name.length>200||job.length>150||
    !['MONTHLY','DAILY'].includes(fields.payBasis)||!['PROBATION','PERMANENT','FIXED_TERM','TEMPORARY'].includes(fields.employmentForm)||
    !['OFFICE','SITE'].includes(fields.siteKind)||!day(fields.startDate)||(fields.endDate!==''&&(!day(fields.endDate)||fields.endDate<fields.startDate))||
    (project!==''&&!uuid.test(project))||!approval||approval.length>200||!reason||reason.length>1000)return null;
  const linking=Boolean(source||employee||verification);
  if(linking&&(!uuid.test(source)||!identitySources.includes(source)||!uuid.test(employee)||!verification||verification.length>1000))return null;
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
