import {ConflictException,ForbiddenException} from '@nestjs/common';
import type {XpAuthorityReadTransaction} from '../authorization/xp-authority-transaction';

// Called after Company fence, family and award locks, before any custody
// row lock. The IDs must come from persisted source scope, never HTTP input.
// This uses the existing legacy receiving namespace, not an XP-only lock.
export async function lockXpReceivingProjects(context:XpAuthorityReadTransaction,projectIds:readonly string[]){
 const projects=[...new Set(projectIds)].sort();
 if(!projects.length||projects.some(id=>!id))throw new ForbiddenException({code:'XP_ROOT_PROJECT_SCOPE_REQUIRED'});
 for(const projectId of projects){
  const rows=await context.tx.$queryRaw<{acquired:boolean}[]>`SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(${'receiving-project:'+projectId},0)) AS acquired`;
  if(rows.length!==1||rows[0]?.acquired!==true)throw new ConflictException({code:'XP_ROOT_RETRY',detail:'Retry the complete receiving operation.'});
 }
 return projects;
}
