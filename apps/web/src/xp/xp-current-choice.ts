// Only choices from the currently authorized, settled read may be submitted.
// useXpRead suppresses data while fetching, on error and when disabled.
export function isXpCurrentChoice<T>(options:readonly T[]|undefined,selected:string,value:(option:T)=>string):boolean{
 return Boolean(selected)&&Boolean(options?.some(option=>value(option)===selected));
}
