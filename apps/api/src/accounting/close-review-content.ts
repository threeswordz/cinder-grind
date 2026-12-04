// Supplement the existing synthetic close fingerprint with facts not covered by V1.
// This is comparison evidence only: unsealed movements never enter trial balance.
type Draft={id:string;makerUserId:string;lines:unknown};
type Line={id:string;companyId:string;journalId:string;lineNo:number;accountId:string;projectId:string|null;side:string;amountSatang:bigint};
type Journal={id:string;sealedAt:Date|null;lines:readonly Line[];draftRevisionId?:string|null};
type Account={id:string;companyId:string;code:string;name:string;accountType:string};
const fail=():never=>{throw Error('GL_CLOSE_CONTENT_INVALID');};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const order=(a:string,b:string)=>a<b?-1:a>b?1:0;
const shape=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const id=(v:unknown):v is string=>typeof v==='string'&&uuid.test(v);
export function closeReviewContent(companyId:string,drafts:readonly Draft[],journals:readonly Journal[],accounts:readonly Account[]){
 if(!id(companyId)||drafts.length>1000||journals.length>1000||accounts.length>1000)return fail();
 const draftIds=new Set<string>(),journalIds=new Set<string>(),lineIds=new Set<string>(),accountIds=new Set<string>();
 const draftFacts=new Map<string,unknown[][]>();
 const d=[...drafts].sort((a,b)=>order(a.id,b.id)).map(r=>{
  if(!id(r.id)||!id(r.makerUserId)||draftIds.has(r.id)||!Array.isArray(r.lines)||r.lines.length<2||r.lines.length>1000)return fail();
  draftIds.add(r.id);let debit=0n,credit=0n;
  const lines=r.lines.map(l=>{
   if(!shape(l,['accountId','projectId','side','amount'])||!id(l.accountId)||(l.projectId!==null&&!id(l.projectId))||(l.side!=='DEBIT'&&l.side!=='CREDIT')||typeof l.amount!=='string'||!/^(0|[1-9]\d{0,15})\.\d{2}$/.test(l.amount))return fail();
   const amount=BigInt(l.amount.replace('.',''));if(amount<=0n)return fail();
   if(l.side==='DEBIT')debit+=amount;else credit+=amount;
   return [l.accountId,l.projectId,l.side,amount.toString()];
  });
  if(debit!==credit)return fail();draftFacts.set(r.id,lines);return [r.id,r.makerUserId,lines];
 });
 const j=[...journals].sort((a,b)=>order(a.id,b.id)).map(r=>{
  if(!id(r.id)||journalIds.has(r.id)||r.lines.length>1000)return fail();journalIds.add(r.id);
  const positions=new Set<number>();
  const lines=[...r.lines].sort((a,b)=>a.lineNo-b.lineNo).map(l=>{
   if(!id(l.id)||lineIds.has(l.id)||l.companyId!==companyId||l.journalId!==r.id||!id(l.accountId)||(l.projectId!==null&&!id(l.projectId))||!Number.isSafeInteger(l.lineNo)||l.lineNo<1||positions.has(l.lineNo)||!['DEBIT','CREDIT'].includes(l.side)||typeof l.amountSatang!=='bigint'||l.amountSatang<=0n)return fail();
   lineIds.add(l.id);positions.add(l.lineNo);return [l.id,l.lineNo,l.accountId,l.projectId,l.side,l.amountSatang.toString()];
  });
  // The existing postDraft path appends lines in draft order with lineNo=i+1.
  // For a sealed draft-derived journal, matching totals alone cannot prove lineage.
  if(r.sealedAt!==null&&r.draftRevisionId!=null){
   const expected=draftFacts.get(r.draftRevisionId);
   if(!expected||expected.length!==lines.length||lines.some((l,i)=>l[1]!==i+1||JSON.stringify(l.slice(2))!==JSON.stringify(expected[i])))return fail();
  }
  return [r.id,r.sealedAt===null,lines];
 });
 const a=[...accounts].sort((a,b)=>order(a.id,b.id)).map(r=>{
  if(!id(r.id)||r.companyId!==companyId||accountIds.has(r.id)||!r.code||!r.name||!r.accountType)return fail();accountIds.add(r.id);return [r.id,r.code,r.name,r.accountType];
 });
 return JSON.stringify(['SYNTHETIC_CLOSE_CONTENT_V2',d,j,a]);
}
