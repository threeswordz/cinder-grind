// INF02: read-only scheduling advice. A due capture still needs a drained site and operator authority.
import {realpathSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {inspectCaptureRoot} from './recovery-capture-inspect.mjs';
import {checkEncryptedCopyFreshness} from './encrypted-copy-freshness.mjs';
const RPO_SECONDS=86400;
const flags={writeCount:0,captureAuthorized:false,contentAuthenticated:false,offsiteLocationVerified:false,restoreVerified:false,productionAuthorized:false};
const hold=code=>({status:'HOLD',code,...flags});
const disjoint=(a,b)=>a!==b&&!a.startsWith(b+'/')&&!b.startsWith(a+'/');
export function decideCaptureSchedule(inspection,freshness,leadSeconds,nowMs=freshness?.evaluatedAtMs){
 if(!Number.isSafeInteger(leadSeconds)||leadSeconds<1||leadSeconds>=RPO_SECONDS)return hold('SCHEDULE_LEAD_INVALID');
 if(inspection?.status!=='CAPTURE_ROOT_INSPECTED')return hold('SCHEDULE_CAPTURE_ROOT_HOLD');
 const within=freshness?.status==='PINNED_COPY_CAPTURE_WITHIN_24H';
 const overdue=freshness?.status==='HOLD'&&freshness.code==='FRESHNESS_24H_EXCEEDED';
 const captured=freshness?.capturedAtMs,evaluated=freshness?.evaluatedAtMs;
 if((!within&&!overdue)||!Number.isSafeInteger(captured)||!Number.isSafeInteger(evaluated)||evaluated<captured||
    freshness.captureAgeSeconds!==Math.floor((evaluated-captured)/1000)||within!==(evaluated-captured<=RPO_SECONDS*1000))return hold('SCHEDULE_FRESHNESS_UNVERIFIED');
 if(!Number.isSafeInteger(nowMs)||nowMs<evaluated)return hold('SCHEDULE_CLOCK_INVALID');
 const ageMs=nowMs-captured,age=Math.floor(ageMs/1000);
 if(ageMs>RPO_SECONDS*1000)return {status:'CAPTURE_OVERDUE_OPERATOR_ACTION_REQUIRED',captureAgeSeconds:age,...flags};
 return {status:age>=RPO_SECONDS-leadSeconds?'CAPTURE_DUE_OPERATOR_ACTION_REQUIRED':'CAPTURE_NOT_DUE_BY_BYTE_PIN',captureAgeSeconds:age,secondsUntilRpo:RPO_SECONDS-age,...flags};
}
export async function preflightRecoverySchedule({captureRoot,copyRoot,receiptSha256,expectedFingerprint,expectedRelease,leadSeconds,nowMs}){
 if(!Number.isSafeInteger(leadSeconds)||leadSeconds<1||leadSeconds>=RPO_SECONDS)return hold('SCHEDULE_LEAD_INVALID');
 if(typeof captureRoot!=='string'||typeof copyRoot!=='string'||resolve(captureRoot)!==captureRoot||resolve(copyRoot)!==copyRoot||!disjoint(captureRoot,copyRoot))return hold('SCHEDULE_ROOTS_INVALID');
 const inspection=await inspectCaptureRoot(captureRoot);
 if(inspection.status!=='CAPTURE_ROOT_INSPECTED')return hold('SCHEDULE_CAPTURE_ROOT_HOLD');
 const freshness=await checkEncryptedCopyFreshness({root:copyRoot,receiptSha256,expectedFingerprint,expectedRelease,nowMs});
 // Reinspect after potentially long streaming byte verification. Never use this as a capture lock.
 const finalInspection=await inspectCaptureRoot(captureRoot);
 if(JSON.stringify(inspection)!==JSON.stringify(finalInspection))return hold('SCHEDULE_CAPTURE_ROOT_CHANGED');
 // Assess the exact age after the final inspection, not at the earlier byte-check sample.
 return decideCaptureSchedule(finalInspection,freshness,leadSeconds,nowMs??Date.now());
}
if(process.argv[1]&&pathToFileURL(realpathSync(process.argv[1])).href===import.meta.url){
 const [captureRoot,copyRoot,receiptSha256,expectedFingerprint,expectedRelease,lead]=process.argv.slice(2);
 const result=process.argv.length===8&&/^[1-9][0-9]{0,4}$/u.test(lead)?await preflightRecoverySchedule({captureRoot,copyRoot,receiptSha256,expectedFingerprint,expectedRelease,leadSeconds:Number(lead)}):hold('SCHEDULE_INPUT_INVALID');
 console.log(JSON.stringify(result));if(result.status==='HOLD'||result.status==='CAPTURE_OVERDUE_OPERATOR_ACTION_REQUIRED'||result.status==='CAPTURE_DUE_OPERATOR_ACTION_REQUIRED')process.exitCode=1;
}
