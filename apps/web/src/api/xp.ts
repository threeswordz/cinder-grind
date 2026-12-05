import {apiDownload,apiRequest} from './client';
type Data<T>={data:T};
export type XpPage<T>={items:T[];nextCursor:string|null};
export type XpPoSummary={id:string;number:string;revisionNo:number;supplierId:string;submittedAt:string|null;cancelledAt:string|null;approvalState:string|null;isLatest:boolean;isCurrentApproved:boolean};
export type XpAllocationProject={id:string;projectCode:string;projectName:string};
export type XpProjectAllocation={id:string;projectId:string;materialId:string|null;materialCode:string|null;description:string;quantity:string;uomId:string;uomCode:string;unitPrice:string;amount:string;currencyCode:'THB';approvedAt:string;cancelled:boolean;receivedQuantity:string|null;remainingReceiptQuantity:string|null;requestLineId:string|null};
export type XpPoLine={id:string;lineNo:number;projectId:string;projectCode:string;projectName:string;receivedQuantity:string|null;remainingReceiptQuantity:string|null;lineType:string;description:string;materialId:string|null;materialCode:string|null;quantity:string;uomId:string;uomCode:string;unitPrice:string;amount:string;wbsId:string|null;costCodeId:string|null;remarks:string|null};
export type XpHeader={remarks:string|null;deliveryLocation:string|null;deliveryContact:string|null;deliveryTerms:string|null;paymentTerms:string|null;creditTerms:string|null;discountAmount:string|null;freightAmount:string|null;additionalChargeAmount:string|null;vatRatePercent:string|null};
export type XpPo=XpHeader&{id:string;poNumber:string;displayNumber:string|null;revisionNo:number;currencyCode:'THB';supplierId:string;updatedAt:string;cancelledAt:string|null;submittedAt:string|null;approvalState:string|null;isLatest:boolean;isCurrentApproved:boolean;supplierQuoteExceptionReason:string|null;lines:XpPoLine[]};
export type XpPur10Action='PROPOSE'|'PM_FORWARD'|'PM_RETURN'|'BEN_APPROVE'|'BEN_REJECT';
export type XpPur10Status='PM_PENDING'|'BEN_PENDING'|'RETURNED'|'REJECTED'|'BEN_APPROVED'|'FINALIZED';
export type XpPur10Case={caseId:string;status:XpPur10Status;version:number;makerUserId:string;pmUserId:string|null;benUserId:string|null};
export type XpPur10Read={orderId:string;case:XpPur10Case|null;expectedPreviousEventId:string|null;allowedActions:XpPur10Action[];canRequestFinalization:boolean};
export type XpDispatch={id:string;kind:'DISPATCH'|'ACKNOWLEDGMENT';channel:'EMAIL'|'LINE';recipient:string;evidenceReference:string;pdfFileName:string|null;acknowledgesEventId:string|null;recordedAt:string;attachment:{fileName:string;mimeType:string;fileSizeBytes:number}|null};
export type XpReceipt={id:string;receiptNumber:string;submittedAt:string|null;postedAt:string|null;reversedAt:string|null;approvalState:string|null};
export type XpChildLine={id:string;lineNo:number;materialId:string;uomId:string;description:string;uomCode:string;observedQuantity:string;goodQuantity:string;condition:string};
export type XpChildSummary={id:string;projectId:string;warehouseId:string;receivedAt:string;deadline:'DUE'|'OVERDUE'|'LINKED_ON_TIME'|'LINKED_LATE';status:string;version:number;receipt:XpReceipt|null};
export type XpChild=XpChildSummary&{poLinkDueAt:string;qualityRequired:boolean;lines:XpChildLine[]};
export type XpRootSummary={id:string;version:number;status:string;receivedAt:string};
export type XpEvidence={id:string;purpose:string;signatureConfirmed:boolean;recordedAt:string;active:boolean;supersedesId:string|null};
export type XpRoot=XpRootSummary&{orderId:string;warehouseId:string;receiverName:string;externalReference:string|null;canAttach:boolean;canCheck:boolean;canReturn:boolean;canVoid:boolean;canReplace:boolean;children:XpChild[];evidence:XpEvidence[]};
export type XpEdit={requestKey:string;expectedUpdatedAt:string;header?:Partial<XpHeader>&{supplierQuoteExceptionReason?:string|null};lines?:Array<{lineId:string;quantity?:string;unitPrice?:string;wbsId?:string|null;costCodeId?:string|null;remarks?:string|null;remove?:true}>;addAwardIds?:string[]};
export type XpCapture={supersedesId?:string;expectedRootVersion?:number;requestKey:string;orderId:string;warehouseId:string;receivedAt:string;receiverName:string;reason:string;externalReference?:string|null;
 physicalLines:Array<{materialId:string;uomId:string;observedQuantity:string;goodQuantity:string}>;
 allocations:Array<{physicalLineNo:number;purchaseOrderLineId:string;observedQuantity:string;goodQuantity:string;condition:string;note:string;qualityRequired:boolean}>};
