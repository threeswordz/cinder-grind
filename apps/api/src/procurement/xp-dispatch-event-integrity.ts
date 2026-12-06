// Detached persisted-event checks; no business policy, I/O or runtime grant.
export type XpDispatchEventPin=Readonly<{
 companyId:string;purchaseOrderId:string;projectIds:readonly string[];kind:string;channel:string;recipient:string;
 evidenceReference:string;pdfFileName:string|null;acknowledgesEventId:string|null;actorUserId:string;
 originSessionId:string;requestKey:string;bodyDigest:string;
}>;
type Event=XpDispatchEventPin&Readonly<{id:string;recordedAt:Date}>;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const same=(a:readonly string[],b:readonly string[])=>a.length===b.length&&a.every((v,i)=>v===b[i]);
const scope=(ids:readonly string[])=>ids.length>=2&&ids.every((id,i)=>uuid.test(id)&&(i===0||ids[i-1]!<id));
const date=(d:unknown)=>d instanceof Date&&Number.isFinite(d.getTime());
const fields=['companyId','purchaseOrderId','kind','channel','recipient','evidenceReference','pdfFileName','acknowledgesEventId','actorUserId','originSessionId','requestKey','bodyDigest'] as const;
// Match the actual stored columns, not just the request digest. This guards
// both an idempotent replay and the returned newly inserted event.
export function matchesXpDispatchEvent(row:Event,expected:XpDispatchEventPin):boolean{
 return uuid.test(row.id)&&date(row.recordedAt)&&scope(expected.projectIds)&&same(row.projectIds,expected.projectIds)&&
  /^[0-9a-f]{64}$/.test(expected.bodyDigest)&&fields.every(key=>row[key]===expected[key]);
}
// Historical ACKs remain valid after a successor or cancellation. Bind to
// the exact original DISPATCH row and its original canonical PDF identity;
// never substitute the current head or an unrelated acknowledgement.
export function matchesXpDispatchAckSource(row:Event,expected:Readonly<{id:string;companyId:string;purchaseOrderId:string;projectIds:readonly string[];pdfFileName:string}>):boolean{
 return uuid.test(expected.id)&&row.id===expected.id&&date(row.recordedAt)&&row.companyId===expected.companyId&&
  row.purchaseOrderId===expected.purchaseOrderId&&scope(expected.projectIds)&&same(row.projectIds,expected.projectIds)&&
  row.kind==='DISPATCH'&&row.acknowledgesEventId===null&&row.pdfFileName===expected.pdfFileName&&
  ['EMAIL','LINE'].includes(row.channel)&&uuid.test(row.actorUserId)&&uuid.test(row.originSessionId)&&uuid.test(row.requestKey)&&
  /^[0-9a-f]{64}$/.test(row.bodyDigest);
}
