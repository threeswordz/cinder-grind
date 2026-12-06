/** Retain only the plaintext buffer from the successfully committed transaction.
 * A retry replaces and erases the previous attempt's plaintext. A failed or
 * ambiguous transaction erases every registered buffer before propagating.
 */
export async function withHrDownloadCustody<T extends { bytes: Uint8Array }>(
  run: (register: (bytes: T['bytes']) => void) => Promise<T>,
): Promise<T> {
  let retained: T['bytes'] | undefined;
  try {
    const result = await run(bytes => {
      if (retained && retained !== bytes) retained.fill(0);
      retained = bytes;
    });
    if (!retained || result.bytes !== retained) {
      result.bytes.fill(0);
      throw new Error('HR_DOWNLOAD_CUSTODY_MISMATCH');
    }
    retained = undefined;
    return result;
  } finally {
    retained?.fill(0);
  }
}

import {createHash} from 'node:crypto';

type DownloadRow = {
  id:string; companyId:string; employeeId:string; documentId:string; version:number;
  encryptedMetadata:string;
  document:{id:string;companyId:string;documentTypeId:string;storageProvider:string;
    storageKey:string;checksum:string|null;fileSizeBytes:number;isActive:boolean;fileName:string;mimeType:string};
};
const mismatch=():never=>{throw Error('HR_DOWNLOAD_PIN_MISMATCH');};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const maxCiphertext=16*1024*1024; // Existing private attachment envelope bound.
function snapshot(row:DownloadRow|null){
  if(!row)return mismatch();
  const d=row.document;
  if(![row.id,row.companyId,row.employeeId,row.documentId,d.id,d.companyId,d.documentTypeId].every(v=>uuid.test(v))||
    row.documentId!==d.id||row.companyId!==d.companyId||!Number.isSafeInteger(row.version)||row.version<1||
    d.storageProvider!=='LOCAL'||!d.isActive||!uuid.test(d.storageKey)||d.fileName!=='hr-private.enc'||d.mimeType!=='application/octet-stream'||
    typeof d.checksum!=='string'||!(/^[0-9a-f]{64}$/).test(d.checksum)||!Number.isSafeInteger(d.fileSizeBytes)||d.fileSizeBytes<1||d.fileSizeBytes>maxCiphertext||
    typeof row.encryptedMetadata!=='string'||!row.encryptedMetadata.length)return mismatch();
  return {id:row.id,companyId:row.companyId,employeeId:row.employeeId,documentId:row.documentId,version:row.version,
    encryptedMetadata:row.encryptedMetadata,document:{id:d.id,companyId:d.companyId,documentTypeId:d.documentTypeId,storageProvider:d.storageProvider,
    storageKey:d.storageKey,checksum:d.checksum,fileSizeBytes:d.fileSizeBytes,isActive:d.isActive,fileName:d.fileName,mimeType:d.mimeType}};
}
/** Join the existing authorized read, canonical storage read, second authorized
 * transaction and plaintext custody. The caller owns both live authorization
 * checks and audit within transact; no source from an HTTP body is accepted. */
export async function withHrPinnedDownload<T extends {bytes:Buffer}>(
  initial:DownloadRow|null, read:(key:string)=>Promise<Buffer>,
  transact:(open:(current:DownloadRow|null,decode:(encrypted:Buffer)=>T)=>T)=>Promise<T>,
):Promise<T>{
  const pin=snapshot(initial);
  const encrypted=await read(pin.document.storageKey);
  try{
    return await withHrDownloadCustody<T>(register=>transact((current,decode)=>{
      const observed=snapshot(current);
      if(JSON.stringify(observed)!==JSON.stringify(pin)||encrypted.length!==pin.document.fileSizeBytes||
        createHash('sha256').update(encrypted).digest('hex')!==pin.document.checksum)return mismatch();
      const result=decode(encrypted);register(result.bytes);return result;
    }));
  }finally{encrypted.fill(0);}
}
