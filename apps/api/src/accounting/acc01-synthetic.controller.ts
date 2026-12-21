import {Body,Controller,Get,Header,Inject,NotFoundException,Param,Post,Req,UnauthorizedException,UseGuards} from '@nestjs/common';
import {AuthGuard} from '../auth/auth.guard';
import {CsrfGuard} from '../auth/csrf.guard';
import type {AuthenticatedRequest} from '../auth/auth.types';
import {PermissionGuard} from '../authorization/permission.guard';
import {RequirePermissions} from '../authorization/permissions.decorator';
import * as input from '../hr/hr-input';
import {SyntheticLedgerService} from './synthetic-ledger.service';

/** Disposable composition only. No provider or route registered in the application. */
export const ACC01_SYNTHETIC_SCOPES=Symbol('ACC01_SYNTHETIC_SCOPES');
export type Acc01SyntheticScopes=ReadonlyMap<string,SyntheticLedgerService>;
function auth(req:AuthenticatedRequest){
 if(!req.auth)throw new UnauthorizedException();
 return req.auth;
}
@Controller('accounting/synthetic-scopes')
@UseGuards(AuthGuard,PermissionGuard)
@RequirePermissions('accounting.synthetic.view')
export class Acc01SyntheticController{
 constructor(@Inject(ACC01_SYNTHETIC_SCOPES) private readonly scopes:Acc01SyntheticScopes){}
 private scope(id:string){
  const svc=this.scopes.get(input.uuid(id));
  if(process.env.NODE_ENV!=='test'||!svc)throw new NotFoundException({code:'GL_NOT_FOUND'});
  return svc;
 }
 @Get(':scopeId/projects')
 @Header('Cache-Control','private, no-store')
 async projects(@Req() req:AuthenticatedRequest,@Param('scopeId') id:string){return {data:await this.scope(id).projects(auth(req))};}
 @Get(':scopeId/accounts')
 @Header('Cache-Control','private, no-store')
 async accounts(@Req() req:AuthenticatedRequest,@Param('scopeId') id:string){return {data:await this.scope(id).accounts(auth(req))};}
 @Post(':scopeId/accounts')
 @RequirePermissions('accounting.synthetic.view','accounting.synthetic.accounts')
 @UseGuards(CsrfGuard)
 @Header('Cache-Control','private, no-store')
 async createAccount(@Req() req:AuthenticatedRequest,@Param('scopeId') id:string,@Body() body:unknown){return {data:await this.scope(id).createAccount(auth(req),body)};}
 @Get(':scopeId/periods')
 @Header('Cache-Control','private, no-store')
 async periods(@Req() req:AuthenticatedRequest,@Param('scopeId') id:string){return {data:await this.scope(id).periods(auth(req))};}
 @Post(':scopeId/periods')
 @RequirePermissions('accounting.synthetic.view','accounting.synthetic.periods')
 @UseGuards(CsrfGuard)
 @Header('Cache-Control','private, no-store')
 async createPeriod(@Req() req:AuthenticatedRequest,@Param('scopeId') id:string,@Body() body:unknown){return {data:await this.scope(id).createPeriod(auth(req),body)};}
 @Post(':scopeId/periods/:periodId/lock')
 @RequirePermissions('accounting.synthetic.view','accounting.synthetic.periods')
 @UseGuards(CsrfGuard)
 @Header('Cache-Control','private, no-store')
 async lock(@Req() req:AuthenticatedRequest,@Param('scopeId') id:string,@Param('periodId') period:string,@Body() body:unknown){
  const v=input.object(body,['expectedEvidenceFingerprint']);return {data:await this.scope(id).lockPeriod(auth(req),period,v.expectedEvidenceFingerprint)};
 }
 @Get(':scopeId/mapping')
 @Header('Cache-Control','private, no-store')
 async mapping(@Req() req:AuthenticatedRequest,@Param('scopeId') id:string){return {data:await this.scope(id).mapping(auth(req))};}
 @Post(':scopeId/mapping')
 @RequirePermissions('accounting.synthetic.view','accounting.synthetic.mapping')
 @UseGuards(CsrfGuard)
 @Header('Cache-Control','private, no-store')
 async register(@Req() req:AuthenticatedRequest,@Param('scopeId') id:string,@Body() body:unknown){return {data:await this.scope(id).registerMapping(auth(req),body)};}
 @Post(':scopeId/preview')
 @RequirePermissions('accounting.synthetic.view','accounting.synthetic.draft')
 @UseGuards(CsrfGuard)
 @Header('Cache-Control','private, no-store')
 async preview(@Req() req:AuthenticatedRequest,@Param('scopeId') id:string,@Body() body:unknown){return {data:await this.scope(id).preview(auth(req),body)};}
 @Post(':scopeId/drafts')
 @RequirePermissions('accounting.synthetic.view','accounting.synthetic.draft')
 @UseGuards(CsrfGuard)
 @Header('Cache-Control','private, no-store')
 async save(@Req() req:AuthenticatedRequest,@Param('scopeId') id:string,@Body() body:unknown){return {data:await this.scope(id).saveDraft(auth(req),body)};}
 @Get(':scopeId/drafts/:draftId')
 @Header('Cache-Control','private, no-store')
 async draft(@Req() req:AuthenticatedRequest,@Param('scopeId') id:string,@Param('draftId') draftId:string){return {data:await this.scope(id).draftById(auth(req),draftId)};}
 @Post(':scopeId/drafts/:draftId/post')
 @RequirePermissions('accounting.synthetic.view','accounting.synthetic.post')
 @UseGuards(CsrfGuard)
 @Header('Cache-Control','private, no-store')
 async post(@Req() req:AuthenticatedRequest,@Param('scopeId') id:string,@Param('draftId') draftId:string,@Body() body:unknown){
  const v=input.object(body,['expectedVersion']);return {data:await this.scope(id).postDraft(auth(req),draftId,input.integer(v.expectedVersion,1))};
 }
 @Get(':scopeId/periods/:periodId/drafts')
 @Header('Cache-Control','private, no-store')
 async drafts(@Req() req:AuthenticatedRequest,@Param('scopeId') id:string,@Param('periodId') period:string){return {data:await this.scope(id).drafts(auth(req),period)};}
 @Get(':scopeId/periods/:periodId/journals')
 @Header('Cache-Control','private, no-store')
 async journals(@Req() req:AuthenticatedRequest,@Param('scopeId') id:string,@Param('periodId') period:string){return {data:await this.scope(id).journals(auth(req),period)};}
 @Get(':scopeId/journals/:sourceEventKey')
 @Header('Cache-Control','private, no-store')
 async journal(@Req() req:AuthenticatedRequest,@Param('scopeId') id:string,@Param('sourceEventKey') key:string){return {data:await this.scope(id).journalBySource(auth(req),key)};}
 @Post(':scopeId/journals/:journalId/reverse')
 @RequirePermissions('accounting.synthetic.view','accounting.synthetic.reverse')
 @UseGuards(CsrfGuard)
 @Header('Cache-Control','private, no-store')
 async reverse(@Req() req:AuthenticatedRequest,@Param('scopeId') id:string,@Param('journalId') journalId:string,@Body() body:unknown){return {data:await this.scope(id).reverse(auth(req),journalId,body)};}
 @Get(':scopeId/periods/:periodId/close-preflight')
 @Header('Cache-Control','private, no-store')
 async closePreflight(@Req() req:AuthenticatedRequest,@Param('scopeId') id:string,@Param('periodId') period:string){return {data:await this.scope(id).closePreflight(auth(req),period)};}
 @Get(':scopeId/periods/:periodId/trial-balance')
 @Header('Cache-Control','private, no-store')
 async balance(@Req() req:AuthenticatedRequest,@Param('scopeId') id:string,@Param('periodId') period:string){return {data:await this.scope(id).balance(auth(req),period)};}
 @Get(':scopeId/periods/:periodId/trial-balance-export')
 @Header('Cache-Control','private, no-store')
 async balanceExport(@Req() req:AuthenticatedRequest,@Param('scopeId') id:string,@Param('periodId') period:string){return {data:await this.scope(id).balanceExport(auth(req),period)};}
 @Get(':scopeId/periods/:periodId/financial-movements')
 @Header('Cache-Control','private, no-store')
 async financialMovements(@Req() req:AuthenticatedRequest,@Param('scopeId') id:string,@Param('periodId') period:string){return {data:await this.scope(id).financialMovements(auth(req),period)};}
 @Get(':scopeId/periods/:periodId/profit-loss-movements')
 @Header('Cache-Control','private, no-store')
 async profitLossMovements(@Req() req:AuthenticatedRequest,@Param('scopeId') id:string,@Param('periodId') period:string){return {data:await this.scope(id).profitLossMovements(auth(req),period)};}
}
