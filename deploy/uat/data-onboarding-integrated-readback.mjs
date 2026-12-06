// DATA03/04: one owned snapshot binds authority and Document identities.
import {createHash} from 'node:crypto';
import {prepareOwnedOnboardingReadback} from './data-onboarding-owned-readback.mjs';
import {prepareOwnedDocumentReadback} from './data-onboarding-document-readback.mjs';
const SHA=/^[a-f0-9]{64}$/u;
const need=v=>{if(!v)throw Error('SYNTHETIC_ONBOARDING_INTEGRATED_HOLD');};
const hold=()=>({status:'HOLD',code:'SYNTHETIC_ONBOARDING_INTEGRATED_HOLD',actualGrants:false,actualImport:false,businessAcceptance:false,productionAuthorized:false,gl09GateClosed:false});
function prepare(input){
 const {authority,documents}=structuredClone(input);
 need(authority.identity===documents.identity&&authority.url===documents.url);
 // Reuse both adapters' complete independent source/mapping validation.
 const readAuthority=prepareOwnedOnboardingReadback(authority),readDocuments=prepareOwnedDocumentReadback(documents);
 const byKey=new Map(),physicalUsers=new Set();
 for(const b of authority.bindings){
  const a=authority.scopes.find(s=>s.companyCode===b.targetCompanyCode),d=documents.scopes.find(s=>s.companyKey===b.companyKey),source=authority.source.find(s=>s.companyCode===b.sourceCompanyCode);
  need(a&&d&&source&&a.companyId===d.companyId&&a.companyCode===d.companyCode);
  const users=new Map(),sourceKeys=new Set(source.users.map(u=>u.userKey));
  for(const o of a.observations){need(sourceKeys.has(o.userKey)&&!physicalUsers.has(o.userId));physicalUsers.add(o.userId);users.set(o.userKey,o.userId);}
  need(users.size===sourceKeys.size);byKey.set(b.companyKey,{companyId:a.companyId,users});
 }
 // The source uploader must be the same logical user mapped to the same
 // physical UUID in the authority inventory, not merely a same-Company user.
 for(const m of documents.mapping){const c=byKey.get(m.companyKey);need(c&&c.companyId===m.companyId&&c.users.get(m.uploaderKey)===m.uploaderId);}
 const pins=[authority.expectedSourceFingerprint,authority.expectedMappingFingerprint,authority.expectedPhysicalMappingFingerprint,documents.expectedSourceFingerprint,documents.expectedMappingFingerprint,documents.expectedScopeFingerprint];
 need(pins.every(p=>typeof p==='string'&&SHA.test(p)));
 const fingerprint=createHash('sha256').update(JSON.stringify(['SYNTHETIC_ONBOARDING_INTEGRATED_V1',authority.identity,pins])).digest('hex');
 return {fingerprint,readAuthority,readDocuments};
}
// Issue only at independent source/mapping preparation; retain externally.
export function pinIntegratedOnboarding(input){try{return prepare(input).fingerprint;}catch{return null;}}
export function prepareIntegratedOnboardingReadback(input){
  const args=structuredClone(input),p=prepare(args);need(typeof args.expectedIntegratedFingerprint==='string'&&p.fingerprint===args.expectedIntegratedFingerprint);
  return async tx=>{
   const a=await p.readAuthority(tx);need(a.status==='SYNTHETIC_ONBOARDING_AUTHORITY_RECONCILED');
   const d=await p.readDocuments(tx);need(d.status==='SYNTHETIC_DOCUMENT_TIEOUT_RECONCILED'&&d.relationalProjectionVerified===true&&d.storageBytesVerified===true);
   return {status:'SYNTHETIC_INTEGRATED_ONBOARDING_RECONCILED',integratedFingerprint:p.fingerprint,checkedDatasetPairs:a.checkedDatasetPairs,documentCount:d.documentCount,authorityTargetFingerprint:a.targetFingerprint,documentSourceFingerprint:d.sourceFingerprint,documentMappingFingerprint:d.mappingFingerprint,liveSessionVerified:false,actualGrants:false,actualImport:false,businessAcceptance:false,productionAuthorized:false,gl09GateClosed:false};
  };
}
export async function reconcileIntegratedOnboarding(input,{prisma}={}){
 try{
  const read=prepareIntegratedOnboardingReadback(input);
  return await prisma.$transaction(async tx=>{
   await tx.$executeRaw`SET TRANSACTION READ ONLY`;return read(tx);
  },{isolationLevel:'RepeatableRead',timeout:120000});
 }catch{return hold();}
}
