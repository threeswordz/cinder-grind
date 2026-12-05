// DATA04 owned synthetic document metadata readback and file tie-out.
// Requires quiescent synthetic workspace; no file/DB writes or real documents.
import {createHash} from 'node:crypto';
import {isDataIntakeFixture,requireFixtureUrl} from './data-intake-fixture-identity.mjs';
import {pinSyntheticDocumentOnboarding,reconcileSyntheticDocumentOnboarding} from './data-onboarding-document-tieout.mjs';
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u,KEY=/^SYN_[A-Z0-9_]{1,46}$/u,SHA=/^[a-f0-9]{64}$/u;
const valid=(r,v)=>typeof v==='string'&&r.test(v),need=v=>{if(!v)throw Error('SYNTHETIC_DOCUMENT_READBACK_HOLD');};
const hold=()=>({status:'HOLD',code:'SYNTHETIC_DOCUMENT_READBACK_HOLD',actualImport:false,businessAcceptance:false,productionAuthorized:false,gl09GateClosed:false});
export function pinDocumentReadbackScope({identity,scopes,expectedMappingFingerprint}={}){
 try{
  need(valid(/^[a-f0-9]{32}$/u,identity)&&valid(SHA,expectedMappingFingerprint)&&Array.isArray(scopes)&&scopes.length===2);
  const rows=scopes.map(s=>{need(s&&Object.keys(s).length===3&&valid(KEY,s.companyKey)&&valid(KEY,s.companyCode)&&valid(UUID,s.companyId));return [s.companyKey,s.companyCode,s.companyId];}).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
  need([0,1,2].every(i=>rows[0][i]!==rows[1][i]));return createHash('sha256').update(JSON.stringify(['SYNTHETIC_DOCUMENT_SCOPE_V1',identity,expectedMappingFingerprint,rows])).digest('hex');
 }catch{return null;}
}
const sql=`SELECT d.id AS "documentId",d.company_id AS "companyId",t.company_id AS "documentTypeCompanyId",t.document_type_code AS "documentTypeCode",u.company_id AS "uploaderCompanyId",d.uploaded_by_user_id AS "uploaderId",d.storage_provider AS "storageProvider",d.storage_key AS "storageKey",d.file_name AS "fileName",d.mime_type AS "mimeType",d.file_size_bytes AS bytes,d.checksum,d.is_active AS "isActive"
 FROM public.documents d LEFT JOIN public.document_types t ON t.id=d.document_type_id LEFT JOIN public.users u ON u.id=d.uploaded_by_user_id
 WHERE d.company_id=$1::uuid OR t.company_id=$1::uuid OR u.company_id=$1::uuid LIMIT 101`;
export function prepareOwnedDocumentReadback(input){
  const args=structuredClone(input),{identity,url,workspace,source,mapping,scopes,expectedSourceFingerprint,expectedMappingFingerprint,expectedScopeFingerprint}=args;
  need(process.env.NODE_ENV==='test'&&url===process.env.DATA_INTAKE_FIXTURE_DATABASE_URL);requireFixtureUrl(url,identity);
  const scopePin=pinDocumentReadbackScope(args),p=pinSyntheticDocumentOnboarding(args);
  need(scopePin!==null&&scopePin===expectedScopeFingerprint&&p.status==='SYNTHETIC_DOCUMENT_TIEOUT_PINNED'&&p.sourceFingerprint===expectedSourceFingerprint&&p.mappingFingerprint===expectedMappingFingerprint);
  need(mapping.every(m=>scopes.some(s=>s.companyKey===m.companyKey&&s.companyId===m.companyId)));
  // Prepared reader still checks the fixture marker in the enclosing transaction.
  return async tx=>{
   need(await isDataIntakeFixture(tx,identity));const target=[];
   for(const scope of scopes){
    const companies=await tx.$queryRaw`SELECT id,company_code AS "companyCode",is_active AS "isActive" FROM public.companies WHERE id=${scope.companyId}::uuid`;
    need(companies.length===1&&companies[0].id===scope.companyId&&companies[0].companyCode===scope.companyCode&&companies[0].isActive===true);
    const rows=await tx.$queryRawUnsafe(sql,scope.companyId);need(Array.isArray(rows)&&rows.length<=100&&rows.every(r=>r.companyId===scope.companyId&&r.documentTypeCompanyId===scope.companyId&&r.uploaderCompanyId===scope.companyId));target.push(...rows);need(target.length<=100);
   }
   const result=await reconcileSyntheticDocumentOnboarding({identity,workspace,source,mapping,target,expectedSourceFingerprint,expectedMappingFingerprint});
   if(result.status!=='SYNTHETIC_DOCUMENT_TIEOUT_RECONCILED')return result;
   return {...result,scopeFingerprint:scopePin,relationalProjectionVerified:true};
  };
}
export async function reconcileOwnedDocumentReadback(input,{prisma}={}){
 try{
  const read=prepareOwnedDocumentReadback(input);
  return await prisma.$transaction(async tx=>{
   await tx.$executeRaw`SET TRANSACTION READ ONLY`;return read(tx);
  },{isolationLevel:'RepeatableRead',timeout:120000});
 }catch{return hold();}
}
