import {Body,Controller,Get,Post,Patch,Param,Query,Req,UploadedFile,UseGuards,UseInterceptors,UnprocessableEntityException,ForbiddenException,StreamableFile} from '@nestjs/common';
import {FileInterceptor} from '@nestjs/platform-express';
import {AuthGuard} from '../auth/auth.guard';
import {readSessionCookie} from '../auth/cookie.util';
import {CsrfGuard} from '../auth/csrf.guard';
import {AuthenticatedRequest} from '../auth/auth.types';
import {PermissionGuard} from '../authorization/permission.guard';
import {RequirePermissions} from '../authorization/permissions.decorator';
import {PrismaService} from '../prisma/prisma.service';
import {ProjectAccessService} from '../projects/project-access.service';
import {NumberSequenceService} from '../administration/number-sequence.service';
import {AuditService} from '../audit/audit.service';
import {ApprovalService} from '../approval/approval.service';
import {PurchaseOrderService} from '../procurement/purchase-order.service';
import {GoodsReceiptService} from '../inventory/goods-receipt.service';
import {DocumentStorage} from '../documents/document-storage';
import {DocumentPolicyService,documentMaxBytes,UploadedDocumentFile} from '../documents/document-policy.service';
import {DocumentUploadCleanupInterceptor,documentUploadLimits,documentUploadStorage,readBoundedUploadedDocument} from '../documents/document-upload-storage';
import {createConsolidatedPo} from '../procurement/xp-po-create';
import {editConsolidatedPoDraft,reviseConsolidatedPo,submitConsolidatedPo} from '../procurement/xp-po-lifecycle';
import {recordXpPoDispatch,uploadXpPoDispatch,downloadXpPoDispatchEvidence} from '../procurement/xp-po-dispatch';
import {readXpPur10,transitionXpPur10,finalizeXpPur10} from '../procurement/xp-po-cancellation';
import {approvedXpPoPdf} from '../procurement/xp-po-pdf';
import {changeXpRoot} from '../inventory/xp-root-lifecycle';
import {captureXpDeliveryRoot} from '../inventory/xp-root-capture';
import {downloadXpRootEvidence,uploadXpRootEvidence} from '../inventory/xp-root-evidence';
import {executeXpRootCheck} from './xp-root-binding';
import {requestXpCheck} from './xp-check-worker-client';
import {readXpPo,readXpChild,readXpRoot,readXpDispatch,listXpOrders,listXpChildren,listXpRoots,listXpAllocationProjects,listXpProjectAllocations} from './xp-read-projections';
import {inventoryUuid,requiredInventoryString} from '../inventory/inventory-validation';
import {receivingVersion} from '../inventory/receiving-contract';

function invalid():never{throw new UnprocessableEntityException({code:'XP_COMMAND_INVALID',detail:'Invalid command fields.'});}
export function xpCommandBody(value:unknown,keys:readonly string[]){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!keys.includes(k)))invalid();
 return value as Record<string,unknown>;
}
function auth(r:AuthenticatedRequest){if(!r.auth)throw new ForbiddenException({code:'XP_AUTHORITY_DENIED'});return r.auth;}
function ctx(r:AuthenticatedRequest){return {auth:auth(r),...(r.correlationId?{correlationId:r.correlationId}:{})};}
function text(v:Record<string,unknown>,key:string,max:number){return requiredInventoryString(v,key,max);}
function optionalText(v:Record<string,unknown>,key:string,max:number){
 if(v[key]===undefined)return undefined;
 if(typeof v[key]!=='string'||(v[key] as string).length>max)invalid();
 return v[key] as string;
}
function id(value:unknown){return inventoryUuid(value,'id').toLowerCase();}
function common(orderId:string,v:Record<string,unknown>){
 return {orderId:id(orderId),requestKey:id(v.requestKey),expectedUpdatedAt:text(v,'expectedUpdatedAt',30)};
}
function decision(value:unknown){if(value!=='APPROVE'&&value!=='REJECT')invalid();return value;}
function boundedUploadLimit(){return Math.min(documentMaxBytes(),25*1024*1024);}

