import {Body,Controller,Header,HttpCode,Post,Req,UseGuards,ForbiddenException,UnprocessableEntityException,ConflictException,InternalServerErrorException,HttpException} from '@nestjs/common';
import type {AuthenticatedRequest} from '../auth/auth.types';
import {AuthGuard} from '../auth/auth.guard';
import {CsrfGuard} from '../auth/csrf.guard';
import {PermissionGuard} from '../authorization/permission.guard';
import {RequirePermissions} from '../authorization/permissions.decorator';
import {operationalRequestAuthority} from './operational-accounting-http-contract';
import {OPERATIONAL_CLOSE_REVIEW} from './operational-close-review';
import {OperationalSettlementReviewService} from './operational-settlement-review.service';
import {OperationalBankReviewService} from './operational-bank-review.service';
import {OperationalCloseReviewService} from './operational-close-review.service';
import {bankReport,closeReport,settlementReport,reportCommand,type CloseReport,type SettlementReport} from './operational-accounting-report';

@Controller('accounting/operational/close')
@UseGuards(AuthGuard,PermissionGuard,CsrfGuard)
export class OperationalCloseReviewController{
 constructor(private readonly reviews:OperationalCloseReviewService,private readonly bank:OperationalBankReviewService,private readonly settlements:OperationalSettlementReviewService){}
 @Post('review') @HttpCode(200) @Header('Cache-Control','private, no-store')
 @RequirePermissions(OPERATIONAL_CLOSE_REVIEW,'projects.access_all')
 async review(@Req() req:AuthenticatedRequest,@Body() body:unknown){
  try{
   const {auth}=operationalRequestAuthority(req);
   return {data:await this.reviews.review(auth,body)};
  }catch(e){
   const message=e instanceof Error?e.message:'';
   if(message==='OPERATIONAL_CLOSE_COMMAND_INVALID')throw new UnprocessableEntityException({code:message});
   if(message==='OPERATIONAL_CLOSE_REVIEW_CHANGED')throw new ConflictException({code:message});
   if(['OPERATIONAL_CLOSE_REVIEW_HOLD','OPERATIONAL_ACCOUNTING_AUTHORITY_DENIED','OPERATIONAL_PAYMENT_HANDOFF_HOLD','GL_CLOSE_CONTENT_INVALID','GL_AMOUNT_INVALID','GL_JOURNAL_INVALID','GL_JOURNAL_UNBALANCED'].includes(message)||
    (e instanceof HttpException&&[401,403,404].includes(e.getStatus())))throw new ForbiddenException({code:'OPERATIONAL_CLOSE_REVIEW_HOLD'});
   throw new InternalServerErrorException({code:'OPERATIONAL_CLOSE_REVIEW_UNAVAILABLE'});
  }
 }
 @Post('report/export') @HttpCode(200) @Header('Cache-Control','private, no-store')
 @RequirePermissions(OPERATIONAL_CLOSE_REVIEW,'projects.access_all')
 async exportReport(@Req() req:AuthenticatedRequest,@Body() body:unknown){
  const input=reportCommand(body,false);
  if(!input)throw new UnprocessableEntityException({code:'OPERATIONAL_REPORT_COMMAND_INVALID'});
  const {data}=await this.review(req,input.command);
  return {data:closeReport(data,input.report as CloseReport)};
 }
 @Post('allocations/export') @HttpCode(200) @Header('Cache-Control','private, no-store')
 @RequirePermissions(OPERATIONAL_CLOSE_REVIEW,'projects.access_all')
 async exportAllocations(@Req() req:AuthenticatedRequest,@Body() body:unknown){
  const input=reportCommand(body,true);
  if(!input)throw new UnprocessableEntityException({code:'OPERATIONAL_REPORT_COMMAND_INVALID'});
  const {data}=await this.allocationReview(req,input.command);
  return {data:settlementReport(data,input.report as SettlementReport)};
 }
 @Post('bank/export') @HttpCode(200) @Header('Cache-Control','private, no-store')
 @RequirePermissions(OPERATIONAL_CLOSE_REVIEW,'projects.access_all')
 async exportBank(@Req() req:AuthenticatedRequest,@Body() body:unknown){
  const input=reportCommand(body,'bank');
  if(!input)throw new UnprocessableEntityException({code:'OPERATIONAL_REPORT_COMMAND_INVALID'});
  const {data}=await this.bankReview(req,input.command);
  return {data:bankReport(data)};
 }
 @Post('bank/review') @HttpCode(200) @Header('Cache-Control','private, no-store')
 @RequirePermissions(OPERATIONAL_CLOSE_REVIEW,'projects.access_all')
 async bankReview(@Req() req:AuthenticatedRequest,@Body() body:unknown){
  try{
   const {auth}=operationalRequestAuthority(req);
   return {data:await this.bank.review(auth,body)};
  }catch(e){
   const message=e instanceof Error?e.message:'';
   if(message==='OPERATIONAL_BANK_COMMAND_INVALID')throw new UnprocessableEntityException({code:message});
   if(message==='OPERATIONAL_BANK_REVIEW_CHANGED')throw new ConflictException({code:message});
   if(['OPERATIONAL_BANK_REVIEW_HOLD','OPERATIONAL_ACCOUNTING_AUTHORITY_DENIED','OPERATIONAL_PAYMENT_HANDOFF_HOLD','GL_AMOUNT_INVALID','GL_JOURNAL_INVALID','GL_JOURNAL_UNBALANCED'].includes(message)||
    (e instanceof HttpException&&[401,403,404].includes(e.getStatus())))throw new ForbiddenException({code:'OPERATIONAL_BANK_REVIEW_HOLD'});
   throw new InternalServerErrorException({code:'OPERATIONAL_BANK_REVIEW_UNAVAILABLE'});
  }
 }
 @Post('allocations/review') @HttpCode(200) @Header('Cache-Control','private, no-store')
 @RequirePermissions(OPERATIONAL_CLOSE_REVIEW,'projects.access_all')
 async allocationReview(@Req() req:AuthenticatedRequest,@Body() body:unknown){
  try{
   const {auth}=operationalRequestAuthority(req);
   return {data:await this.settlements.review(auth,body)};
  }catch(e){
   const message=e instanceof Error?e.message:'';
   if(message==='OPERATIONAL_SETTLEMENT_COMMAND_INVALID')throw new UnprocessableEntityException({code:message});
   if(message==='OPERATIONAL_SETTLEMENT_REVIEW_CHANGED')throw new ConflictException({code:message});
   if(['OPERATIONAL_SETTLEMENT_REVIEW_HOLD','SYNTHETIC_SETTLEMENT_DRAFT_HOLD','OPERATIONAL_ACCOUNTING_AUTHORITY_DENIED','OPERATIONAL_PAYMENT_HANDOFF_HOLD','GL_AMOUNT_INVALID','GL_JOURNAL_INVALID','GL_JOURNAL_UNBALANCED'].includes(message)||
    (e instanceof HttpException&&[401,403,404].includes(e.getStatus())))throw new ForbiddenException({code:'OPERATIONAL_SETTLEMENT_REVIEW_HOLD'});
   throw new InternalServerErrorException({code:'OPERATIONAL_SETTLEMENT_REVIEW_UNAVAILABLE'});
  }
 }
}
