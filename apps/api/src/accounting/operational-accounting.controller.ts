import {Body,Controller,Header,HttpCode,Post,Req,UseGuards,ForbiddenException,UnprocessableEntityException,ConflictException,InternalServerErrorException,HttpException} from '@nestjs/common';
import type {AuthenticatedRequest} from '../auth/auth.types';
import {AuthGuard} from '../auth/auth.guard';
import {CsrfGuard} from '../auth/csrf.guard';
import {PermissionGuard} from '../authorization/permission.guard';
import {RequirePermissions} from '../authorization/permissions.decorator';
import {GL_RULE_PREPARE,GL_RULE_REVIEW,GL_RULE_APPROVE,OperationalGlRuleService} from './operational-gl-persistence';
import {OPERATIONAL_GL_PREVIEW,OPERATIONAL_GL_POST} from './operational-gl-policy';
import {OperationalGlPostingService} from './operational-gl-posting.service';
import {OperationalPaymentHandoffService,OPERATIONAL_PAYMENT_HANDOFF_VIEW} from './operational-payment-handoff.service';
import {INVOICE_RULE_PREPARE,INVOICE_RULE_REVIEW,INVOICE_RULE_APPROVE,INVOICE_VALIDATE} from './operational-invoice-rule';
import {OperationalInvoiceRuleService} from './operational-invoice-rule.service';
import {OPERATIONAL_TAX_REVIEW} from './acc05-synthetic-tax-source';
import {OperationalInvoiceAccrualService} from './operational-invoice-accrual.service';
import {operationalAccountingCommand,operationalRequestAuthority,type OperationalAccountingOperation} from './operational-accounting-http-contract';

/** Held transport only. No route registration in AppModule, runtime grants,
 * live invoice activation or bank execution. All commands require CSRF,
 * even read-only previews, because protected reads use raw credentials. */
