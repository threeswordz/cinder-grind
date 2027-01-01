import {activatedStockMaterials,explicitStockBusinessDate} from './material-uom-active-source';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { NumberSequenceService } from '../administration/number-sequence.service';
import { APPROVAL_STATE, ApprovalService } from '../approval/approval.service';
import { AuditService } from '../audit/audit.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { withXpAuthorityRead, XpAuthorityReadTransaction } from '../authorization/xp-authority-transaction';
import { assertXpChildRootReady } from '../authorization/xp-root-binding';
import { assertXpApprovalEntry } from '../authorization/xp-approval-entry';
import { DocumentStorage } from '../documents/document-storage';
import { createHash } from 'node:crypto';
import { inventoryUuid } from './inventory-validation';
import { receivingVersion } from './receiving-contract';
import { lockXpReceivingProjects } from './xp-receiving-locks';
import { bindXpApprovalSource } from '../authorization/xp-approval-binding';
import { XpApprovalAction } from '../authorization/xp-approval-entry';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { ReceivingService } from './receiving.service';
import { freezeSubmittedReceiptSources, loadReceiptPostingPins } from './material-uom-receipt-source';
import {
  InventoryQuantityService,
  StockDimension,
} from './inventory-quantity.service';

type AuditContext = { auth: AuthenticatedUserContext; correlationId?: string };
type Db = Prisma.TransactionClient | PrismaService;
type ReceiptLineInput = { purchaseOrderLineId: string; quantity: Prisma.Decimal };
type ReceiptRecord=Awaited<ReturnType<GoodsReceiptService['get']>>;
function xpDeny():never{throw new ForbiddenException({code:'XP_GR_DENIED',detail:'Current authority or receiving source does not permit this operation.'});}
function xpConflict(code:string):never{throw new ConflictException({code});}
export function normalizeXpGrCreate(value:unknown){
 if(!value||typeof value!=='object'||Array.isArray(value))xpDeny();
 const v=value as Record<string,unknown>;
 if(Object.keys(v).some(k=>!['requestKey','childId','expectedChildVersion','remarks'].includes(k)))xpDeny();
 if(v.remarks!=null&&(typeof v.remarks!=='string'||v.remarks.length>10000))xpDeny();
 return {requestKey:inventoryUuid(v.requestKey,'requestKey'),childId:inventoryUuid(v.childId,'childId'),
  expectedChildVersion:receivingVersion(v.expectedChildVersion),remarks:v.remarks==null?null:v.remarks.trim()};
}
export function xpGrPayloadHash(auth:Pick<AuthenticatedUserContext,'companyId'|'userId'|'sessionId'>,id:string,action:'POST'|'REVERSE',key:string,detail:string|null){
 // Held consolidated terminal operations must bind the original effective
 // session as well as actor and resource. Legacy receipt replay is unchanged.
 return createHash('sha256').update(JSON.stringify(['XP_GR_TERMINAL_V2',auth.companyId,auth.userId,auth.sessionId,id,action,key,detail])).digest('hex');
}
async function xpLock(scope:XpAuthorityReadTransaction,key:string){
 const rows=await scope.tx.$queryRaw<{acquired:boolean}[]>`SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext(${key})) AS acquired`;
 if(rows.length!==1||rows[0]?.acquired!==true)xpConflict('XP_GR_RETRY');
}