type Saved={id:string};
const p='/xp/procurement',i='/xp/inventory';
const id=(v:string)=>encodeURIComponent(v);
const page=(after?:string)=>after?'?after='+id(after):'';
const get=<T>(path:string)=>apiRequest<Data<T>>(path);
const write=<T=Saved>(path:string,body:unknown,method='POST')=>apiRequest<Data<T>>(path,{method,body:JSON.stringify(body)});
const order=(v:string)=>p+'/orders/'+id(v);
const receipt=(v:string)=>i+'/receipts/'+id(v);
export const xpApi={
 allocationProjects:()=>get<XpAllocationProject[]>(p+'/allocation-projects'),
 allocations:(projectId:string,after?:string,currentOnly=false)=>get<XpPage<XpProjectAllocation>>(p+'/projects/'+id(projectId)+(currentOnly?'/current-allocations':'/allocations')+page(after)),
 orders:(after?:string)=>get<XpPage<XpPoSummary>>(p+'/orders'+page(after)),
 order:(v:string)=>get<XpPo>(order(v)),
 create:(body:{requestKey:string;awardIds:string[];remarks:string|null})=>write(p+'/orders',body),
 edit:(v:string,body:XpEdit)=>write<Saved&{updatedAt:string}>(order(v),body,'PATCH'),
 revise:(v:string,body:{requestKey:string;expectedUpdatedAt:string;reason:string})=>write(order(v)+'/revise',body),
 submit:(v:string,body:{requestKey:string;expectedUpdatedAt:string;workflowCode:string})=>write(order(v)+'/submit',body),
 decide:(v:string,body:{action:'APPROVE'|'REJECT';comment?:string})=>write(order(v)+'/decision',body),
 cancellationCase:(v:string)=>get<XpPur10Read>(order(v)+'/cancellation-case'),
 cancellationEvent:(v:string,body:{action:XpPur10Action;expectedVersion:number;expectedPreviousEventId:string|null;note:string})=>write(order(v)+'/cancellation-case/events',body),
 cancellationFinalize:(v:string,body:{expectedVersion:number;expectedPreviousEventId:string;supplierAgreementEvidence:string;supplierAgreed:true;noDepositOrPenalty:true;noDeliveryOrInvoice:true})=>write(order(v)+'/cancellation-case/finalize',body),
 pdf:(v:string)=>apiDownload(order(v)+'/pdf'),
 dispatchHistory:(v:string)=>get<XpDispatch[]>(order(v)+'/dispatch'),
 dispatch:(v:string,body:{requestKey:string;kind:XpDispatch['kind'];channel:XpDispatch['channel'];recipient:string;evidenceReference:string;acknowledgesEventId:string|null})=>write(order(v)+'/dispatch',body),
 dispatchEvidence:(v:string,metadata:{requestKey:string;kind:XpDispatch['kind'];channel:XpDispatch['channel'];recipient:string;evidenceReference:string;acknowledgesEventId:string|null;documentTypeId:string},file:File)=>{
  const data=new FormData();data.append('metadata',JSON.stringify(metadata));data.append('file',file);
  return apiRequest<Data<Saved>>(order(v)+'/dispatch-with-evidence',{method:'POST',body:data});
 },
 dispatchDownload:(v:string,eventId:string)=>apiDownload(order(v)+'/dispatch/'+id(eventId)+'/evidence'),
 roots:(v:string)=>get<XpRootSummary[]>(i+'/orders/'+id(v)+'/roots'),
 root:(v:string)=>get<XpRoot>(i+'/roots/'+id(v)),
 evidenceDownload:(v:string,evidenceId:string)=>apiDownload(i+'/roots/'+id(v)+'/evidence/'+id(evidenceId)),
 children:(v:string,after?:string)=>get<XpPage<XpChildSummary>>(i+'/projects/'+id(v)+'/children'+page(after)),
 child:(v:string)=>get<XpChild>(i+'/children/'+id(v)),
 capture:(body:XpCapture)=>write(i+'/roots',body),
 evidence:(v:string,metadata:{requestKey:string;expectedVersion:number;documentTypeId:string;purpose:string;signatureConfirmed:boolean;supersedesId:string|null;reason:string},file:File)=>{
  const data=new FormData();data.append('metadata',JSON.stringify(metadata));data.append('file',file);
  return apiRequest<Data<Saved>>(i+'/roots/'+id(v)+'/evidence',{method:'POST',body:data});
 },
 rootReturn:(v:string,body:{requestKey:string;expectedRootVersion:number;reason:string})=>write(i+'/roots/'+id(v)+'/return',body),
 rootVoid:(v:string,body:{requestKey:string;expectedRootVersion:number;reason:string})=>write(i+'/roots/'+id(v)+'/void',body),
 check:(v:string,body:{requestKey:string;expectedRootVersion:number;reason:string})=>write(i+'/children/'+id(v)+'/check',body),
 createReceipt:(body:{requestKey:string;childId:string;expectedChildVersion:number;remarks:string|null})=>write(i+'/receipts',body),
 submitReceipt:(v:string,body:{workflowCode:string;conversionBusinessDate?:string})=>write(receipt(v)+'/submit',body),
 decideReceipt:(v:string,body:{action:'APPROVE'|'REJECT';postKey?:string;comment?:string})=>write(receipt(v)+'/decision',body),
 reverseReceipt:(v:string,body:{reversalKey:string;reason:string})=>write(receipt(v)+'/reverse',body),
};
