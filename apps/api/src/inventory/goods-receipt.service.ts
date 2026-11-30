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
import { withXpAuthorityRead } from '../authorization/xp-authority-transaction';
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
    const result = await this.approvals.reject(
      receipt.approvalInstanceId, context.auth, receipt.createdByUserId, comment,
    );
    await this.audit.record({
      ...context, entityType: 'GOODS_RECEIPT', entityId: id,
      action: 'REJECT', newValues: { approvalState: result.approvalState },
    });
    return this.get(context.auth, id);
  }


  // Shared canonical inventory effects. The XP caller must already hold the
  // family, award, custody and receipt/approval locks before invoking this.
  private async completeReceiptApproval(context:AuditContext,id:string,postKey:string,tx:Prisma.TransactionClient):Promise<void>{
    const current = await this.get(context.auth, id, tx);
    await this.receiving?.receiptReady(context.auth,current,tx);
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
    const order = await this.currentOrder(context.auth, current.projectId, current.purchaseOrderId, tx);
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
      if (!source || source.lineType !== 'MATERIAL' || source.materialId !== item.materialId || source.uomId !== item.uomId) {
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
      data: { postedAt: now, postedByUserId: context.auth.userId, postKey },
    });
    const postingDimensions = new Map<string, StockDimension>();
    for (const item of current.items) {
      const pin=postingPins.get(item.id);
      if (!pin) continue;
      const dimension={companyId:current.companyId,warehouseId:current.warehouseId,projectId:current.projectId,materialId:item.materialId,uomId:pin.stockUomId};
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
    const reverseIn = async (tx: Prisma.TransactionClient) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'receipt-reverse:' + id}))`;
      const receipt = await this.get(context.auth, id, tx);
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
          reversalKey, reversalReason: reason,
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
      return this.get(context.auth, id, tx);
    };
    if (existingTx) return reverseIn(existingTx);
    return this.prisma.$transaction(reverseIn, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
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
