type CodingOptions={wbs:readonly {id:string}[];costCodes:readonly {id:string}[]};
type CodingLine={wbsId:string|null;costCodeId:string|null;remove?:true};
export function xpDraftCoding(line:CodingLine,options:CodingOptions|undefined){
 const wbsValid=line.wbsId===null||Boolean(options?.wbs.some(w=>w.id===line.wbsId));
 const costCodeValid=line.costCodeId===null||Boolean(options?.costCodes.some(c=>c.id===line.costCodeId));
 return {wbsValid,costCodeValid,valid:line.remove===true||(wbsValid&&costCodeValid)};
}
