// Pure final binding check for a held consolidated submission. The earlier
// discovery is not authority: the ordinary family binder must reproduce the
// complete revision union after the Project writer fence has opened. A
// historical-only Project remains locked; current submission needs >=2 Projects.
export type ConsolidatedAllocation=Readonly<{allocationCompanyId:string|null;allocationProjectId:string|null}>;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function matchesHeldConsolidatedSubmissionScope(companyId:string,expected:readonly string[],observed:readonly string[],
 current:readonly ConsolidatedAllocation[]):boolean {
 if(!uuid.test(companyId)||expected.length<2||observed.length!==expected.length||
   new Set(expected).size!==expected.length||new Set(observed).size!==observed.length||
   expected.some(id=>!uuid.test(id))||observed.some(id=>!expected.includes(id))||!current.length)return false;
 const projects=new Set<string>();
 for(const line of current){
  if(line.allocationCompanyId!==companyId||!line.allocationProjectId||!expected.includes(line.allocationProjectId))return false;
  projects.add(line.allocationProjectId);
 }
 return projects.size>=2;
}
