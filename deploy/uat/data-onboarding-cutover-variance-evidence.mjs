// DATA04 privacy boundary: only fixed dataset labels and bounded row counts
// from the canonical residual adapter may leave the private comparison.
const kinds=['company','uom','supplier','employee','material','documentType','customer','status','project','warehouse','wbs','costCode','boq','boqSection','boqItem'];
export function validatedResidualCounts(value,total){
 if(!Number.isSafeInteger(total)||total<0||!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==kinds.length)return null;
 const normalized={};let sum=0;
 for(const kind of kinds){
  if(!Object.hasOwn(value,kind)||!Number.isSafeInteger(value[kind])||value[kind]<0||value[kind]>5000)return null;
  normalized[kind]=value[kind];sum+=value[kind];
 }
 return sum===total?normalized:null;
}

// Only these private adapter error types may become a Company-slot diagnostic.
// Other exceptions stay generic; never serialize a database exception or row.
const residualFailureCodes=new Set(['TARGET_READ_FAILED','TARGET_SCOPE_OR_PROJECTION_INVALID','RESIDUAL_TIEOUT_INVALID','PHYSICAL_FINGERPRINT_INVALID','ORIGINAL_AUDIT_VERIFICATION_FAILED']);
export function validatedResidualFailure(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==2||!Object.hasOwn(value,'companySlot')||!Object.hasOwn(value,'code')||![1,2].includes(value.companySlot)||!residualFailureCodes.has(value.code))return null;
 return {companySlot:value.companySlot,code:value.code};
}
export class ResidualVarianceHold extends Error{
 constructor(companySlot,code){
  super('SYNTHETIC_RESIDUAL_READBACK_HOLD');
  this.failure=validatedResidualFailure({companySlot,code});
 }
}
export function residualFailureFrom(error){return error instanceof ResidualVarianceHold?validatedResidualFailure(error.failure):null;}
