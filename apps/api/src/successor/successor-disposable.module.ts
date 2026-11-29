import {Module} from '@nestjs/common';
import {Reflector} from '@nestjs/core';
import {AuthGuard} from '../auth/auth.guard';
import {CsrfGuard} from '../auth/csrf.guard';
import {SessionService} from '../auth/session.service';
import {PermissionGuard} from '../authorization/permission.guard';
import {AuthorizationService} from '../authorization/authorization.service';
import {HR03_SYNTHETIC_SCOPES,Hr03SyntheticRequestController,type Hr03SyntheticScopes} from '../hr/requests/hr03-synthetic-request.controller';
import {ACC01_SYNTHETIC_SCOPES,Acc01SyntheticController,type Acc01SyntheticScopes} from '../accounting/acc01-synthetic.controller';

/** Explicitly constructed disposable runtime composition. Not imported by AppModule.
 * Caller supplies server-owned synthetic identities and a disposable DB session service. */
export function successorDisposableModule(sessions:SessionService,hr:Hr03SyntheticScopes,accounting:Acc01SyntheticScopes){
 if(process.env.NODE_ENV!=='test')throw new Error('SUCCESSOR_DISPOSABLE_ONLY');
 @Module({controllers:[Hr03SyntheticRequestController,Acc01SyntheticController],providers:[
  {provide:HR03_SYNTHETIC_SCOPES,useValue:new Map(hr)},
  {provide:ACC01_SYNTHETIC_SCOPES,useValue:new Map(accounting)},
  {provide:SessionService,useValue:sessions},AuthGuard,CsrfGuard,PermissionGuard,AuthorizationService,Reflector,
 ]})
 class SuccessorDisposableModule{}
 return SuccessorDisposableModule;
}
