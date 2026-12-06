import {ConflictException,ForbiddenException} from '@nestjs/common';
import type {XpAuthorityReadTransaction} from '../authorization/xp-authority-transaction';
import {acquireXpReceivingProjects,XpReceivingScopeError,XpReceivingContentionError} from './xp-receiving-project-lock-contract';

// Called after Company fence, family and award locks, before any custody
// row lock. The IDs must come from persisted source scope, never HTTP input.
// This uses the existing legacy receiving namespace, not an XP-only lock.
export async function lockXpReceivingProjects(context:XpAuthorityReadTransaction,projectIds:readonly string[]){
 try{return await acquireXpReceivingProjects(context,projectIds);}
 catch(error){
  if(error instanceof XpReceivingScopeError)throw new ForbiddenException({code:'XP_ROOT_PROJECT_SCOPE_REQUIRED'});
  if(error instanceof XpReceivingContentionError)throw new ConflictException({code:'XP_ROOT_RETRY',detail:'Retry the complete receiving operation.'});
  throw error;
 }
}
