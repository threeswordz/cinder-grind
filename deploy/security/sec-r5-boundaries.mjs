import assert from 'node:assert/strict';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function assignments(rows){const map=new Map();for(const r of rows){assert.ok(r&&[r.id,r.companyId,r.userId,r.roleId].every(x=>typeof x==='string'&&uuid.test(x))&&!map.has(r.id),'ASSIGNMENT_SHAPE');map.set(r.id,r);}return map;}
export function verifyGrant({before,after,audits,logs,companyId,actorId,targetId,roleId,correlationId,path}){
 assert.ok([companyId,actorId,targetId,roleId,correlationId].every(x=>uuid.test(x))&&actorId!==targetId&&path==='/api/v1/admin/users/'+targetId+'/roles','GRANT_BINDING');
 const a=assignments(before),b=assignments(after),old=[...a.values()].filter(x=>x.userId===targetId),next=[...b.values()].filter(x=>x.userId===targetId);
 assert.ok(old.length>0&&old.every(x=>x.companyId===companyId)&&next.length===1&&next[0].companyId===companyId&&next[0].roleId===roleId&&!old.some(x=>x.roleId===roleId),'GRANT_TRANSITION');
 const peers=m=>[...m.values()].filter(x=>x.userId!==targetId).map(x=>[x.id,x.companyId,x.userId,x.roleId].join(':')).sort();assert.ok(JSON.stringify(peers(a))===JSON.stringify(peers(b)),'GRANT_PEER_CHANGED');
 const rows=audits.filter(x=>x.correlationId===correlationId);assert.ok(rows.length===2&&rows.every(x=>x.companyId===companyId&&x.actorUserId===actorId&&x.entityType==='USER'&&x.entityId===targetId),'GRANT_AUDIT_BINDING');
 const change=rows.find(x=>x.action==='REPLACE_ROLES'),revocation=rows.find(x=>x.action==='XP_SECURITY_REVOCATION');
 assert.ok(change&&revocation&&JSON.stringify(change.oldValues)===JSON.stringify({roleIds:old.map(x=>x.roleId).sort()})&&Object.keys(change.newValues).sort().join(',')==='roleIds,sessionsRevoked'&&JSON.stringify(change.newValues.roleIds)===JSON.stringify([roleId])&&change.newValues.sessionsRevoked===true&&revocation.oldValues===null&&Object.keys(revocation.newValues).sort().join(',')==='reason,scope'&&revocation.newValues.reason==='USER_ROLES_REPLACED'&&revocation.newValues.scope==='USER','GRANT_AUDIT_CONTENT');
 const match=logs.filter(x=>x.correlationId===correlationId);assert.ok(match.length===1&&match[0].event==='http.request'&&match[0].method==='PUT'&&match[0].path===path&&match[0].status===200,'GRANT_COMPLETION_LOG');return true;
}
export async function verifyDocumentBoundary({listing,ordinary,privateFile,ordinaryId,privateId,ordinaryBytes,privateBytes}){
 assert.ok(uuid.test(ordinaryId)&&uuid.test(privateId)&&ordinaryId!==privateId&&ordinaryBytes.length>0&&privateBytes.length>0&&!Buffer.from(ordinaryBytes).equals(Buffer.from(privateBytes)),'DOCUMENT_BINDINGS');
 for(const r of [listing,ordinary,privateFile])assert.ok(r.status===200&&/(?:^|,)\s*no-store\s*(?:,|$)/i.test(r.headers.get('cache-control')??''),'DOCUMENT_CACHE_OR_STATUS');
 const body=await listing.text();let data;try{data=JSON.parse(body).data;}catch{throw Error('DOCUMENT_LIST_SHAPE');}
 assert.ok(Array.isArray(data)&&data.length===1&&data[0].id===ordinaryId&&!body.includes(privateId)&&!body.includes(Buffer.from(privateBytes).toString('utf8')),'DOCUMENT_LIST_DISCLOSURE');
 for(const [r,bytes] of [[ordinary,ordinaryBytes],[privateFile,privateBytes]])assert.ok(r.headers.get('content-disposition')?.startsWith('attachment;')&&Buffer.from(await r.arrayBuffer()).equals(Buffer.from(bytes)),'DOCUMENT_BYTES_OR_HEADERS');
 return true;
}