// The entire module is deliberately absent from AppModule until full admission.
@Controller('xp/procurement')
@UseGuards(AuthGuard,PermissionGuard)
export class XpProcurementController{
 constructor(private readonly prisma:PrismaService,private readonly access:ProjectAccessService,
  private readonly numbers:NumberSequenceService,private readonly audit:AuditService,private readonly approvals:ApprovalService,
  private readonly orders:PurchaseOrderService,private readonly storage:DocumentStorage,private readonly policy:DocumentPolicyService){}
 private deps(){return {access:this.access,audit:this.audit,approvals:this.approvals};}
 @Get('allocation-projects') @RequirePermissions('procurement.po.view')
 async allocationProjects(@Req() r:AuthenticatedRequest){return {data:await listXpAllocationProjects(this.prisma,auth(r),this.access)};}
 @Get('projects/:id/allocations') @RequirePermissions('procurement.po.view')
 async allocations(@Req() r:AuthenticatedRequest,@Param('id') projectId:string,@Query('after') after?:string){
  return {data:await listXpProjectAllocations(this.prisma,auth(r),this.access,id(projectId),after===undefined?undefined:id(after))};
 }
 @Get('projects/:id/current-allocations') @RequirePermissions('procurement.po.view')
 async currentAllocations(@Req() r:AuthenticatedRequest,@Param('id') projectId:string,@Query('after') after?:string){
  return {data:await listXpProjectAllocations(this.prisma,auth(r),this.access,id(projectId),after===undefined?undefined:id(after),true)};
 }
 @Get('orders') @RequirePermissions('procurement.po.view')
 async list(@Req() r:AuthenticatedRequest,@Query('after') after?:string){return {data:await listXpOrders(this.prisma,auth(r),this.access,after===undefined?undefined:id(after))};}
 @Get('orders/:id') @RequirePermissions('procurement.po.view')
 async get(@Req() r:AuthenticatedRequest,@Param('id') orderId:string){return {data:await readXpPo(this.prisma,auth(r),this.access,id(orderId))};}
 @Post('orders') @UseGuards(CsrfGuard) @RequirePermissions('procurement.po.create')
 async create(@Req() r:AuthenticatedRequest,@Body() value:unknown){
  const v=xpCommandBody(value,['requestKey','awardIds','remarks']);
  if(!Array.isArray(v.awardIds)||!v.awardIds.length||v.awardIds.length>200)invalid();
  const remarks=v.remarks===null?null:optionalText(v,'remarks',5000)??null;
  return {data:await createConsolidatedPo(this.prisma,auth(r),{access:this.access,numbers:this.numbers,audit:this.audit},
   {requestKey:id(v.requestKey),awardIds:v.awardIds.map(id),remarks},r.correlationId)};
 }
 @Patch('orders/:id') @UseGuards(CsrfGuard) @RequirePermissions('procurement.po.edit')
 async edit(@Req() r:AuthenticatedRequest,@Param('id') orderId:string,@Body() value:unknown){
  const v=xpCommandBody(value,['requestKey','expectedUpdatedAt','header','lines','addAwardIds']);
  if(v.lines!==undefined&&(!Array.isArray(v.lines)||v.lines.length>200))invalid();
  if(v.header!==undefined&&(!v.header||typeof v.header!=='object'||Array.isArray(v.header)))invalid();
  const awards=v.addAwardIds;
  if(awards!==undefined&&(!Array.isArray(awards)||awards.length>200))invalid();
  // The domain normalizer validates every nested field, decimal, identity and patch.
  const command={...common(orderId,v),...(v.header===undefined?{}:{header:v.header}),...(v.lines===undefined?{}:{lines:v.lines}),
   ...(awards===undefined?{}:{addAwardIds:awards.map(id)})};
  return {data:await editConsolidatedPoDraft(this.prisma,auth(r),this.deps(),command as Parameters<typeof editConsolidatedPoDraft>[3])};
 }
 @Post('orders/:id/revise') @UseGuards(CsrfGuard) @RequirePermissions('procurement.po.revise')
 async revise(@Req() r:AuthenticatedRequest,@Param('id') orderId:string,@Body() value:unknown){
  const v=xpCommandBody(value,['requestKey','expectedUpdatedAt','reason']);
  return {data:await reviseConsolidatedPo(this.prisma,auth(r),this.deps(),{...common(orderId,v),reason:text(v,'reason',5000)})};
 }
 @Post('orders/:id/submit') @UseGuards(CsrfGuard) @RequirePermissions('procurement.po.submit')
 async submit(@Req() r:AuthenticatedRequest,@Param('id') orderId:string,@Body() value:unknown){
  const v=xpCommandBody(value,['requestKey','expectedUpdatedAt','workflowCode']);
  return {data:await submitConsolidatedPo(this.prisma,auth(r),this.deps(),{...common(orderId,v),workflowCode:text(v,'workflowCode',80)})};
 }
 @Post('orders/:id/decision') @UseGuards(CsrfGuard) @RequirePermissions('procurement.po.approve')
 async decide(@Req() r:AuthenticatedRequest,@Param('id') orderId:string,@Body() value:unknown){
  const v=xpCommandBody(value,['action','comment']);
  return {data:await this.orders.decideConsolidatedXp(ctx(r),id(orderId),decision(v.action),optionalText(v,'comment',10000))};
 }
 @Get('orders/:id/cancellation-case') @RequirePermissions('procurement.po.view')
 async cancellationCase(@Req() r:AuthenticatedRequest,@Param('id') orderId:string){
  return {data:await readXpPur10(this.prisma,auth(r),this.deps(),id(orderId))};
 }
 @Post('orders/:id/cancellation-case/events') @UseGuards(CsrfGuard) @RequirePermissions('procurement.po.view')
 async cancellationEvent(@Req() r:AuthenticatedRequest,@Param('id') orderId:string,@Body() value:unknown){
  const v=xpCommandBody(value,['action','expectedVersion','expectedPreviousEventId','note']);
  const action=v.action;
  if(action!=='PROPOSE'&&action!=='PM_FORWARD'&&action!=='PM_RETURN'&&action!=='BEN_APPROVE'&&action!=='BEN_REJECT')invalid();
  if(typeof v.expectedVersion!=='number'||!Number.isSafeInteger(v.expectedVersion)||v.expectedPreviousEventId===undefined)invalid();
  return {data:await transitionXpPur10(this.prisma,auth(r),this.deps(),id(orderId),{action,expectedVersion:v.expectedVersion,
   expectedPreviousEventId:v.expectedPreviousEventId===null?null:id(v.expectedPreviousEventId),note:text(v,'note',2000)})};
 }
 @Post('orders/:id/cancellation-case/finalize') @UseGuards(CsrfGuard)
 @RequirePermissions('procurement.po.view','procurement.po.approve','procurement.po.cancel')
 async cancellationFinalize(@Req() r:AuthenticatedRequest,@Param('id') orderId:string,@Body() value:unknown){
  const v=xpCommandBody(value,['expectedVersion','expectedPreviousEventId','supplierAgreementEvidence','supplierAgreed','noDepositOrPenalty','noDeliveryOrInvoice']);
  if(typeof v.expectedVersion!=='number'||!Number.isSafeInteger(v.expectedVersion)||v.supplierAgreed!==true||v.noDepositOrPenalty!==true||v.noDeliveryOrInvoice!==true)invalid();
  return {data:await finalizeXpPur10(this.prisma,auth(r),this.deps(),id(orderId),{expectedVersion:v.expectedVersion,
   expectedPreviousEventId:id(v.expectedPreviousEventId),supplierAgreementEvidence:text(v,'supplierAgreementEvidence',1200),
   supplierAgreed:true,noDepositOrPenalty:true,noDeliveryOrInvoice:true})};
 }
 @Get('orders/:id/pdf') @RequirePermissions('procurement.po.view')
 async pdf(@Req() r:AuthenticatedRequest,@Param('id') orderId:string){
  const output=await approvedXpPoPdf(this.prisma,auth(r),this.access,id(orderId));
  return new StreamableFile(output.bytes,{type:'application/pdf',length:output.bytes.length,disposition:"attachment; filename*=UTF-8''"+encodeURIComponent(output.fileName)});
 }
 @Get('orders/:id/dispatch') @RequirePermissions('procurement.po.view')
 async dispatchHistory(@Req() r:AuthenticatedRequest,@Param('id') orderId:string){
  return {data:await readXpDispatch(this.prisma,auth(r),this.access,id(orderId))};
 }
 @Get('orders/:id/dispatch/:eventId/evidence') @RequirePermissions('procurement.po.view','documents.document.view')
 async dispatchDownload(@Req() r:AuthenticatedRequest,@Param('id') orderId:string,@Param('eventId') eventId:string){
  const output=await downloadXpPoDispatchEvidence(this.prisma,auth(r),this.access,this.audit,this.storage,id(orderId),id(eventId));
  return new StreamableFile(output.bytes,{type:output.mimeType,length:output.bytes.length,disposition:"attachment; filename*=UTF-8''"+encodeURIComponent(output.fileName)});
 }
 @Post('orders/:id/dispatch') @UseGuards(CsrfGuard) @RequirePermissions('procurement.po.edit','procurement.po.view')
 async dispatch(@Req() r:AuthenticatedRequest,@Param('id') orderId:string,@Body() value:unknown){
  const v=xpCommandBody(value,['requestKey','kind','channel','recipient','evidenceReference','acknowledgesEventId']);
  if((v.kind!=='DISPATCH'&&v.kind!=='ACKNOWLEDGMENT')||(v.channel!=='EMAIL'&&v.channel!=='LINE'))invalid();
  return {data:await recordXpPoDispatch(this.prisma,auth(r),this.access,this.audit,{orderId:id(orderId),requestKey:id(v.requestKey),
   kind:v.kind,channel:v.channel,recipient:text(v,'recipient',320),evidenceReference:text(v,'evidenceReference',1200),
   acknowledgesEventId:v.acknowledgesEventId==null?null:id(v.acknowledgesEventId)})};
 }
 @Post('orders/:id/dispatch-with-evidence') @UseGuards(CsrfGuard)
 @RequirePermissions('procurement.po.edit','procurement.po.view','documents.document.view','documents.document.upload','documents.document.link')
 @UseInterceptors(FileInterceptor('file',{limits:{...documentUploadLimits(),fileSize:boundedUploadLimit(),fields:1,parts:2},storage:documentUploadStorage()}),new DocumentUploadCleanupInterceptor())
 async dispatchEvidence(@Req() r:AuthenticatedRequest,@Param('id') orderId:string,@UploadedFile() file:UploadedDocumentFile|undefined,@Body() value:unknown){
  const envelope=xpCommandBody(value,['metadata']);
  if(typeof envelope.metadata!=='string'||envelope.metadata.length>65536||!file)invalid();
  let metadata:unknown;try{metadata=JSON.parse(envelope.metadata);}catch{invalid();}
  const v=xpCommandBody(metadata,['requestKey','kind','channel','recipient','evidenceReference','acknowledgesEventId','documentTypeId']);
  if((v.kind!=='DISPATCH'&&v.kind!=='ACKNOWLEDGMENT')||(v.channel!=='EMAIL'&&v.channel!=='LINE'))invalid();
  const bytes=await readBoundedUploadedDocument(file,boundedUploadLimit());
  return {data:await uploadXpPoDispatch(this.prisma,auth(r),this.access,this.audit,this.storage,this.policy,{orderId:id(orderId),requestKey:id(v.requestKey),kind:v.kind,channel:v.channel,recipient:text(v,'recipient',320),evidenceReference:text(v,'evidenceReference',1200),acknowledgesEventId:v.acknowledgesEventId==null?null:id(v.acknowledgesEventId)},id(v.documentTypeId),{originalname:file.originalname,mimetype:file.mimetype,size:file.size,buffer:bytes})};
 }
}

