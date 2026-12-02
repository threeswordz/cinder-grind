export type AwardRef={projectId:string;awardId:string};
type Award={id:string;supplierId:string};
// Never substitute a stale award snapshot or silently drop a selected line.
export function resolveXpAwards<T extends Award>(chosen:readonly AwardRef[],projects:readonly {id:string}[]|undefined,read:(projectId:string)=>readonly T[]|undefined,supplier?:string):{rows:(T|undefined)[];valid:boolean;supplier:string|undefined}{
 const rows=chosen.map(ref=>projects?.some(p=>p.id===ref.projectId)?read(ref.projectId)?.find(a=>a.id===ref.awardId):undefined);
 const expected=supplier??rows[0]?.supplierId;
 const valid=chosen.length===0||Boolean(expected&&new Set(chosen.map(x=>x.awardId)).size===chosen.length&&rows.every(a=>a?.supplierId===expected));
 return {rows,valid,supplier:expected};
}
