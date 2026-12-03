// Raw line-consumption projection for a proposed PO revision. No approved
// availability basis, adjustments, FX, other commitment classes or reservations.
type Line = Readonly<{id:string;amount:string;wbsId:string|null;costCodeId:string|null}>;
type Commitment = Readonly<{orderId:string;revisionNo:number;projectId:string;currencyCode:string;line:Line;quotationAwardId:string}>;
type Head = Readonly<{poNumber:string;orderId:string;revisionNo:number;cancelled:boolean;currencyCode:string;lineCount:number}>;
type Snapshot = Readonly<{familyHeads:readonly Head[];budgets:readonly {id:string;companyId:string;projectId:string;currencyCode:string|null}[];commitments:readonly Commitment[];affectedProjectIds:readonly string[];completeBudgetAvailability:false}>;
type Proposal = Readonly<{companyId:string;poNumber:string;orderId:string;revisionNo:number;previousApprovedOrderId:string|null;lines:readonly Commitment[]} >;
const hold=():never=>{throw Error('XP_BUDGET_REPLACEMENT_HOLD');};
const nonblank=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.trim()===v;
const scale=100000000n;
function units(v:string){if(!/^[0-9]+(?:\.[0-9]{1,8})?$/.test(v))hold();const [w,f='']=v.split('.');return BigInt(w!)*scale+BigInt(f.padEnd(8,'0'));}
function decimal(v:bigint){const n=v<0n?-v:v;return (v<0n?'-':'')+(n/scale).toString()+'.'+(n%scale).toString().padStart(8,'0');}

// Caller must supply a canonical locked snapshot covering ALL affected Projects
// and a persisted candidate + its actual previous effective approved member.
// This is a projection only; never trust HTTP values or infer family eligibility.
export function projectXpBudgetReplacement(snapshot:Snapshot,proposal:Proposal){
 if(snapshot.completeBudgetAvailability!==false||!nonblank(proposal.companyId)||!nonblank(proposal.poNumber)||!nonblank(proposal.orderId)||
    !Number.isSafeInteger(proposal.revisionNo)||proposal.revisionNo<0||!proposal.lines.length||
    proposal.previousApprovedOrderId===proposal.orderId)hold();
 const budgets=new Map<string,{id:string;currencyCode:string}>();
 for(const b of snapshot.budgets){
  if(b.companyId!==proposal.companyId||!nonblank(b.id)||!nonblank(b.projectId)||!b.currencyCode||!/^[A-Z]{3}$/.test(b.currencyCode)||budgets.has(b.projectId))hold();
  budgets.set(b.projectId,{id:b.id,currencyCode:b.currencyCode!});
 }
 if(!budgets.size||snapshot.affectedProjectIds.some(id=>!budgets.has(id)))hold();
 const heads=new Map<string,Head>(),orderHeads=new Map<string,Head>();
 for(const h of snapshot.familyHeads){
  if(!nonblank(h.poNumber)||!nonblank(h.orderId)||!Number.isSafeInteger(h.revisionNo)||h.revisionNo<0||typeof h.cancelled!=='boolean'||!Number.isSafeInteger(h.lineCount)||h.lineCount<1||!/^[A-Z]{3}$/.test(h.currencyCode)||heads.has(h.poNumber)||orderHeads.has(h.orderId))hold();
  heads.set(h.poNumber,h);orderHeads.set(h.orderId,h);
 }
 const head=heads.get(proposal.poNumber);
 // Never subtract an unrelated family or revive a cancelled approved family.
 if(head?(head.cancelled||head.orderId!==proposal.previousApprovedOrderId||head.revisionNo>=proposal.revisionNo):proposal.previousApprovedOrderId!==null)hold();
 if(orderHeads.has(proposal.orderId))hold();
 const seenLines=new Set<string>(),seenAwards=new Set<string>(),retainedAwards=new Set<string>();
 const before=snapshot.commitments;const after:Commitment[]=[];let priorCount=0;
 const counts=new Map<string,number>();
 function validate(c:Commitment){
  if(!nonblank(c.orderId)||!Number.isSafeInteger(c.revisionNo)||c.revisionNo<0||!nonblank(c.quotationAwardId)||
     !nonblank(c.line.id)||!budgets.has(c.projectId)||budgets.get(c.projectId)?.currencyCode!==c.currencyCode||
     (c.line.wbsId!==null&&!nonblank(c.line.wbsId))||(c.line.costCodeId!==null&&!nonblank(c.line.costCodeId)))hold();
  units(c.line.amount);
 }
 for(const c of before){
  validate(c);const h=orderHeads.get(c.orderId);
  if(!h||h.cancelled||h.revisionNo!==c.revisionNo||h.currencyCode!==c.currencyCode||seenLines.has(c.line.id)||seenAwards.has(c.quotationAwardId))hold();
  seenLines.add(c.line.id);seenAwards.add(c.quotationAwardId);counts.set(c.orderId,(counts.get(c.orderId)??0)+1);
  if(c.orderId===proposal.previousApprovedOrderId){if(c.revisionNo>=proposal.revisionNo)hold();priorCount++;continue;}
  retainedAwards.add(c.quotationAwardId);after.push(c);
 }
 for(const h of heads.values())if((counts.get(h.orderId)??0)!==(h.cancelled?0:h.lineCount))hold();
 if(proposal.previousApprovedOrderId!==null&&(!nonblank(proposal.previousApprovedOrderId)||!priorCount))hold();
 const proposedAwards=new Set<string>();
 for(const c of proposal.lines){
  validate(c);if(c.orderId!==proposal.orderId||c.revisionNo!==proposal.revisionNo||(head&&head.currencyCode!==c.currencyCode)||c.currencyCode!==proposal.lines[0]?.currencyCode||seenLines.has(c.line.id)||
    retainedAwards.has(c.quotationAwardId)||proposedAwards.has(c.quotationAwardId))hold();
  seenLines.add(c.line.id);proposedAwards.add(c.quotationAwardId);after.push(c);
 }
 const dimensions=new Map<string,{projectId:string;currencyCode:string;wbsId:string|null;costCodeId:string|null;before:bigint;after:bigint}>();
 const projects=new Map<string,{projectId:string;currencyCode:string;before:bigint;after:bigint}>();
 for(const [projectId,b] of budgets)projects.set(projectId,{projectId,currencyCode:b.currencyCode,before:0n,after:0n});
 function add(c:Commitment,kind:'before'|'after'){
  const amount=units(c.line.amount);projects.get(c.projectId)![kind]+=amount;
  const fields={projectId:c.projectId,currencyCode:c.currencyCode,wbsId:c.line.wbsId,costCodeId:c.line.costCodeId};
  const key=JSON.stringify([fields.projectId,fields.currencyCode,fields.wbsId,fields.costCodeId]);
  const row=dimensions.get(key)??{...fields,before:0n,after:0n};row[kind]+=amount;dimensions.set(key,row);
 }
 for(const c of before)add(c,'before');for(const c of after)add(c,'after');
 function rows<T extends {before:bigint;after:bigint}>(map:Map<string,T>){return [...map.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,r])=>{const {before,after,...fields}=r;return {...fields,beforeRaw:decimal(before),afterRaw:decimal(after),deltaRaw:decimal(after-before)};});}
 return {projects:rows(projects),dimensions:rows(dimensions),completeBudgetAvailability:false as const,runtimeAdmission:false as const};
}