@Controller('xp/inventory')
@UseGuards(AuthGuard,PermissionGuard)
export class XpInventoryController{
 constructor(private readonly prisma:PrismaService,private readonly access:ProjectAccessService,private readonly receipts:GoodsReceiptService,
  private readonly storage:DocumentStorage,private readonly policy:DocumentPolicyService,private readonly audit:AuditService){}
 @Get('orders/:id/roots') @RequirePermissions('inventory.receiving.view','inventory.receipt.view','documents.document.view')
 async roots(@Req() r:AuthenticatedRequest,@Param('id') orderId:string){return {data:await listXpRoots(this.prisma,auth(r),this.access,id(orderId))};}
 @Get('projects/:id/children') @RequirePermissions('inventory.receiving.view','inventory.receipt.view')
 async children(@Req() r:AuthenticatedRequest,@Param('id') projectId:string,@Query('after') after?:string){
  return {data:await listXpChildren(this.prisma,auth(r),this.access,id(projectId),after===undefined?undefined:id(after))};
 }
 @Get('roots/:id') @RequirePermissions('inventory.receiving.view','inventory.receipt.view','documents.document.view')
 async root(@Req() r:AuthenticatedRequest,@Param('id') rootId:string){return {data:await readXpRoot(this.prisma,auth(r),this.access,id(rootId))};}
 @Get('children/:id') @RequirePermissions('inventory.receiving.view','inventory.receipt.view')
 async child(@Req() r:AuthenticatedRequest,@Param('id') childId:string){return {data:await readXpChild(this.prisma,auth(r),this.access,id(childId))};}
 @Post('roots') @UseGuards(CsrfGuard) @RequirePermissions('inventory.receiving.view','inventory.receiving.capture','inventory.receiving.link_po','inventory.receipt.view')
 async capture(@Req() r:AuthenticatedRequest,@Body() value:unknown){return {data:await captureXpDeliveryRoot(this.prisma,auth(r),this.access,value)};}
 @Get('roots/:id/evidence/:evidenceId') @RequirePermissions('inventory.receiving.view','inventory.receipt.view','documents.document.view')
 async evidenceDownload(@Req() r:AuthenticatedRequest,@Param('id') rootId:string,@Param('evidenceId') evidenceId:string){
  const output=await downloadXpRootEvidence(this.prisma,auth(r),this.access,this.audit,this.storage,id(rootId),id(evidenceId));
  return new StreamableFile(output.bytes,{type:output.mimeType,length:output.bytes.length,disposition:"attachment; filename*=UTF-8''"+encodeURIComponent(output.fileName)});
 }
 @Post('roots/:id/evidence') @UseGuards(CsrfGuard)
 @RequirePermissions('inventory.receiving.view','inventory.receiving.edit','inventory.receipt.view','documents.document.view','documents.document.upload','documents.document.link')
 @UseInterceptors(FileInterceptor('file',{limits:{...documentUploadLimits(),fileSize:boundedUploadLimit(),fields:1,parts:2},storage:documentUploadStorage()}),new DocumentUploadCleanupInterceptor())
 async evidence(@Req() r:AuthenticatedRequest,@Param('id') rootId:string,@UploadedFile() file:UploadedDocumentFile|undefined,@Body() value:unknown){
  const envelope=xpCommandBody(value,['metadata']);
  if(typeof envelope.metadata!=='string'||envelope.metadata.length>65536||!file)invalid();
  let metadata:unknown;try{metadata=JSON.parse(envelope.metadata);}catch{invalid();}
  const v=xpCommandBody(metadata,['requestKey','expectedVersion','documentTypeId','purpose','signatureConfirmed','supersedesId','reason']);
  const bytes=await readBoundedUploadedDocument(file,boundedUploadLimit());
  return {data:await uploadXpRootEvidence(this.prisma,auth(r),this.access,this.storage,this.policy,{...v,rootId:id(rootId)},
   {originalname:file.originalname,mimetype:file.mimetype,size:file.size,buffer:bytes})};
 }
 @Post('roots/:id/return') @UseGuards(CsrfGuard) @RequirePermissions('inventory.receiving.view','inventory.receiving.check','inventory.receipt.view','documents.document.view')
 async returnRoot(@Req() r:AuthenticatedRequest,@Param('id') rootId:string,@Body() value:unknown){
  return {data:await changeXpRoot(this.prisma,auth(r),this.access,id(rootId),'RETURN',value)};
 }
 @Post('roots/:id/void') @UseGuards(CsrfGuard) @RequirePermissions('inventory.receiving.view','inventory.receiving.edit','inventory.receipt.view','documents.document.view')
 async voidRoot(@Req() r:AuthenticatedRequest,@Param('id') rootId:string,@Body() value:unknown){
  return {data:await changeXpRoot(this.prisma,auth(r),this.access,id(rootId),'VOID',value)};
 }
 @Post('children/:id/check') @UseGuards(CsrfGuard) @RequirePermissions('inventory.receiving.view','inventory.receiving.check','inventory.receipt.view','documents.document.view')
 async check(@Req() r:AuthenticatedRequest,@Param('id') childId:string,@Body() value:unknown){
  const v=xpCommandBody(value,['requestKey','expectedRootVersion','reason']);
  const actor=auth(r), child=id(childId);
  const command={requestKey:id(v.requestKey),expectedRootVersion:receivingVersion(v.expectedRootVersion),reason:text(v,'reason',1000)};
  const fixtureIdentity=process.env.XP_TEST_IDENTITY;
  if(process.env.NODE_ENV==='test'&&fixtureIdentity&&/^[0-9a-f]{32}$/.test(fixtureIdentity)){
   const [fixture]=await this.prisma.$queryRaw<{owned:boolean}[]>`
    SELECT current_database()=${'receiving_'+fixtureIdentity}
      AND current_setting('xp_fixture.identity',true)=${fixtureIdentity} AS owned`;
   if(fixture?.owned!==true)throw new ForbiddenException({code:'XP_AUTHORITY_DENIED'});
   await executeXpRootCheck(this.prisma,actor,this.access,this.storage,child,command);
  }else{
   const cookie=r.headers.cookie, csrf=r.headers['x-csrf-token'];
   const sessionToken=readSessionCookie(Array.isArray(cookie)?cookie[0]:cookie);
   const csrfToken=Array.isArray(csrf)?csrf[0]:csrf;
   if(!sessionToken||!csrfToken)throw new ForbiddenException({code:'XP_AUTHORITY_DENIED'});
   await requestXpCheck({companyId:actor.companyId,sessionToken,csrfToken,childId:child,command});
  }
  return {data:{id:child}};
 }
 @Post('receipts') @UseGuards(CsrfGuard) @RequirePermissions('inventory.receipt.create','inventory.receiving.view','documents.document.view')
 async createReceipt(@Req() r:AuthenticatedRequest,@Body() value:unknown){
  return {data:await this.receipts.createConsolidatedXp(ctx(r),this.storage,value)};
 }
 @Post('receipts/:id/submit') @UseGuards(CsrfGuard) @RequirePermissions('inventory.receipt.submit','inventory.receiving.view','documents.document.view')
 async submit(@Req() r:AuthenticatedRequest,@Param('id') receiptId:string,@Body() value:unknown){
  const v=xpCommandBody(value,['workflowCode','conversionBusinessDate']);
  return {data:await this.receipts.submitConsolidatedXp(ctx(r),this.storage,id(receiptId),text(v,'workflowCode',80),optionalText(v,'conversionBusinessDate',10))};
 }
 @Post('receipts/:id/decision') @UseGuards(CsrfGuard) @RequirePermissions('inventory.receipt.approve','inventory.receiving.view','documents.document.view')
 async decide(@Req() r:AuthenticatedRequest,@Param('id') receiptId:string,@Body() value:unknown){
  const v=xpCommandBody(value,['action','postKey','comment']);
  const action=decision(v.action);
  if(action==='REJECT'&&v.postKey!==undefined)invalid();
  return {data:await this.receipts.decideConsolidatedXp(ctx(r),this.storage,id(receiptId),action,
   action==='APPROVE'?text(v,'postKey',120):undefined,optionalText(v,'comment',10000))};
 }
 @Post('receipts/:id/reverse') @UseGuards(CsrfGuard) @RequirePermissions('inventory.receipt.reverse','inventory.receipt.view')
 async reverse(@Req() r:AuthenticatedRequest,@Param('id') receiptId:string,@Body() value:unknown){
  const v=xpCommandBody(value,['reversalKey','reason']);
  return {data:await this.receipts.reverseConsolidatedXp(ctx(r),id(receiptId),text(v,'reversalKey',120),text(v,'reason',10000))};
 }
}
