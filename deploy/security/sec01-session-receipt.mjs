import assert from 'node:assert/strict';
const fields=['id','userId','tokenHash','csrfTokenHash','expiresAt','revokedAt'];
const validDate=d=>d instanceof Date&&Number.isFinite(d.getTime());
function index(rows){
 assert.ok(Array.isArray(rows)&&rows.length>0,'SESSION_SNAPSHOT_HOLD');const map=new Map();
 for(const r of rows){assert.ok(r&&Object.keys(r).sort().join(',')===fields.slice().sort().join(',')&&typeof r.id==='string'&&typeof r.userId==='string'&&/^[a-f0-9]{64}$/.test(r.tokenHash)&&/^[a-f0-9]{64}$/.test(r.csrfTokenHash)&&validDate(r.expiresAt)&&(r.revokedAt===null||validDate(r.revokedAt))&&!map.has(r.id),'SESSION_ROW_HOLD');map.set(r.id,r);}
 return map;
}
const same=(a,b)=>a.id===b.id&&a.userId===b.userId&&a.tokenHash===b.tokenHash&&a.csrfTokenHash===b.csrfTokenHash&&a.expiresAt.getTime()===b.expiresAt.getTime();
const sameRevocation=(a,b)=>a.revokedAt===null?b.revokedAt===null:b.revokedAt!==null&&a.revokedAt.getTime()===b.revokedAt.getTime();
export function verifyExpiry(before,after,target,now){
 const old=index(before),next=index(after);assert.ok(validDate(now)&&old.size===next.size&&old.has(target),'EXPIRY_TARGET_HOLD');
 for(const [id,a] of old){const b=next.get(id);assert.ok(b&&sameRevocation(a,b),'EXPIRY_SCOPE_HOLD');if(id===target){assert.ok(a.revokedAt===null&&a.expiresAt>now&&b.expiresAt<=now&&same({...a,expiresAt:b.expiresAt},b),'EXPIRY_TRANSITION_HOLD');}else assert.ok(same(a,b),'EXPIRY_PEER_CHANGED');}
 return true;
}
export function verifyReset(before,after,targetUser,started,ended){
 const old=index(before),next=index(after);assert.ok(validDate(started)&&validDate(ended)&&started<=ended&&old.size===next.size,'RESET_SNAPSHOT_HOLD');let revoked=0,peers=0;
 for(const [id,a] of old){const b=next.get(id);assert.ok(b&&same(a,b),'RESET_IDENTITY_OR_SECRET_CHANGED');if(a.userId===targetUser&&a.revokedAt===null){assert.ok(b.revokedAt!==null&&b.revokedAt>=started&&b.revokedAt<=ended,'RESET_REVOCATION_HOLD');revoked++;}else{assert.ok(sameRevocation(a,b),'RESET_UNRELATED_SESSION_CHANGED');if(a.userId!==targetUser&&a.revokedAt===null)peers++;}}
 assert.ok(revoked>=2&&peers>=1,'RESET_POSITIVE_CONTROLS_REQUIRED');return {revoked,peers,productionAuthorized:false};
}
