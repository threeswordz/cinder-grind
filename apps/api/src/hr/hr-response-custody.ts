import type {ServerResponse} from 'node:http';
/** Transfer the committed plaintext buffer to the HTTP response lifetime.
 * Do not erase after stream end alone: the socket may still own the bytes.
 * Finish means data handed to the underlying system, not client receipt. */
export function bindHrResponseCustody(bytes:Uint8Array,response:Pick<ServerResponse,'once'|'off'|'destroyed'|'writableFinished'|'writableEnded'>){
 let released=false;
 const release=()=>{
  if(released)return;released=true;
  response.off('finish',release);response.off('close',release);
  bytes.fill(0);
 };
 if(response.destroyed||response.writableFinished||response.writableEnded){release();throw Error('HR_DOWNLOAD_RESPONSE_CLOSED');}
 try{response.once('finish',release);response.once('close',release);}
 catch(error){release();throw error;}
 return release;
}
