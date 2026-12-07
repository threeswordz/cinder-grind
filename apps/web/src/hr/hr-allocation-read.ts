type AllocationRead<T> = {isSuccess:boolean;isError:boolean;isFetching:boolean;isPaused:boolean;data?:T|undefined};
/** Current scope evidence only; an offline-paused query can retain success and data. */
export function currentAllocationRead<T>(query:AllocationRead<T>,authorized:boolean):T|undefined {
 return authorized&&query.isSuccess&&!query.isError&&!query.isFetching&&!query.isPaused?query.data:undefined;
}
