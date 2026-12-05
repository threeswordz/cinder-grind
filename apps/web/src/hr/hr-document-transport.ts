/** HR-only transport limits. Never persist or log protected filenames/bytes. */
export const HR_DOWNLOAD_MAX = 8 * 1024 * 1024;
export type UploadBody<F extends {size:number}> = {file:F;documentTypeId:string;expectedVersion:number;requestId:string};
export function prepareHrUpload<F extends {size:number}>(input:{pending:UploadBody<F>|null;file:F|null;documentTypeId:string;requestId:string;currentVersion:number;lastPage:boolean;activeTypeIds:readonly string[];authorized:boolean;revalidating:boolean;busy:boolean}):UploadBody<F>|null {
  if(!input.authorized||input.revalidating||input.busy)return null;
  if(input.pending)return input.pending;
  const {file,documentTypeId,requestId,currentVersion}=input;
  if(!file||!Number.isSafeInteger(file.size)||file.size<1||file.size>HR_DOWNLOAD_MAX||!input.lastPage||!input.activeTypeIds.includes(documentTypeId)||!Number.isSafeInteger(currentVersion)||currentVersion<0||currentVersion>999999999)return null;
  return {file,documentTypeId,requestId,expectedVersion:currentVersion};
}
export function uploadFailure(status:number|undefined){
  if(status!==undefined&&[401,403,404].includes(status))return 'DENIED';
  if(status!==undefined&&[400,409,413,415,422].includes(status))return 'REJECTED';
  return 'UNCERTAIN';
}
export function assertUploadReceipt(expected:number,returned:number){
  if(!Number.isSafeInteger(expected)||expected<0||returned!==expected+1)throw Error('HR_UPLOAD_RECEIPT_INVALID');
}
/** Type options use a lookahead (101 rows), unlike attachment history. */
export function assertDocumentTypePage<T extends {id:string}>(page:{items:T[];nextCursor:string|null},after:string){
  if(page.items.length>100||page.items.some((row,i)=>row.id<=(i===0?after:page.items[i-1]!.id))||(page.nextCursor!==null&&(page.items.length!==100||page.nextCursor!==page.items[99]!.id)))throw Error('HR_DOCUMENT_TYPE_PAGE_INVALID');
  return page;
}
/** Bounded streaming of a dedicated, non-cacheable attachment response. The
 * caller owns authorization, cancellation, and transient browser handoff. */
export async function readProtectedDownload(response:Response,signal?:AbortSignal){
  const invalid=()=>Error('HR_DOWNLOAD_RESPONSE_INVALID');
  const rawLength=response.headers.get('content-length');
  const length=rawLength===null?null:Number(rawLength);
  const disposition=response.headers.get('content-disposition')??'';
  const match=disposition.match(/^attachment;\s*filename\*=UTF-8''([^;]+)$/i);
  const cache=(response.headers.get('cache-control')??'').split(',').map(v=>v.trim().toLowerCase());
  let fileName:string;
  try{fileName=decodeURIComponent(match?.[1]??'');}catch{fileName='';}
  const mime=response.headers.get('content-type')??'';
  if(response.status!==200||response.redirected||!cache.includes('no-store')||!cache.includes('private')||!fileName||!mime||!response.body||signal?.aborted||
    (rawLength!==null&&(!/^[1-9][0-9]*$/.test(rawLength)||!Number.isSafeInteger(length)||length!>HR_DOWNLOAD_MAX))){
    await response.body?.cancel().catch(()=>{});throw invalid();
  }
  const reader=response.body.getReader(),parts:ArrayBuffer[]=[];
  const abort=()=>{void reader.cancel().catch(()=>{});};
  signal?.addEventListener('abort',abort,{once:true});
  let total=0;
  try{
    for(;;){
      if(signal?.aborted)throw invalid();
      const {done,value}=await reader.read();
      if(signal?.aborted){value?.fill(0);throw invalid();}
      if(done)break;
      total+=value.byteLength;
      if(total>HR_DOWNLOAD_MAX||(length!==null&&total>length)){value.fill(0);throw invalid();}
      const copy=new Uint8Array(value.byteLength);copy.set(value);value.fill(0);parts.push(copy.buffer);
    }
    if(total<1||(length!==null&&total!==length))throw invalid();
    return {blob:new Blob(parts,{type:mime}),fileName};
  }finally{
    signal?.removeEventListener('abort',abort);
    for(const part of parts)new Uint8Array(part).fill(0);
    await reader.cancel().catch(()=>{});reader.releaseLock();
  }
}