@Controller('accounting/operational')
@UseGuards(AuthGuard,PermissionGuard,CsrfGuard)
export class OperationalAccountingController {
 constructor(private readonly rules:OperationalGlRuleService,private readonly payments:OperationalGlPostingService,private readonly invoices:OperationalInvoiceAccrualService,private readonly handoff:OperationalPaymentHandoffService,private readonly invoiceRules:OperationalInvoiceRuleService){}
 private async execute(req:AuthenticatedRequest,operation:OperationalAccountingOperation,body:unknown){
  try{
   const {auth,credentials}=operationalRequestAuthority(req);
   const c=operationalAccountingCommand(auth,operation,body);
   switch(c.operation){
    case 'RULE_PREPARE':return {data:await this.rules.prepare(auth,credentials,c.projectId,c.proposal)};
    case 'RULE_LIST':return {data:await this.rules.list(auth,credentials,c.projectId,c.query)};
    case 'RULE_REVIEW':return {data:await this.rules.review(auth,credentials,c.projectId,c.revisionId)};
    case 'RULE_APPROVE':return {data:await this.rules.approve(auth,credentials,c.projectId,c.revisionId,c.expectedProposalPin,c.reference)};
    case 'PAYMENT_PREVIEW':return {data:await this.payments.preview(auth,c.selection,credentials)};
    case 'PAYMENT_POST':return {data:await this.payments.post(auth,c.selection,c.expectedReviewPin,credentials)};
    case 'BATCH_PREVIEW':return {data:await this.payments.previewBatch(auth,c.selections,credentials)};
    case 'BATCH_POST':return {data:await this.payments.postBatch(auth,c.selections,c.expectedBatchReviewPin,credentials)};
    case 'INVOICE_RULE_PREPARE':return {data:await this.invoiceRules.prepare(auth,credentials,c.projectId,c.proposal)};
    case 'INVOICE_RULE_REVIEW':return {data:await this.invoiceRules.review(auth,credentials,c.projectId,c.revisionId)};
    case 'INVOICE_RULE_APPROVE':return {data:await this.invoiceRules.approve(auth,credentials,c.projectId,c.revisionId,c.expectedProposalPin,c.reference)};
    case 'INVOICE_VAT_PREVIEW':return {data:await this.invoices.vatValidationPreview(auth,c.selection,c.evidence,credentials)};
    case 'INVOICE_VAT_POST':return {data:await this.invoices.validateAndPostVat(auth,c.command,credentials)};
    case 'INVOICE_VALIDATION_PREVIEW':return {data:await this.invoices.validationPreview(auth,c.selection,credentials)};
    case 'INVOICE_VALIDATE_AND_POST':return {data:await this.invoices.validateAndPost(auth,c.command,credentials)};
    case 'INVOICE_MAPPED_PREVIEW':return {data:await this.invoices.mappedPreview(auth,c.selection,credentials)};
    case 'INVOICE_MAPPED_RECHECK':return {data:await this.invoices.mappedRecheck(auth,c.selection,c.expectedReviewPin,credentials)};
    case 'INVOICE_PREVIEW':return {data:await this.invoices.preview(auth,c.selection)};
    case 'INVOICE_RECHECK':return {data:await this.invoices.recheck(auth,c.selection,c.expectedReviewPin)};
    case 'HANDOFF_PREVIEW':return {data:await this.handoff.prepare(auth,c.projectId,c.periodId)};
    case 'HANDOFF_RECHECK':return {data:await this.handoff.recheck(auth,c.projectId,c.periodId,c.expectedSnapshotPin)};
   }
  }catch(error){
   // Never return Prisma statements, raw credentials, source details or arbitrary
   // service errors. Preserve a stable retry/review distinction at the boundary.
   const message=error instanceof Error?error.message:'';
   if(message==='OPERATIONAL_ACCOUNTING_COMMAND_INVALID')throw new UnprocessableEntityException({code:'OPERATIONAL_ACCOUNTING_COMMAND_INVALID'});
   if(message==='OPERATIONAL_GL_REVIEW_CHANGED'||message==='OPERATIONAL_INVOICE_ACCRUAL_REVIEW_CHANGED'||message==='OPERATIONAL_PAYMENT_HANDOFF_REVIEW_CHANGED')throw new ConflictException({code:'OPERATIONAL_ACCOUNTING_REVIEW_CHANGED'});
   if(message==='OPERATIONAL_ACCOUNTING_AUTHORITY_DENIED'||message==='OPERATIONAL_GL_POSTING_HOLD'||message==='OPERATIONAL_INVOICE_ACCRUAL_HOLD'||
    message==='OPERATIONAL_INVOICE_RULE_HOLD'||message==='OPERATIONAL_GL_POLICY_HOLD'||message==='OPERATIONAL_PAYMENT_HANDOFF_HOLD'||message.includes('OPERATIONAL_GL_WRITER_HOLD')||
    (error instanceof HttpException&&(error.getStatus()===401||error.getStatus()===403||error.getStatus()===404)))
    throw new ForbiddenException({code:'OPERATIONAL_ACCOUNTING_HOLD'});
   throw new InternalServerErrorException({code:'OPERATIONAL_ACCOUNTING_UNAVAILABLE'});
  }
 }
 @Post('rules/prepare') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(GL_RULE_PREPARE)
 prepare(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'RULE_PREPARE',b);}
 @Post('rules/list') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(GL_RULE_REVIEW)
 list(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'RULE_LIST',b);}
 @Post('rules/review') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(GL_RULE_REVIEW)
 review(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'RULE_REVIEW',b);}
 @Post('rules/approve') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(GL_RULE_REVIEW,GL_RULE_APPROVE)
 approve(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'RULE_APPROVE',b);}
 @Post('payments/preview') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(OPERATIONAL_GL_PREVIEW)
 paymentPreview(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'PAYMENT_PREVIEW',b);}
 @Post('payments/post') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(OPERATIONAL_GL_PREVIEW,OPERATIONAL_GL_POST)
 paymentPost(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'PAYMENT_POST',b);}
 @Post('payments/batch/preview') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(OPERATIONAL_GL_PREVIEW)
 batchPreview(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'BATCH_PREVIEW',b);}
 @Post('payments/batch/post') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(OPERATIONAL_GL_PREVIEW,OPERATIONAL_GL_POST)
 batchPost(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'BATCH_POST',b);}
 @Post('invoices/rules/prepare') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(INVOICE_RULE_PREPARE)
 invoiceRulePrepare(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'INVOICE_RULE_PREPARE',b);}
 @Post('invoices/rules/review') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(INVOICE_RULE_REVIEW)
 invoiceRuleReview(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'INVOICE_RULE_REVIEW',b);}
 @Post('invoices/rules/approve') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(INVOICE_RULE_REVIEW,INVOICE_RULE_APPROVE)
 invoiceRuleApprove(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'INVOICE_RULE_APPROVE',b);}
 @Post('invoices/vat/preview') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(OPERATIONAL_GL_PREVIEW,INVOICE_RULE_REVIEW,OPERATIONAL_TAX_REVIEW)
 invoiceVatPreview(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'INVOICE_VAT_PREVIEW',b);}
 @Post('invoices/vat/validate-and-post') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(OPERATIONAL_GL_PREVIEW,INVOICE_RULE_REVIEW,INVOICE_VALIDATE,OPERATIONAL_GL_POST,OPERATIONAL_TAX_REVIEW)
 invoiceVatPost(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'INVOICE_VAT_POST',b);}
 @Post('invoices/validation/preview') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(OPERATIONAL_GL_PREVIEW,INVOICE_RULE_REVIEW)
 invoiceValidationPreview(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'INVOICE_VALIDATION_PREVIEW',b);}
 @Post('invoices/validate-and-post') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(OPERATIONAL_GL_PREVIEW,INVOICE_RULE_REVIEW,INVOICE_VALIDATE,OPERATIONAL_GL_POST)
 invoiceValidateAndPost(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'INVOICE_VALIDATE_AND_POST',b);}
 @Post('invoices/mapped/preview') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(OPERATIONAL_GL_PREVIEW,INVOICE_RULE_REVIEW)
 invoiceMappedPreview(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'INVOICE_MAPPED_PREVIEW',b);}
 @Post('invoices/mapped/recheck') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(OPERATIONAL_GL_PREVIEW,INVOICE_RULE_REVIEW)
 invoiceMappedRecheck(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'INVOICE_MAPPED_RECHECK',b);}
 @Post('invoices/preview') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(OPERATIONAL_GL_PREVIEW)
 invoicePreview(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'INVOICE_PREVIEW',b);}
 @Post('invoices/recheck') @HttpCode(200) @Header('Cache-Control','private, no-store') @RequirePermissions(OPERATIONAL_GL_PREVIEW)
 invoiceRecheck(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'INVOICE_RECHECK',b);}
 @Post('payments/handoff/preview') @HttpCode(200) @Header('Cache-Control','private, no-store')
 @RequirePermissions(OPERATIONAL_PAYMENT_HANDOFF_VIEW,'finance.payment.view','finance.ap.view','finance.ar.view')
 handoffPreview(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'HANDOFF_PREVIEW',b);}
 @Post('payments/handoff/recheck') @HttpCode(200) @Header('Cache-Control','private, no-store')
 @RequirePermissions(OPERATIONAL_PAYMENT_HANDOFF_VIEW,'finance.payment.view','finance.ap.view','finance.ar.view')
 handoffRecheck(@Req() r:AuthenticatedRequest,@Body() b:unknown){return this.execute(r,'HANDOFF_RECHECK',b);}
}
