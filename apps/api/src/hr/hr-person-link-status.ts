/** A verified relationship may be checked only after both source and target
 * have been independently authorized. No person IDs or other linked episodes
 * leave this classification. This is not a write receipt or merge authority. */
export function personLinkStatus(targetPersonId:string|null,sourcePersonId:string|null){
  if(targetPersonId===null||sourcePersonId===null)return 'NOT_LINKED' as const;
  return targetPersonId===sourcePersonId?'LINKED' as const:'SEPARATE_GROUPS' as const;
}
