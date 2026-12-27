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
