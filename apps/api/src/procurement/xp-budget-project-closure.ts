// Internal budget scope expansion. Every historical/current allocation in
// every connected submitted/approved family is locked before reading spend.
import type { XpAuthorityReadTransaction } from '../authorization/xp-authority-transaction';
import { ConflictException } from '@nestjs/common';

export async function discoverXpBudgetProjectClosure(
  {tx,auth}:XpAuthorityReadTransaction, seed:readonly string[], assertProject:(id:string)=>Promise<void>,
) {
  const projects=new Set(seed);
  const hold=():never=>{throw new ConflictException({code:'XP_BUDGET_D02_SOURCE_HOLD',detail:'Incomplete shared PO project scope.'});};
  if(!projects.size||projects.size!==seed.length||seed.some(id=>!id))hold();
  for(const id of [...projects].sort())await assertProject(id);
  // First Company authority fence and Serializable transaction already owned.
  // A connected component may span more projects via another PO family.
  for(;;) {
    const ids=[...projects].sort();
    const families=await tx.purchaseOrder.findMany({where:{companyId:auth.companyId,OR:[
      {projectId:{in:ids}},{lines:{some:{allocationProjectId:{in:ids}}}},
    ]},select:{poNumber:true},distinct:['poNumber']});
    const rows=await tx.purchaseOrder.findMany({where:{companyId:auth.companyId,
      poNumber:{in:families.map(f=>f.poNumber)},approvalInstanceId:{not:null}},
      select:{scopeKind:true,projectId:true,lines:{select:{allocationCompanyId:true,allocationProjectId:true}}}});
    const next=new Set<string>();
    for(const row of rows){
      if(row.scopeKind==='SINGLE_PROJECT'){
        if(!row.projectId||row.lines.some(l=>l.allocationCompanyId!==null||l.allocationProjectId!==null))return hold();
        next.add(row.projectId);
      }else if(row.scopeKind==='CONSOLIDATED'&&row.projectId===null){
        const allocated=new Set<string>();
        for(const line of row.lines){
          if(line.allocationCompanyId!==auth.companyId||!line.allocationProjectId)return hold();
          allocated.add(line.allocationProjectId);
        }
        if(allocated.size<2)return hold();
        for(const id of allocated)next.add(id);
      }else return hold();
    }
    for(const id of [...next].sort())if(!projects.has(id)){await assertProject(id);projects.add(id);}
    if(projects.size===ids.length)return Object.freeze(ids);
  }
}