@Injectable()
export class GoodsReceiptService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalService,
    private readonly numbers: NumberSequenceService,
    private readonly quantities: InventoryQuantityService,
    private readonly receiving?: ReceivingService,
  ) {}

  async projects(auth: AuthenticatedUserContext) {
    const scope = await this.access.scopeWhere(auth);
    return this.prisma.project.findMany({
      where: { AND: [scope, { isActive: true }] },
      select: { id: true, projectCode: true, projectName: true },
      orderBy: [{ projectName: 'asc' }, { projectCode: 'asc' }],
    });
  }

  async warehouses(auth: AuthenticatedUserContext, projectId: string) {
    await this.access.assertAccess(auth, projectId);
    return this.prisma.warehouse.findMany({
      where: {
        companyId: auth.companyId,
        isActive: true,
        OR: [{ projectId: null }, { projectId }],
      },
      select: { id: true, warehouseCode: true, warehouseName: true, projectId: true },
      orderBy: { warehouseCode: 'asc' },
    });
  }

  async eligibleOrders(auth: AuthenticatedUserContext, projectId: string) {
    await this.access.assertAccess(auth, projectId);
    const orders = await this.prisma.purchaseOrder.findMany({
      where: {
        companyId: auth.companyId,
        projectId,
        scopeKind: 'SINGLE_PROJECT',
        cancelledAt: null,
        approvalInstance: { approvalState: APPROVAL_STATE.APPROVED },
      },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
      orderBy: { revisionNo: 'desc' },
    });
    const latest = new Map<string, (typeof orders)[number]>();
    for (const order of orders) {
      if (!latest.has(order.poNumber)) latest.set(order.poNumber, order);
    }
    return [...latest.values()].map((order) => ({
      ...order,
      lines: order.lines.filter((line) => line.lineType === 'MATERIAL'),
    }));
  }

  async list(auth: AuthenticatedUserContext, projectId: string) {
    await this.access.assertAccess(auth, projectId);
    return this.prisma.goodsReceipt.findMany({
      where: {
        companyId: auth.companyId, projectId,
        purchaseOrder: { is: { scopeKind: 'SINGLE_PROJECT' } },
        OR: [{ deliveryId: null }, { delivery: { is: { xpRootId: null } } }],
      },
      include: {
        approvalInstance: { select: { approvalState: true } },
        _count: { select: { items: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async get(auth: AuthenticatedUserContext, id: string, db: Db = this.prisma) {
    const row = await db.goodsReceipt.findFirst({
      where: {
        id, companyId: auth.companyId,
        purchaseOrder: { is: { scopeKind: 'SINGLE_PROJECT' } },
        OR: [{ deliveryId: null }, { delivery: { is: { xpRootId: null } } }],
      },
      include: {
        items: { orderBy: { lineNo: 'asc' } },
        approvalInstance: {
          include: {
            actions: { orderBy: { actionAt: 'asc' } },
          },
        },
        stockTransactions: { orderBy: { postedAt: 'asc' } },
      },
    });
    if (!row) throw new NotFoundException({ code: 'RECEIPT_NOT_FOUND' });
    await this.access.assertAccess(auth, row.projectId, db);
    return row;
  }

  workflowOptions(auth: AuthenticatedUserContext) {
    return this.prisma.approvalWorkflow.findMany({
      where: { companyId: auth.companyId, entityType: 'GOODS_RECEIPT', isActive: true },
      select: { id: true, workflowCode: true, workflowName: true },
    });
  }

  async create(
    context: AuditContext,
    input: {
      projectId: string;
      purchaseOrderId: string;
      warehouseId: string;
      remarks?: string | null;
      lines: ReceiptLineInput[];
      deliveryId?: string | null;
      requestKey?: string;
      expectedDeliveryVersion?: number;
    },
  ) {
    await this.access.assertAccess(context.auth, input.projectId);
    if (!input.lines.length || new Set(input.lines.map((line) => line.purchaseOrderLineId)).size !== input.lines.length) {
      throw new UnprocessableEntityException({ code: 'RECEIPT_LINES_INVALID' });
    }
    const sequence = await this.prisma.numberSequence.findFirst({
      where: { companyId: context.auth.companyId, sequenceCode: 'GOODS_RECEIPT' },
    });
    if (!sequence || sequence.formatTemplate !== 'GRNYYMM-###' || sequence.resetRule !== 'MONTHLY') {
      throw new ConflictException({ code: 'RECEIPT_NUMBERING_REQUIRED', detail: 'Configure GRNYYMM-### with a monthly reset.' });
    }
    const legacyNumber = input.deliveryId ? null : await this.numbers.next(context.auth.companyId, 'GOODS_RECEIPT');
    const create = async (tx: Prisma.TransactionClient) => {
      const delivery = await this.receiving?.beforeReceiptCreate(context,input,tx);
      if (delivery?.replayId) return this.get(context.auth,delivery.replayId,tx);
      const order = await this.currentOrder(context.auth, input.projectId, input.purchaseOrderId, tx);
      const warehouse = await tx.warehouse.findFirst({
        where: { id: input.warehouseId, companyId: context.auth.companyId, isActive: true },
      });
      if (!warehouse || (warehouse.projectId && warehouse.projectId !== input.projectId)) {
        throw new UnprocessableEntityException({ code: 'RECEIPT_WAREHOUSE_INVALID' });
      }
      const lines = await tx.purchaseOrderLine.findMany({
        where: { purchaseOrderId: order.id, id: { in: input.lines.map((line) => line.purchaseOrderLineId) } },
      });
      if (lines.length !== input.lines.length || lines.some((line) => line.lineType !== 'MATERIAL' || !line.materialId || !line.materialCodeSnapshot)) {
        throw new UnprocessableEntityException({ code: 'RECEIPT_SOURCE_INVALID', detail: 'Only approved PO material lines are receivable.' });
      }
      const receiptNumber = legacyNumber ?? await this.numbers.next(context.auth.companyId, 'GOODS_RECEIPT', new Date(), tx);
      const receipt = await tx.goodsReceipt.create({
        data: {
          companyId: context.auth.companyId,
          projectId: input.projectId,
          supplierId: order.supplierId,
          warehouseId: input.warehouseId,
          purchaseOrderId: order.id,
          receiptNumber,
          createdByUserId: context.auth.userId,
          remarks: input.remarks ?? null,
          deliveryId: delivery?.deliveryId ?? null,
        },
      });
      for (const [index, selected] of input.lines.entries()) {
        if (!selected.quantity.isFinite() || selected.quantity.lte(0) || selected.quantity.decimalPlaces() > 4 || selected.quantity.greaterThan('99999999999999.9999')) {
          throw new UnprocessableEntityException({ code: 'RECEIPT_QUANTITY_INVALID' });
        }
        const source = lines.find((line) => line.id === selected.purchaseOrderLineId)!;
        await tx.goodsReceiptItem.create({
          data: {
            goodsReceiptId: receipt.id,
            lineNo: index + 1,
            purchaseOrderLineId: source.id,
            quotationAwardId: source.quotationAwardId,
            materialId: source.materialId!,
            materialCodeSnapshot: source.materialCodeSnapshot!,
            description: source.description,
            quantity: selected.quantity,
            uomId: source.uomId,
            uomCodeSnapshot: source.uomCodeSnapshot,
          },
        });
      }
      await this.audit.record({
        ...context, entityType: 'GOODS_RECEIPT', entityId: receipt.id,
        action: 'CREATE', newValues: { receiptNumber, purchaseOrderId: order.id, lineCount: input.lines.length },
      }, tx);
      if (delivery) await this.receiving!.receiptCreated(context,delivery,receipt.id,tx);
      return delivery ? this.get(context.auth,receipt.id,tx) : receipt;
    };
    return input.deliveryId && this.receiving ? this.receiving.receiptTransaction(create) : this.prisma.$transaction(create, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async updateDraft(
    context: AuditContext,
    id: string,
    remarks: string | null,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const receipt = await this.get(context.auth, id, tx);
      if (receipt.submittedAt || receipt.postedAt || receipt.reversedAt) {
        throw new ConflictException({ code: 'RECEIPT_NOT_DRAFT' });
      }
      const updated = await tx.goodsReceipt.update({
        where: { id }, data: { remarks },
      });
      await this.audit.record({
        ...context, entityType: 'GOODS_RECEIPT', entityId: id,
        action: 'UPDATE_DRAFT', oldValues: { remarks: receipt.remarks },
        newValues: { remarks },
      }, tx);
      return updated;
    });
  }

  async updateDraftLine(
    context: AuditContext,
    itemId: string,
    quantity: Prisma.Decimal,
  ) {
    if (!quantity.isFinite() || quantity.lte(0) || quantity.decimalPlaces() > 4 ||
        quantity.greaterThan('99999999999999.9999')) {
      throw new UnprocessableEntityException({ code: 'RECEIPT_QUANTITY_INVALID' });
    }
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.goodsReceiptItem.findFirst({
        where: { id: itemId, goodsReceipt: { companyId: context.auth.companyId } },
        select: { id: true, goodsReceiptId: true, quantity: true },
      });
      if (!item) throw new NotFoundException({ code: 'RECEIPT_ITEM_NOT_FOUND' });
      const receipt = await this.get(context.auth, item.goodsReceiptId, tx);
      if(receipt.deliveryId)throw new ConflictException({code:'RECEIVING_SOURCE_FROZEN'});
      if (receipt.submittedAt || receipt.postedAt || receipt.reversedAt) {
        throw new ConflictException({ code: 'RECEIPT_NOT_DRAFT' });
      }
      const updated = await tx.goodsReceiptItem.update({
        where: { id: itemId }, data: { quantity },
      });
      await this.audit.record({
        ...context, entityType: 'GOODS_RECEIPT_ITEM', entityId: itemId,
        action: 'UPDATE_DRAFT', oldValues: { quantity: item.quantity.toString() },
        newValues: { quantity: quantity.toString() },
      }, tx);
      return updated;
    });
  }

  async submit(context: AuditContext, id: string, workflowCode: string, conversionBusinessDate?: string) {
    return this.prisma.$transaction(async (tx) => {
      const receipt = await this.get(context.auth, id, tx);
      if (receipt.submittedAt || receipt.postedAt || receipt.reversedAt || !receipt.items.length) {
        throw new ConflictException({ code: 'RECEIPT_NOT_DRAFT' });
      }
      await this.currentOrder(context.auth, receipt.projectId, receipt.purchaseOrderId, tx);
      await this.receiving?.receiptReady(context.auth,receipt,tx);
      const activated=await activatedStockMaterials(tx,receipt.companyId,receipt.items.map(i=>i.materialId));
      const businessDate=explicitStockBusinessDate(conversionBusinessDate,activated.size>0);
      const approval = await this.approvals.start({
        companyId: context.auth.companyId, workflowCode,
        entityType: 'GOODS_RECEIPT', entityId: id,
      }, tx);
      const updated = await tx.goodsReceipt.update({
        where: { id },
        data: { approvalInstanceId: approval.id, submittedByUserId: context.auth.userId, submittedAt: new Date() },
      });
      if (businessDate !== undefined) await freezeSubmittedReceiptSources(tx, context.auth, {...receipt,items:receipt.items.filter(i=>activated.has(i.materialId))}, businessDate);
      await this.audit.record({ ...context, entityType: 'GOODS_RECEIPT', entityId: id, action: 'SUBMIT', newValues: { approvalInstanceId: approval.id } }, tx);
      return updated;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async approve(context: AuditContext, id: string, postKey: string, comment?: string) {
    const receipt = await this.get(context.auth, id);
    if (receipt.postedAt && receipt.postKey === postKey) return receipt;
    if (!receipt.approvalInstanceId || !receipt.submittedByUserId || receipt.postedAt || receipt.reversedAt) {
      throw new ConflictException({ code: 'RECEIPT_NOT_SUBMITTED' });
    }
    await this.approvals.approve(
      receipt.approvalInstanceId,
      context.auth,
      receipt.createdByUserId,
      comment,
      (tx) => this.completeReceiptApproval(context,id,postKey,tx),
    );
    return this.get(context.auth, id);
  }

  async reject(context: AuditContext, id: string, comment?: string) {
    const receipt = await this.get(context.auth, id);
    if (!receipt.approvalInstanceId || !receipt.submittedByUserId || receipt.postedAt) {
      throw new ConflictException({ code: 'RECEIPT_NOT_SUBMITTED' });
    }
    // The decision and its audit row commit together, or neither does.
    const result = await this.prisma.$transaction(async (tx) => {
      const result = await this.approvals.reject(
        receipt.approvalInstanceId!,
        context.auth,
        receipt.createdByUserId,
        comment,
        tx,
      );
      await this.audit.record({
        ...context, entityType: 'GOODS_RECEIPT', entityId: id,
        action: 'REJECT', newValues: { approvalState: result.approvalState },
      }, tx);
      return result;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return this.get(context.auth, id);
  }


  // Shared canonical inventory effects. The XP caller must already hold the
  // family, award, custody and receipt/approval locks before invoking this.
  private async completeReceiptApproval(context:AuditContext,id:string,postKey:string,tx:Prisma.TransactionClient,xp?:ReceiptRecord,postPayloadHash?:string):Promise<void>{
    const current = xp??await this.get(context.auth, id, tx);
    if(!xp)await this.receiving?.receiptReady(context.auth,current,tx);
    if(xp&&(xp.id!==id||!postPayloadHash))xpDeny();
    if (current.postedAt || current.reversedAt) throw new ConflictException({ code: 'RECEIPT_ALREADY_POSTED' });
    const postingPins = await loadReceiptPostingPins(tx, current);
    const sourceOrder = await tx.purchaseOrder.findFirst({
      where: { id: current.purchaseOrderId, companyId: current.companyId },
      select: { poNumber: true },
    });
    if (!sourceOrder) throw new ConflictException({ code: 'RECEIPT_PO_NOT_FOUND' });
    await tx.$executeRawUnsafe(
      'SELECT pg_advisory_xact_lock(hashtext($1))',
      'receipt-po:' + current.companyId + ':' + sourceOrder.poNumber,
    );
    const order = xp ? await tx.purchaseOrder.findFirst({where:{id:current.purchaseOrderId,companyId:current.companyId,scopeKind:'CONSOLIDATED',cancelledAt:null,approvalInstance:{approvalState:'APPROVED'}}}) : await this.currentOrder(context.auth, current.projectId, current.purchaseOrderId, tx);
    if(!order)xpDeny();
    for (const awardId of [...new Set(current.items.map((item) => item.quotationAwardId))].sort()) {
      await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', 'receipt-award:' + awardId);
    }
    await tx.$executeRawUnsafe(
      'SELECT pg_advisory_xact_lock(hashtext($1))',
      'inventory-warehouse:' + current.warehouseId,
    );
    await tx.$queryRawUnsafe<Array<{ id: string }>>(
      'SELECT id FROM warehouses WHERE id = $1::uuid FOR UPDATE',
      current.warehouseId,
    );
    const warehouse = await tx.warehouse.findFirst({
      where: { id: current.warehouseId, companyId: context.auth.companyId, isActive: true },
    });
    if (!warehouse || (warehouse.projectId && warehouse.projectId !== current.projectId)) {
      throw new ConflictException({ code: 'RECEIPT_WAREHOUSE_INACTIVE' });
    }
    const poLines = await tx.purchaseOrderLine.findMany({ where: { purchaseOrderId: order.id } });
    for (const item of current.items) {
      const source = poLines.find((line) => line.quotationAwardId === item.quotationAwardId);
      if (!source || source.lineType !== 'MATERIAL' || source.materialId !== item.materialId || source.uomId !== item.uomId ||
          (xp&&(source.id!==item.purchaseOrderLineId||source.allocationCompanyId!==current.companyId||source.allocationProjectId!==current.projectId))) {
        throw new ConflictException({ code: 'RECEIPT_PO_SOURCE_CHANGED' });
      }
      const posted = await tx.goodsReceiptItem.findMany({
        where: {
          quotationAwardId: item.quotationAwardId,
          goodsReceipt: { postedAt: { not: null }, reversedAt: null },
        },
        select: { quantity: true },
      });
      const total = posted.reduce((sum, row) => sum.plus(row.quantity), new Prisma.Decimal(0));
      if (total.plus(item.quantity).greaterThan(source.quantity)) {
        throw new ConflictException({ code: 'RECEIPT_OVER_PO_QUANTITY' });
      }
    }
    const now = new Date();
    await tx.goodsReceipt.update({
      where: { id },
      data: { postedAt: now, postedByUserId: context.auth.userId, postKey, ...(xp&&postPayloadHash!==undefined?{postPayloadHash}: {}) },
    });
    const postingDimensions = new Map<string, StockDimension>();
    for (const item of current.items) {
      const pin=postingPins.get(item.id);
      if (!pin&&!xp) continue;
      const dimension={companyId:current.companyId,warehouseId:current.warehouseId,projectId:current.projectId,materialId:item.materialId,uomId:pin?.stockUomId??item.uomId};
      postingDimensions.set(this.quantities.key(dimension),dimension);
    }
    for (const key of [...postingDimensions.keys()].sort()) await this.quantities.lock(tx,postingDimensions.get(key)!);
    for (const item of current.items) {
      const pin=postingPins.get(item.id);
      await tx.stockTransaction.create({
        data: {
          companyId: current.companyId, warehouseId: current.warehouseId,
          materialId: item.materialId, projectId: current.projectId, uomId: pin?.stockUomId ?? item.uomId,
          goodsReceiptId: id, goodsReceiptItemId: item.id,
          movementType: 'GOODS_RECEIPT', quantity: pin?.stockQuantity ?? item.quantity,
          effectKey: 'receipt:' + item.id,
          postedByUserId: context.auth.userId,
        },
      });
    }
    await this.audit.record({
      ...context, entityType: 'GOODS_RECEIPT', entityId: id,
      action: 'APPROVE_POST', newValues: { postKey, postedAt: now, lineCount: current.items.length },
    }, tx);
  }

  // Internal candidate entry only. No route registration or consolidated
  // release: bindXpApprovalSource admits positive legacy scope only.
  async decideXp(context:AuditContext,id:string,action:XpApprovalAction,postKey?:string,comment?:string){
    return withXpAuthorityRead(this.prisma,context.auth,async(scope)=>{
      const {tx,auth}=scope;
      if(!auth.permissions.includes('inventory.receipt.approve')||!['APPROVE','REJECT'].includes(action))
        throw new ForbiddenException({code:'XP_APPROVAL_ENTRY_DENIED'});
      if(action==='APPROVE'&&(!postKey||postKey.length>120))throw new UnprocessableEntityException({code:'RECEIPT_POST_KEY_INVALID'});
      const receipt=await this.get(auth,id,tx);
      // Exact legacy replay only. No stale session, consolidated scope or
      // inactive Project may disclose a prior outcome.
      if(action==='APPROVE'&&receipt.postedAt&&receipt.postKey===postKey){
        const projectScope=await this.access.scopeWhere(auth,tx);
        const [order,project]=await Promise.all([
          tx.purchaseOrder.findFirst({where:{id:receipt.purchaseOrderId,companyId:auth.companyId,scopeKind:'SINGLE_PROJECT',
            projectId:receipt.projectId,supplierId:receipt.supplierId},select:{id:true}}),
          tx.project.findFirst({where:{AND:[projectScope,{id:receipt.projectId,companyId:auth.companyId,isActive:true}]},select:{id:true}}),
        ]);
        if(!order||!project)throw new ForbiddenException({code:'XP_APPROVAL_ENTRY_DENIED'});
        if(receipt.deliveryId&&!await tx.receivingDelivery.findFirst({where:{id:receipt.deliveryId,companyId:auth.companyId,
          projectId:receipt.projectId,xpRootId:null},select:{id:true}}))throw new ForbiddenException({code:'XP_APPROVAL_ENTRY_DENIED'});
        return receipt;
      }
      const bound=await bindXpApprovalSource(scope,this.access,'GOODS_RECEIPT',id,action);
      if(receipt.approvalInstanceId!==bound.approvalInstanceId||!bound.makerUserIds.includes(receipt.createdByUserId))
        throw new ConflictException({code:'RECEIPT_NOT_SUBMITTED'});
      const effective={...context,auth};
      if(action==='APPROVE'){
        await this.approvals.approve(bound.approvalInstanceId,auth,receipt.createdByUserId,comment,
          client=>this.completeReceiptApproval(effective,id,postKey!,client),tx);
      }else{
        const result=await this.approvals.reject(bound.approvalInstanceId,auth,receipt.createdByUserId,comment,tx);
        await this.audit.record({...effective,entityType:'GOODS_RECEIPT',entityId:id,action:'REJECT',
          newValues:{approvalState:result.approvalState}},tx);
      }
      return this.get(auth,id,tx);
    });
  }

  async reverse(context: AuditContext, id: string, reversalKey: string, reason: string, existingTx?: Prisma.TransactionClient) {
    const reverseIn = (tx: Prisma.TransactionClient) => this.reverseBound(context,id,reversalKey,reason,tx);
    if (existingTx) return reverseIn(existingTx);
    return this.prisma.$transaction(reverseIn, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  private async reverseBound(context:AuditContext,id:string,reversalKey:string,reason:string,tx:Prisma.TransactionClient,xp?:ReceiptRecord,reversalPayloadHash?:string){
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'receipt-reverse:' + id}))`;
      const receipt = xp??await this.get(context.auth, id, tx);
      if(xp&&(xp.id!==id||!reversalPayloadHash))xpDeny();
      if (receipt.reversedAt && receipt.reversalKey === reversalKey) {
        if (receipt.reversalReason !== reason) {
          throw new ConflictException({ code: 'RECEIPT_REVERSAL_REPLAY_CONFLICT' });
        }
        return receipt;
      }
      if (!receipt.postedAt || receipt.reversedAt) {
        throw new ConflictException({ code: 'RECEIPT_NOT_REVERSIBLE' });
      }
      for (const item of [...receipt.items].sort((a, b) => a.id.localeCompare(b.id))) {
        await tx.$executeRawUnsafe(
          'SELECT pg_advisory_xact_lock(hashtext($1))',
          'finance-source:gr-item:' + item.id,
        );
      }
      const approvedInvoiceSource = await tx.supplierInvoiceItem.findFirst({
        where: {
          goodsReceiptItemId: { in: receipt.items.map((item) => item.id) },
          supplierInvoice: { state: 'APPROVED' },
        },
        select: { id: true },
      });
      if (approvedInvoiceSource) {
        throw new ConflictException({
          code: 'RECEIPT_REVERSAL_FINANCE_SOURCE_LOCKED',
          detail:
            'A Goods Receipt referenced by an approved Supplier Invoice cannot be reversed.',
        });
      }
      if(xp){
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'inventory-warehouse:'+receipt.warehouseId}))`;
        const warehouseRows=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.warehouses WHERE id=${receipt.warehouseId}::uuid AND company_id=${receipt.companyId}::uuid FOR UPDATE NOWAIT`;
        if(warehouseRows.length!==1||warehouseRows[0]?.id!==receipt.warehouseId)xpDeny();
      }
      const originals = receipt.stockTransactions.filter((row) => row.movementType === 'GOODS_RECEIPT');
      if (originals.length !== receipt.items.length) throw new ConflictException({ code: 'RECEIPT_LEDGER_INCOMPLETE' });

      const dimensions = new Map<
        string,
        { dimension: StockDimension; reversalQuantity: Prisma.Decimal }
      >();
      for (const row of originals) {
        if (!row.projectId) {
          throw new ConflictException({ code: 'RECEIPT_LEDGER_PROJECT_MISSING' });
        }
        const dimension: StockDimension = {
          companyId: row.companyId,
          warehouseId: row.warehouseId,
          materialId: row.materialId,
          projectId: row.projectId,
          uomId: row.uomId,
        };
        const key = this.quantities.key(dimension);
        const existing = dimensions.get(key);
        if (existing) {
          existing.reversalQuantity = existing.reversalQuantity.plus(row.quantity);
        } else {
          dimensions.set(key, {
            dimension,
            reversalQuantity: new Prisma.Decimal(row.quantity),
          });
        }
      }
      for (const key of [...dimensions.keys()].sort()) {
        await this.quantities.lock(tx, dimensions.get(key)!.dimension);
      }
      for (const { dimension, reversalQuantity } of dimensions.values()) {
        const available = await this.quantities.available(tx, dimension);
        if (reversalQuantity.greaterThan(available.available)) {
          throw new ConflictException({
            code: 'RECEIPT_REVERSAL_INSUFFICIENT_AVAILABLE',
            detail: 'Goods Receipt reversal cannot create negative stock or consume stock protected by an Active Reservation.',
          });
        }
      }

      const at = new Date();
      await tx.goodsReceipt.update({
        where: { id }, data: {
          reversedAt: at, reversedByUserId: context.auth.userId,
          reversalKey, reversalReason: reason, ...(xp&&reversalPayloadHash!==undefined?{reversalPayloadHash}:{}),
        },
      });
      for (const row of originals) {
        await tx.stockTransaction.create({
          data: {
            companyId: row.companyId, warehouseId: row.warehouseId,
            materialId: row.materialId, projectId: row.projectId,
            uomId: row.uomId, goodsReceiptId: id, goodsReceiptItemId: row.goodsReceiptItemId,
            movementType: 'GOODS_RECEIPT_REVERSAL', quantity: row.quantity.negated(),
            effectKey: 'receipt-reversal:' + row.id, reversalOfId: row.id,
            postedByUserId: context.auth.userId,
          },
        });
      }
      await this.audit.record({
        ...context, entityType: 'GOODS_RECEIPT', entityId: id,
        action: 'REVERSE', newValues: { reversalKey, reason, reversedAt: at },
      }, tx);
      if(xp){
        const updated=await tx.goodsReceipt.findUnique({where:{id},include:{items:{orderBy:{lineNo:'asc'}},approvalInstance:{include:{actions:{orderBy:{actionAt:'asc'}}}},stockTransactions:{orderBy:{postedAt:'asc'}}}});
        if(!updated)xpDeny();return updated;
      }
      return this.get(context.auth, id, tx);
  }


  // Internal held entry points only. The child actor sees only their own
  // receipt ID/status; no root evidence, other allocations or aggregate DTO.
  // Only explicit database aborts are safe reload conflicts; never replay
  // an approval or reversal after an ambiguous transport/commit outcome.
  private async consolidatedReceiptTransaction<T>(context:AuditContext,work:(scope:XpAuthorityReadTransaction)=>Promise<T>):Promise<T>{
    try{return await withXpAuthorityRead(this.prisma,context.auth,work);}
    catch(error){
      if(error instanceof Prisma.PrismaClientKnownRequestError&&
        (error.code==='P2034'||(error.code==='P2010'&&['40001','40P01','55P03'].includes(String(error.meta?.code)))))
        xpConflict('XP_GR_RETRY');
      throw error;
    }
  }

  async createConsolidatedXp(context:AuditContext,storage:Pick<DocumentStorage,'read'>,value:unknown){
    const input=normalizeXpGrCreate(value);
    return this.consolidatedReceiptTransaction(context,async scope=>{
      const {tx,auth}=scope;
      const digest=createHash('sha256').update(JSON.stringify(['XP_GR_CREATE_V1',auth.companyId,auth.userId,auth.sessionId,input])).digest('hex');
      const key='receiving-key:'+auth.companyId+':'+auth.userId+':'+input.requestKey;
      const keyRows=await tx.$queryRaw<{acquired:boolean}[]>`SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(${key},0)) AS acquired`;
      if(keyRows.length!==1||!keyRows[0]?.acquired)xpConflict('XP_GR_RETRY');
      await assertXpChildRootReady(scope,this.access,storage,input.childId,'CREATE');
      const child=await tx.receivingDelivery.findFirst({where:{id:input.childId,companyId:auth.companyId,status:'CHECKED',xpRootId:{not:null}},
        include:{lines:{orderBy:{lineNo:'asc'},include:{purchaseOrderLine:true}},goodsReceipt:{select:{id:true,createdByUserId:true}}}});
      if(!child?.purchaseOrderId||child.version!==input.expectedChildVersion)xpDeny();
      const prior=await tx.receivingOperation.findFirst({where:{companyId:auth.companyId,actorUserId:auth.userId,requestKey:input.requestKey}});
      if(prior){
        if(prior.action!=='CREATE_GR'||prior.bodyDigest!==digest||prior.deliveryId!==child.id||prior.projectId!==child.projectId||
          !child.goodsReceipt||child.goodsReceipt.createdByUserId!==auth.userId||
          JSON.stringify(prior.outcome)!==JSON.stringify({id:child.goodsReceipt.id}))xpDeny();
        return {id:child.goodsReceipt.id};
      }
      if(child.goodsReceipt)xpConflict('XP_GR_ALREADY_EXISTS');
      const accepted=child.lines.filter(l=>l.goodQuantity.gt(0));
      if(!accepted.length)xpConflict('RECEIPT_LINES_INVALID');
      const data=accepted.map((l,index)=>{
        const p=l.purchaseOrderLine;
        if(!p||p.purchaseOrderId!==child.purchaseOrderId||p.allocationCompanyId!==auth.companyId||p.allocationProjectId!==child.projectId||
          p.lineType!=='MATERIAL'||!p.materialId||!p.materialCodeSnapshot||p.materialId!==l.materialId||p.uomId!==l.uomId||l.goodQuantity.gt(p.quantity))xpDeny();
        return {lineNo:index+1,purchaseOrderLineId:p.id,quotationAwardId:p.quotationAwardId,materialId:p.materialId,
          materialCodeSnapshot:p.materialCodeSnapshot,description:p.description,quantity:l.goodQuantity,uomId:p.uomId,uomCodeSnapshot:p.uomCodeSnapshot};
      });
      const sequence=await tx.numberSequence.findFirst({where:{companyId:auth.companyId,sequenceCode:'GOODS_RECEIPT'}});
      if(!sequence||sequence.formatTemplate!=='GRNYYMM-###'||sequence.resetRule!=='MONTHLY')xpConflict('RECEIPT_NUMBERING_REQUIRED');
      const receiptNumber=await this.numbers.next(auth.companyId,'GOODS_RECEIPT',new Date(),tx);
      const receipt=await tx.goodsReceipt.create({data:{companyId:auth.companyId,projectId:child.projectId,supplierId:child.supplierId,
        warehouseId:child.warehouseId,purchaseOrderId:child.purchaseOrderId,receiptNumber,createdByUserId:auth.userId,
        remarks:input.remarks,deliveryId:child.id}});
      if((await tx.goodsReceiptItem.createMany({data:data.map(l=>({...l,goodsReceiptId:receipt.id}))})).count!==data.length)xpDeny();
      await tx.receivingOperation.create({data:{companyId:auth.companyId,projectId:child.projectId,actorUserId:auth.userId,
        requestKey:input.requestKey,action:'CREATE_GR',bodyDigest:digest,deliveryId:child.id,outcome:{id:receipt.id}}});
      await this.audit.record({...context,auth,entityType:'GOODS_RECEIPT',entityId:receipt.id,action:'CREATE',
        newValues:{receiptNumber,projectId:child.projectId,lineCount:data.length}},tx);
      return {id:receipt.id};
    });
  }

  private async loadConsolidatedXp(scope:XpAuthorityReadTransaction,id:string,storage:Pick<DocumentStorage,'read'>|null,action:'SUBMIT'|'APPROVE'|'REVERSE'){
    const {tx,auth}=scope;
    const cap=action==='SUBMIT'?'inventory.receipt.submit':action==='APPROVE'?'inventory.receipt.approve':'inventory.receipt.reverse';
    if(!auth.permissions.includes(cap)||!auth.permissions.includes('inventory.receipt.view'))xpDeny();
    const anchor=await tx.goodsReceipt.findFirst({where:{id,companyId:auth.companyId,purchaseOrder:{is:{scopeKind:'CONSOLIDATED'}},
      delivery:{is:{xpRootId:{not:null}}}},select:{id:true,projectId:true,deliveryId:true,purchaseOrderId:true}});
    if(!anchor?.deliveryId)xpDeny();
    const projectScope=await this.access.scopeWhere(auth,tx);
    if(!await tx.project.findFirst({where:{AND:[projectScope,{id:anchor.projectId,companyId:auth.companyId,isActive:true}]},select:{id:true}}))xpDeny();
    if(action!=='REVERSE'){
      if(!storage)xpDeny();
      await assertXpChildRootReady(scope,this.access,storage,anchor.deliveryId,action);
    }else{
      // Reversal uses immutable historical custody, not the current checker
      // or latest PO revision; it may not resurrect a revoked check.
      const po=await tx.purchaseOrder.findFirst({where:{id:anchor.purchaseOrderId,companyId:auth.companyId,scopeKind:'CONSOLIDATED'},select:{id:true,poNumber:true,projectId:true}});
      if(!po||po.projectId!==null)xpDeny();
      await xpLock(scope,'purchase-order:'+po.poNumber);await xpLock(scope,'receipt-po:'+auth.companyId+':'+po.poNumber);
      const poLock=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.purchase_orders WHERE id=${po.id}::uuid FOR UPDATE NOWAIT`;
      if(poLock.length!==1||poLock[0]?.id!==po.id)xpDeny();
      const awards=await tx.purchaseOrderLine.findMany({where:{purchaseOrderId:po.id},select:{quotationAwardId:true,allocationCompanyId:true,allocationProjectId:true}});
      if(awards.some(a=>a.allocationCompanyId!==auth.companyId||!a.allocationProjectId)||
        !awards.some(a=>a.allocationProjectId===anchor.projectId))xpDeny();
      for(const award of [...new Set(awards.map(a=>a.quotationAwardId))].sort())await xpLock(scope,'po-award:'+award);
      for(const award of [...new Set(awards.map(a=>a.quotationAwardId))].sort())await xpLock(scope,'receipt-award:'+award);
      // Lock persisted historical allocation Projects before root/child rows,
      // without widening the reversal actor's authorized child Project scope.
      await lockXpReceivingProjects(scope,awards.map(a=>a.allocationProjectId!));
      const child=await tx.receivingDelivery.findFirst({where:{id:anchor.deliveryId,companyId:auth.companyId,projectId:anchor.projectId,purchaseOrderId:po.id,xpRootId:{not:null},status:'CHECKED'},select:{id:true,xpRootId:true,version:true}});
      if(!child?.xpRootId)xpDeny();
      const rootLock=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.xp_delivery_roots WHERE id=${child.xpRootId}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE NOWAIT`;
      const childLock=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.receiving_deliveries WHERE id=${child.id}::uuid AND xp_root_id=${child.xpRootId}::uuid FOR UPDATE NOWAIT`;
      if(rootLock.length!==1||rootLock[0]?.id!==child.xpRootId||childLock.length!==1||childLock[0]?.id!==child.id||!await tx.xpChildVerifiedBinding.findFirst({where:{companyId:auth.companyId,
        rootId:child.xpRootId,childId:child.id,childVersion:child.version,projectId:anchor.projectId},select:{id:true}}))xpDeny();
    }
    const lock=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.goods_receipts WHERE id=${id}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE NOWAIT`;
    if(lock.length!==1||lock[0]?.id!==id)xpDeny();
    const receipt=await tx.goodsReceipt.findFirst({where:{id,companyId:auth.companyId,projectId:anchor.projectId,purchaseOrderId:anchor.purchaseOrderId,deliveryId:anchor.deliveryId},
      include:{items:{orderBy:{lineNo:'asc'}},approvalInstance:{include:{actions:{orderBy:{actionAt:'asc'}}}},stockTransactions:{orderBy:{postedAt:'asc'}}}});
    const child=await tx.receivingDelivery.findFirst({where:{id:anchor.deliveryId,companyId:auth.companyId,projectId:anchor.projectId,status:'CHECKED',
      xpRootId:{not:null},purchaseOrderId:anchor.purchaseOrderId},include:{lines:{include:{purchaseOrderLine:true}}}});
    if(!receipt||!child||receipt.supplierId!==child.supplierId||receipt.warehouseId!==child.warehouseId)xpDeny();
    const lines=child.lines.filter(l=>l.goodQuantity.gt(0));
    if(!lines.length||receipt.items.length!==lines.length||receipt.items.some(i=>{
      const l=lines.find(x=>x.purchaseOrderLineId===i.purchaseOrderLineId),p=l?.purchaseOrderLine;
      return !l||!p||p.allocationCompanyId!==auth.companyId||p.allocationProjectId!==receipt.projectId||
        p.purchaseOrderId!==receipt.purchaseOrderId||p.quotationAwardId!==i.quotationAwardId||p.materialId!==i.materialId||p.uomId!==i.uomId||!l.goodQuantity.eq(i.quantity);
    }))xpDeny();
    return receipt;
  }

  async submitConsolidatedXp(context:AuditContext,storage:Pick<DocumentStorage,'read'>,id:string,workflowCode:string,conversionBusinessDate?:string){
    inventoryUuid(id,'id');
    if(typeof workflowCode!=='string'||!workflowCode.trim()||workflowCode.length>80)xpDeny();
    return this.consolidatedReceiptTransaction(context,async scope=>{
      const {tx,auth}=scope,receipt=await this.loadConsolidatedXp(scope,id,storage,'SUBMIT');
      if(receipt.approvalInstanceId||receipt.submittedAt||receipt.postedAt||receipt.reversedAt)xpConflict('RECEIPT_NOT_DRAFT');
      // Same established activation boundary as legacy GR. Frozen pins
      // apply only to explicitly activated materials; no invented conversion.
      const active=await activatedStockMaterials(tx,receipt.companyId,receipt.items.map(i=>i.materialId));
      const date=explicitStockBusinessDate(conversionBusinessDate,active.size>0);
      const approval=await this.approvals.start({companyId:auth.companyId,workflowCode:workflowCode.trim(),entityType:'GOODS_RECEIPT',entityId:id},tx);
      const changed=await tx.goodsReceipt.updateMany({where:{id,companyId:auth.companyId,approvalInstanceId:null,submittedAt:null,postedAt:null,reversedAt:null},
        data:{approvalInstanceId:approval.id,submittedByUserId:auth.userId,submittedAt:new Date()}});
      if(changed.count!==1)xpConflict('RECEIPT_NOT_DRAFT');
      if(date!==undefined)await freezeSubmittedReceiptSources(tx,auth,{...receipt,items:receipt.items.filter(i=>active.has(i.materialId))},date);
      const original=receipt.items.filter(i=>!active.has(i.materialId));
      if(original.length){
        const saved=await tx.xpGrOriginalUnitPin.createMany({data:original.map(i=>({receiptId:receipt.id,receiptItemId:i.id,
          companyId:receipt.companyId,projectId:receipt.projectId,materialId:i.materialId,sourceUomId:i.uomId,sourceQuantity:i.quantity}))});
        if(saved.count!==original.length)xpDeny();
      }
      await this.audit.record({...context,auth,entityType:'GOODS_RECEIPT',entityId:id,action:'SUBMIT',newValues:{approvalInstanceId:approval.id}},tx);
      return {id,approvalState:approval.approvalState};
    });
  }

  async decideConsolidatedXp(context:AuditContext,storage:Pick<DocumentStorage,'read'>,id:string,action:XpApprovalAction,postKey?:string,comment?:string){
    inventoryUuid(id,'id');
    if(!['APPROVE','REJECT'].includes(action)||(action==='APPROVE'&&(typeof postKey!=='string'||!postKey.trim()||postKey.length>120))||
      (comment!==undefined&&(typeof comment!=='string'||comment.length>10000)))xpDeny();
    return this.consolidatedReceiptTransaction(context,async scope=>{
      const {tx,auth}=scope;
      const digest=action==='APPROVE'?xpGrPayloadHash(auth,id,'POST',postKey!,comment??null):undefined;
      if(action==='APPROVE')await xpLock(scope,'xp-gr-post-key:'+postKey);
      const receipt=await this.loadConsolidatedXp(scope,id,storage,'APPROVE');
      if(action==='APPROVE'&&receipt.postedAt){
        if(receipt.postKey!==postKey||receipt.postedByUserId!==auth.userId||receipt.postPayloadHash!==digest||receipt.reversedAt)xpDeny();
        return {id,approvalState:'APPROVED'};
      }
      if(!receipt.approvalInstanceId||!receipt.submittedByUserId||receipt.postedAt||receipt.reversedAt)xpConflict('RECEIPT_NOT_SUBMITTED');
      const instanceLock=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.approval_instances WHERE id=${receipt.approvalInstanceId}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE NOWAIT`;
      if(instanceLock.length!==1||instanceLock[0]?.id!==receipt.approvalInstanceId)xpDeny();
      await assertXpApprovalEntry(scope,this.access,{entityType:'GOODS_RECEIPT',entityId:id,approvalInstanceId:receipt.approvalInstanceId,
        makerUserIds:[receipt.createdByUserId,receipt.submittedByUserId],projectIds:[receipt.projectId]},action);
      const result=action==='APPROVE'
        ?await this.approvals.approve(receipt.approvalInstanceId,auth,receipt.createdByUserId,comment,async client=>{
          if(client!==tx)xpDeny();await this.completeReceiptApproval({...context,auth},id,postKey!,tx,receipt,digest);
        },tx)
        :await this.approvals.reject(receipt.approvalInstanceId,auth,receipt.createdByUserId,comment,tx);
      if(action==='REJECT')await this.audit.record({...context,auth,entityType:'GOODS_RECEIPT',entityId:id,action:'REJECT',
        newValues:{approvalState:result.approvalState}},tx);
      return {id,approvalState:result.approvalState};
    });
  }

  async reverseConsolidatedXp(context:AuditContext,id:string,reversalKey:string,reason:string){
    inventoryUuid(id,'id');
    if(typeof reversalKey!=='string'||!reversalKey.trim()||reversalKey.length>120||typeof reason!=='string'||!reason.trim()||reason.length>10000)xpDeny();
    return this.consolidatedReceiptTransaction(context,async scope=>{
      const digest=xpGrPayloadHash(scope.auth,id,'REVERSE',reversalKey,reason);
      await xpLock(scope,'receipt-reverse:'+id);
      await xpLock(scope,'xp-gr-reversal-key:'+reversalKey);
      const receipt=await this.loadConsolidatedXp(scope,id,null,'REVERSE');
      if(receipt.reversedAt&&(receipt.reversedByUserId!==scope.auth.userId||receipt.reversalKey!==reversalKey||receipt.reversalPayloadHash!==digest))xpDeny();
      const result=await this.reverseBound({...context,auth:scope.auth},id,reversalKey,reason,scope.tx,receipt,digest);
      return {id,reversedAt:result.reversedAt};
    });
  }

  private async currentOrder(
    auth: AuthenticatedUserContext,
    projectId: string,
    purchaseOrderId: string,
    db: Db,
  ) {
    await this.access.assertAccess(auth, projectId, db);
    const order = await db.purchaseOrder.findFirst({
      where: {
        id: purchaseOrderId, companyId: auth.companyId, projectId,
        scopeKind: 'SINGLE_PROJECT',
        cancelledAt: null,
        approvalInstance: { approvalState: APPROVAL_STATE.APPROVED },
      },
    });
    if (!order) throw new ConflictException({ code: 'RECEIPT_PO_NOT_APPROVED' });
    const newer = await db.purchaseOrder.findFirst({
      where: {
        companyId: auth.companyId, poNumber: order.poNumber,
        revisionNo: { gt: order.revisionNo }, cancelledAt: null,
        approvalInstance: { approvalState: APPROVAL_STATE.APPROVED },
      },
      select: { id: true },
    });
    if (newer) throw new ConflictException({ code: 'RECEIPT_PO_NOT_CURRENT' });
    return order;
  }
}
