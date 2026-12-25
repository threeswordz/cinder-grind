import {Body,Controller,Header,HttpCode,Post,Req,UseGuards,ForbiddenException,UnprocessableEntityException,ConflictException,InternalServerErrorException,HttpException} from '@nestjs/common';
import type {AuthenticatedRequest} from '../auth/auth.types';
import {AuthGuard} from '../auth/auth.guard';
import {CsrfGuard} from '../auth/csrf.guard';
import {PermissionGuard} from '../authorization/permission.guard';
import {RequirePermissions} from '../authorization/permissions.decorator';
import {operationalRequestAuthority} from './operational-accounting-http-contract';
import {OPERATIONAL_TAX_REVIEW} from './acc05-synthetic-tax-source';
import {OPERATIONAL_ASSET_REVIEW} from './acc06-canonical-read-adapter';
import {OperationalFinancialReviewService,OPERATIONAL_PAYROLL_REVIEW} from './operational-financial-review.service';

// Only the explicit held module registers these review/recheck operations.
@Controller('accounting/operational/reviews')
@UseGuards(AuthGuard,PermissionGuard,CsrfGuard)
export class OperationalFinancialReviewController{
 constructor(private readonly reviews:OperationalFinancialReviewService){}
 private async execute(req:AuthenticatedRequest,kind:'tax'|'asset'|'payroll'|'exportTax'|'exportAsset'|'exportPayroll',body:unknown){
  try{
   const {auth}=operationalRequestAuthority(req);
   return {data:await this.reviews[kind](auth,body)};
  }catch(e){
   const message=e instanceof Error?e.message:'';
   if(message==='OPERATIONAL_FINANCIAL_COMMAND_INVALID')throw new UnprocessableEntityException({code:'OPERATIONAL_FINANCIAL_COMMAND_INVALID'});
   if(message==='OPERATIONAL_FINANCIAL_REVIEW_CHANGED')throw new ConflictException({code:'OPERATIONAL_FINANCIAL_REVIEW_CHANGED'});
   if(['OPERATIONAL_FINANCIAL_REVIEW_HOLD','ACC05_SYNTHETIC_TAX_SOURCE_HOLD','ACC06_CANONICAL_SOURCE_INVALID',
    'ACC_EXPANSION_READ_DENIED','OPERATIONAL_ACCOUNTING_AUTHORITY_DENIED','GL_AMOUNT_INVALID','GL_JOURNAL_INVALID','GL_JOURNAL_UNBALANCED'].includes(message)||
     (e instanceof HttpException&&[401,403,404].includes(e.getStatus())))
    throw new ForbiddenException({code:'OPERATIONAL_FINANCIAL_REVIEW_HOLD'});
   throw new InternalServerErrorException({code:'OPERATIONAL_FINANCIAL_REVIEW_UNAVAILABLE'});
  }
 }
 @Post('tax') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(OPERATIONAL_TAX_REVIEW)
 tax(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'tax',b);}
 @Post('asset') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(OPERATIONAL_ASSET_REVIEW,'equipment.equipment.view')
 asset(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'asset',b);}
 @Post('payroll') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(OPERATIONAL_PAYROLL_REVIEW,'hr.employment.view','projects.access_all')
 payroll(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'payroll',b);}

 @Post('tax/export') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(OPERATIONAL_TAX_REVIEW)
 exportTax(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'exportTax',b);}
 @Post('asset/export') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(OPERATIONAL_ASSET_REVIEW,'equipment.equipment.view')
 exportAsset(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'exportAsset',b);}
 @Post('payroll/export') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(OPERATIONAL_PAYROLL_REVIEW,'hr.employment.view','projects.access_all')
 exportPayroll(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'exportPayroll',b);}
}
