// Isolated read-only evidence contract. Caller supplies authorized complete register history with scope and equipment-code pins. No depreciation calculation or posting.
export function assetEvidence(s){
 const fail=()=>{throw Error('ACC06_EVIDENCE_INVALID')};
 const id=x=>typeof x==='string'&&x.length>0&&x.length<=500&&x.trim()===x;
 const date=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
 const money=x=>{if(x===null)return null;if(typeof x!=='string'||!/^(0|[1-9][0-9]{0,15})(\.[0-9]{1,2})?$/.test(x))return fail();const [w,f='']=x.split('.');return w+'.'+f.padEnd(2,'0')};
 if(!s||!id(s.companyId)||!id(s.equipmentId)||!id(s.snapshotId)||!/^CG[0-9]{5}$/.test(s.equipmentCode)||!Array.isArray(s.versions)||s.versions.length>100||!(s.currentVersionId===null||id(s.currentVersionId)))return fail();
 const seen=new Set();let prev=null;
 const rows=[...s.versions].sort((a,b)=>a.version-b.version).map((v,i)=>{
  if(!v||!id(v.id)||seen.has(v.id)||v.companyId!==s.companyId||v.equipmentId!==s.equipmentId||v.equipmentCode!==s.equipmentCode||v.version!==i+1||v.previousVersionId!==prev||!id(v.evidenceReference)||!id(v.recordedByUserId)||!id(v.reason)||!(v.purchaseDate===null||date(v.purchaseDate)))return fail();
  seen.add(v.id);prev=v.id;
  return {id:v.id,version:v.version,previousVersionId:v.previousVersionId,purchaseDate:v.purchaseDate,acquisitionValueTHB:money(v.acquisitionValueTHB),evidenceReference:v.evidenceReference,recordedByUserId:v.recordedByUserId,reason:v.reason};
 });
 if(prev!==s.currentVersionId)return fail();
 return {snapshotId:s.snapshotId,companyId:s.companyId,equipmentId:s.equipmentId,equipmentCode:s.equipmentCode,currentVersionId:prev,current:rows.at(-1)??null,history:rows,acquisitionBasis:'OPERATOR_RECORDED_NOT_INVOICE_VERIFIED',invoiceVerified:false,depreciationCalculated:false,journalPosted:false};
}
