import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { NestFactory } from '@nestjs/core';

import { AppModule } from '../app.module';
import { storeCoverToday } from '../authorization/store-cover';
import { ProblemDetailsFilter } from '../common/problem-details.filter';
import { receivingFixture } from '../inventory/receiving-test-fixture';
import { PrismaService } from '../prisma/prisma.service';

const doc = ['documents.document.view', 'documents.document.upload', 'documents.document.link'];
const actions = (prefix: string, ...names: string[]) => names.map((name) => 'inventory.' + prefix + '.' + name);
// The six DEC-047 Store functions, plus the powerless reverse grants Store roles still carry.
const STORE_GRANTS = [
  'projects.project.view', 'projects.team.view', ...doc,
  ...actions('material_request', 'view', 'create', 'edit', 'link', 'acknowledge'),
  'procurement.pr.view', 'procurement.pr.manage', 'procurement.pr.submit',
  ...actions('receiving', 'view', 'capture', 'edit', 'link_po'),
  ...actions('receipt', 'view', 'create', 'edit', 'submit'),
  ...actions('issue', 'view', 'create', 'edit', 'submit', 'reverse'),
  ...actions('return', 'view', 'create', 'edit', 'submit', 'reverse'),
  ...actions('transfer', 'view', 'create', 'edit', 'submit', 'dispatch', 'receipt_view', 'receive', 'reverse'),
  'equipment.custody.view', 'equipment.custody.manage',
  ...actions('stock_count', 'view', 'create', 'edit', 'submit'),
];
const MANAGER_GRANTS = [
  // Owner decision D15: the synthetic Project Manager holds the separate cover permission.
  'projects.project.view', 'projects.team.view', 'projects.team.store_cover', ...actions('receipt', 'reverse'),
  ...actions('issue', 'view', 'approve', 'reverse'), ...actions('return', 'view', 'approve', 'reverse'),
  ...actions('transfer', 'view', 'approve', 'reverse', 'configure', 'receipt_view'),
  ...actions('stock_count', 'view', 'approve'),
];

test('SS18 a covering Storekeeper can do all six Store duties at that site only, and only while cover lasts', async (t) => {
  const oldStorage = process.env.STORAGE_ROOT;
  const storage = await mkdtemp(join(tmpdir(), 'store-cover-duties-'));
  process.env.STORAGE_ROOT = storage;
  const db = new PrismaService();
  await db.$connect();
  const app = await NestFactory.create(AppModule, { logger: false });
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new ProblemDetailsFilter());
  await app.listen(0, '127.0.0.1');
  const base = (await app.getUrl()) + '/api/v1';
  try {
    const f = await receivingFixture(db);
    type Actor = typeof f.store;
    const cover = f.outsider;
    const [site, home] = [f.project, f.unassigned];
    const other = await db.project.create({ data: {
      companyId: f.company.id, customerId: site.customerId, projectCode: 'OTHER', projectName: 'Third site', contractValue: '0',
      plannedStartDate: new Date('2026-01-01'), plannedCompletionDate: new Date('2027-12-31'),
    } });
    const setRole = async (actor: Actor, roleCode: string, codes: string[], replace: boolean) => {
      const rows = await db.permission.findMany({ where: { permissionCode: { in: codes } } });
      assert.equal(rows.length, new Set(codes).size, 'every permission must already exist');
      if (replace) await db.rolePermission.deleteMany({ where: { roleId: actor.role.id } });
      await db.rolePermission.createMany({ data: rows.map((row) => ({ roleId: actor.role.id, permissionId: row.id })), skipDuplicates: true });
      await db.role.update({ where: { id: actor.role.id }, data: { roleCode } });
    };
    await setRole(cover, 'STOREKEEPER', STORE_GRANTS, true);
    await setRole(f.pm, 'PROJECT_MANAGER', MANAGER_GRANTS, false);
    for (const actor of [cover, f.pm]) {
      await db.projectMember.create({ data: { projectId: home.id, employeeId: actor.employee.id, projectRole: 'Site team' } });
    }
    const warehouse = (projectId: string, warehouseCode: string) => db.warehouse.create({ data: {
      companyId: f.company.id, projectId, warehouseCode, warehouseName: warehouseCode + ' store', isSiteWarehouse: true,
    } });
    const [homeStore, otherStore] = [await warehouse(home.id, 'HOME'), await warehouse(other.id, 'OTHER')];
    for (const [entityType, prefix] of [['MATERIAL_ISSUE', 'MI'], ['MATERIAL_RETURN', 'MRT'], ['STOCK_TRANSFER', 'ST']] as const) {
      await db.numberSequence.create({ data: { companyId: f.company.id, entityType, sequenceCode: entityType, formatTemplate: prefix + 'YYMM-###', resetRule: 'MONTHLY' } });
    }
    const workflow = async (entityType: string, workflowCode = 'COVER-' + entityType) => db.approvalWorkflow.create({ data: {
      companyId: f.company.id, workflowCode, workflowName: 'Synthetic ' + entityType, entityType,
      steps: { create: [{ stepNo: 1, stepName: 'Independent Project Manager', requiredApprovals: 1, stepRoles: { create: [{ roleId: f.pm.role.id }] } }] },
    } });
    const flows = {
      issue: (await workflow('MATERIAL_ISSUE')).workflowCode,
      return: (await workflow('MATERIAL_RETURN')).workflowCode,
      transfer: (await workflow('STOCK_TRANSFER')).workflowCode,
    };
    await workflow('MOVEMENT_CORRECTION', 'SS16_MOVEMENT_CORRECTION');
    const type = await db.equipmentType.create({ data: { companyId: f.company.id, equipmentTypeCode: 'TOOL', equipmentTypeName: 'Tool' } });
    const tool = async (equipmentCode: string, projectId: string) => {
      const row = await db.equipment.create({ data: { companyId: f.company.id, equipmentTypeId: type.id, equipmentCode, equipmentName: 'Drill' } });
      await db.equipmentAssignment.create({ data: { companyId: f.company.id, equipmentId: row.id, projectId, assignedFrom: new Date('2026-01-01') } });
      return row;
    };
    const [siteTool, otherTool] = [await tool('CG00001', site.id), await tool('CG00002', other.id)];

    const send = async (actor: Actor, path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => {
      const form = body instanceof FormData;
      const response = await fetch(base + path, { method,
        headers: { Cookie: 'erp_session=' + actor.session.sessionToken, 'x-csrf-token': actor.session.csrfToken, ...(body === undefined || form ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: form ? body : JSON.stringify(body) }) });
      const raw = await response.text();
      return { status: response.status, body: raw ? JSON.parse(raw) : null };
    };
    const call = async (actor: Actor, path: string, status: number, body?: unknown, method?: string): Promise<any> => {
      const result = await send(actor, path, body, method);
      assert.equal(result.status, status, path + ' ' + JSON.stringify(result.body));
      return result.body?.data;
    };
    const evidence = (label: string) => {
      const form = new FormData();
      form.set('documentTypeId', f.documentType.id);
      form.set('file', new Blob([Buffer.from('%PDF-1.4\nSynthetic ' + label + '\n')], { type: 'application/pdf' }), label + '.pdf');
      return form;
    };
    const upload = (projectId: string, target: string, id: string, label: string) =>
      call(cover, '/documents/projects/' + projectId + '/targets/' + target + '/' + id, 201, evidence(label));
    const balance = async (projectId: string) =>
      (await db.stockTransaction.aggregate({ where: { projectId }, _sum: { quantity: true } }))._sum.quantity?.toFixed(4) ?? '0.0000';

    const today = storeCoverToday();
    const day = today.toISOString().slice(0, 10);
    const line = (quantity: string) => ({ materialId: f.material.id, uomId: f.uom.id, quantity });
    const request = (projectId: string, warehouseId: string) => ({
      requestKey: randomUUID(), projectId, warehouseId, requesterEmployeeId: f.viewer.employee.id, requestDate: day, remarks: null,
      lines: [{ materialId: f.material.id, uomId: f.uom.id, requestedQuantity: '4.0000', wbsId: null, costCodeId: null, activityId: null, remarks: null }],
    });
    const delivery = (projectId: string, warehouseId: string) => f.input({ projectId, warehouseId,
      lines: [{ materialId: f.material.id, uomId: f.uom.id, observedQuantity: '10.0000', goodQuantity: '10.0000', condition: 'NORMAL', note: 'Checked on arrival' }] });
    const receipt = (projectId: string, warehouseId: string) => ({ projectId, warehouseId, purchaseOrderId: f.po.id, lines: [{ purchaseOrderLineId: f.po.lines[0]!.id, quantity: '10.0000' }] });
    const issue = (projectId: string, warehouseId: string, quantity = '2.0000') => ({ projectId, warehouseId, issueDate: day, issuedToEmployeeId: f.viewer.employee.id, lines: [line(quantity)] });
    const transfer = (from: { id: string; store: string }, to: { id: string; store: string }, quantity: string) => ({
      sourceWarehouseId: from.store, destinationWarehouseId: to.store, transferDate: day,
      lines: [{ ...line(quantity), sourceProjectId: from.id, destinationProjectId: to.id }],
    });
    const loan = (projectId: string, equipmentId: string) => ({ projectId, equipmentId, borrowerEmployeeId: f.viewer.employee.id, siteLabel: 'Block A', issuedOn: day, dueOn: day, conditionOut: 'Good' });
    const count = (projectId: string, warehouseId: string) => ({ projectId, warehouseId, materialId: f.material.id, uomId: f.uom.id, countedAt: new Date().toISOString(), actualQuantity: '8.0000', evidenceReference: 'Count sheet 1' });
    const [atSite, atHome, atOther] = [{ id: site.id, store: f.warehouse.id }, { id: home.id, store: homeStore.id }, { id: other.id, store: otherStore.id }];

    /** Starting any of the six duties at one site. Each body is otherwise valid. */
    const starts = (at: { id: string; store: string }, equipmentId: string): [string, string, unknown][] => [
      ['material request', '/inventory/material-requests', request(at.id, at.store)],
      ['purchase request', '/procurement/projects/' + at.id + '/purchase-requests', {}],
      ['delivery', '/inventory/receiving/deliveries', delivery(at.id, at.store)],
      ['goods receipt', '/inventory/goods-receipts', receipt(at.id, at.store)],
      ['issue', '/inventory/material-issues', issue(at.id, at.store)],
      ['return', '/inventory/material-returns', { projectId: at.id, warehouseId: at.store, returnDate: day, lines: [{ materialIssueItemId: randomUUID(), quantity: '1.0000' }] }],
      ['transfer out', '/inventory/stock-transfers', transfer(at, atHome, '1.0000')],
      ['tool loan', '/equipment/custody', loan(at.id, equipmentId)],
      ['stock count', '/inventory/stock-counts', count(at.id, at.store)],
    ];
    const footprint = async (projectId: string) => JSON.stringify(await Promise.all([
      db.materialRequest.count({ where: { projectId } }), db.purchaseRequest.count({ where: { projectId } }),
      db.receivingDelivery.count({ where: { projectId } }), db.goodsReceipt.count({ where: { projectId } }),
      db.materialIssue.count({ where: { projectId } }), db.materialReturn.count({ where: { projectId } }),
      db.stockTransferItem.count({ where: { sourceProjectId: projectId } }), db.stockCount.count({ where: { projectId } }),
      db.stockTransaction.count({ where: { projectId } }), db.document.count({ where: { companyId: f.company.id } }),
      db.$queryRaw`SELECT count(*)::int AS n, count(returned_on)::int AS returned FROM equipment_custody_loans WHERE project_id=${projectId}::uuid`,
    ]));
    const refused = async (at: { id: string; store: string }, equipmentId: string) => {
      const before = await footprint(at.id);
      for (const [name, path, body] of starts(at, equipmentId)) {
        const result = await send(cover, path, body);
        assert.equal(result.status, 403, name + ' ' + JSON.stringify(result.body));
      }
      assert.equal(await footprint(at.id), before, 'a refused duty must leave no record');
    };

    const coverPath = '/projects/' + site.id + '/store-cover';
    let coverId = '';
    let assignmentId = '';
    const arrange = async () => {
      const made = await call(f.pm, coverPath, 201, { employeeId: cover.employee.id, endDate: day });
      assignmentId = made.assignmentId;
      return made.id as string;
    };
    await t.test('without cover, none of the duties work at the site', async () => {
      await refused(atSite, siteTool.id);
      coverId = await arrange();
      await refused(atOther, otherTool.id);
    });

    await t.test('duty 1: material requests and purchase requests, including editing a draft', async () => {
      const made = await call(cover, '/inventory/material-requests', 201, request(site.id, f.warehouse.id));
      const saved = await call(cover, '/inventory/material-requests/' + made.id, 200);
      await call(cover, '/inventory/material-requests/' + made.id + '/revisions', 201, {
        requestKey: randomUUID(), expectedVersion: saved.version, reason: 'Foreman corrected the quantity', requestDate: day, remarks: null,
        lines: [{ id: saved.lines[0].id, requestedQuantity: '3.0000', remarks: null }],
      });
      const wbs = await db.wbsElement.findFirstOrThrow({ where: { projectId: site.id } });
      const pr = await call(cover, '/procurement/projects/' + site.id + '/purchase-requests', 201, { remarks: 'Cover request' });
      await call(cover, '/procurement/purchase-requests/' + pr.id + '/lines', 201, { lineType: 'MATERIAL', ...line('5.0000'), wbsId: wbs.id, costCodeId: f.costCode.id, requiredOnSite: day });
      await call(cover, '/procurement/purchase-requests/' + pr.id + '/submit', 201, { workflowCode: f.prWorkflow.workflowCode });
      await call(cover, '/procurement/purchase-requests/' + pr.id + '/approve', 403, { comment: 'Not allowed' });
      assert.equal((await db.purchaseRequest.findUniqueOrThrow({ where: { id: pr.id } })).createdByUserId, cover.user.id);
    });

    await t.test('duty 2: a delivery with its evidence becomes a receipt after independent checks', async () => {
      const root = '/inventory/receiving';
      await call(f.config, root + '/projects/' + site.id + '/enable', 201, { requestKey: randomUUID(), reason: 'Synthetic site only' });
      const { id } = await call(cover, root + '/deliveries', 201, delivery(site.id, f.warehouse.id));
      const detail = () => call(cover, root + '/deliveries/' + id, 200);
      const command = async (extra: object) => ({ requestKey: randomUUID(), expectedVersion: (await detail()).version, reason: 'Cover record', ...extra });
      const first = await detail();
      await call(cover, root + '/deliveries/' + id + '/link-po', 201, await command({ purchaseOrderId: f.po.id, lines: [{ id: first.lines[0].id, purchaseOrderLineId: f.po.lines[0]!.id }] }));
      for (const purpose of ['DELIVERY_NOTE', 'RECEIVER_SIGNATURE', 'CONDITION_PHOTO']) {
        const file = await upload(site.id, 'RECEIVING_DELIVERY', id, purpose);
        await call(cover, root + '/deliveries/' + id + '/evidence', 201, await command({ documentId: file.id, purpose, signedEvidenceConfirmed: purpose === 'RECEIVER_SIGNATURE' }));
      }
      await call(cover, root + '/deliveries/' + id + '/check', 403, await command({ decision: 'ACCEPT' }));
      await call(f.jai, root + '/deliveries/' + id + '/check', 201, await command({ decision: 'ACCEPT' }));
      const row = await call(cover, '/inventory/goods-receipts', 201, { ...receipt(site.id, f.warehouse.id), deliveryId: id, requestKey: randomUUID(), expectedDeliveryVersion: (await detail()).version });
      await call(cover, '/inventory/goods-receipts/' + row.id + '/submit', 201, { workflowCode: f.receiptWorkflow.workflowCode });
      await call(cover, '/inventory/goods-receipts/' + row.id + '/approve', 403, { postKey: randomUUID() });
      assert.equal(await balance(site.id), '0.0000');
      await call(f.pm, '/inventory/goods-receipts/' + row.id + '/approve', 201, { postKey: randomUUID() });
      assert.equal(await balance(site.id), '10.0000');
    });

    const issues = '/inventory/material-issues';
    const newIssue = async (quantity: string, post: boolean) => {
      const row = await call(cover, issues, 201, issue(site.id, f.warehouse.id, quantity));
      await call(cover, issues + '/' + row.id + '/submit', 201, { workflowCode: flows.issue });
      await call(cover, issues + '/' + row.id + '/approve', 403, { postKey: randomUUID() });
      if (post) await call(f.pm, issues + '/' + row.id + '/approve', 201, { postKey: randomUUID() });
      return row.id as string;
    };
    await t.test('duty 3: issues, returns and transfers both ways, including receiving at the covered site', async () => {
      const issueId = await newIssue('2.0000', true);
      const item = await db.materialIssueItem.findFirstOrThrow({ where: { materialIssueId: issueId } });
      const back = await call(cover, '/inventory/material-returns', 201, { projectId: site.id, warehouseId: f.warehouse.id, returnDate: day, lines: [{ materialIssueItemId: item.id, quantity: '1.0000' }] });
      await call(cover, '/inventory/material-returns/' + back.id + '/submit', 201, { workflowCode: flows.return });
      await call(cover, '/inventory/material-returns/' + back.id + '/approve', 403, { postKey: randomUUID() });
      await call(f.pm, '/inventory/material-returns/' + back.id + '/approve', 201, { postKey: randomUUID() });
      assert.equal(await balance(site.id), '9.0000');

      const custody = '/inventory/transfer-custody';
      for (const projectId of [site.id, home.id]) await call(f.pm, custody + '/projects/' + projectId + '/enable', 201, { requestKey: randomUUID(), reason: 'Synthetic transfer custody' });
      const move = async (from: typeof atSite, to: typeof atSite, quantity: string) => {
        const { id } = await call(cover, '/inventory/stock-transfers', 201, transfer(from, to, quantity));
        const at = custody + '/projects/' + to.id + '/transfers/' + id;
        const version = async () => (await call(cover, at, 200)).version;
        await call(cover, '/inventory/stock-transfers/' + id + '/submit', 201, { workflowCode: flows.transfer });
        await call(cover, '/inventory/stock-transfers/' + id + '/approve', 403, { postKey: randomUUID() });
        await call(f.pm, '/inventory/stock-transfers/' + id + '/approve', 201, { postKey: randomUUID() });
        await call(cover, custody + '/transfers/' + id + '/dispatch', 201, { requestKey: randomUUID(), expectedVersion: await version(), reason: 'Loaded on truck' });
        const prepared = await call(cover, at + '/receipts', 201, { requestKey: randomUUID(), expectedVersion: await version(), reason: 'Arrived' });
        const file = await upload(to.id, 'TRANSFER_RECEIPT', prepared.receiptId, 'transfer-' + quantity);
        const moved = await db.stockTransferItem.findFirstOrThrow({ where: { stockTransferId: id } });
        await call(cover, at + '/receipts/' + prepared.receiptId + '/receive', 201, { requestKey: randomUUID(), expectedVersion: await version(), reason: 'All received', documentId: file.id, lines: [{ transferItemId: moved.id, quantity, note: 'Counted' }] });
      };
      await move(atSite, atHome, '3.0000');
      assert.deepEqual([await balance(site.id), await balance(home.id)], ['6.0000', '3.0000']);
      await move(atHome, atSite, '2.0000');
      assert.deepEqual([await balance(site.id), await balance(home.id)], ['8.0000', '1.0000']);
    });

    const custodyPath = '/equipment/custody';
    await t.test('duty 4: tools are lent and returned', async () => {
      const row = await call(cover, custodyPath, 201, loan(site.id, siteTool.id));
      await call(cover, custodyPath + '/' + row.id + '/return', 201, { returnedOn: day, conditionIn: 'Good' });
      const loans = await call(cover, custodyPath + '?projectId=' + site.id, 200);
      assert.deepEqual(loans.map((item: any) => [item.issuedByUserId, item.returnedByUserId]), [[cover.user.id, cover.user.id]]);
    });

    await t.test('duty 5: a physical count is recorded, edited and submitted, never approved by the counter', async () => {
      const counts = '/inventory/stock-counts';
      const row = await call(cover, counts, 201, count(site.id, f.warehouse.id));
      const edited = await call(cover, counts + '/' + row.id, 200, { expectedVersion: row.version, evidenceReference: 'Count sheet 1, signed' }, 'PATCH');
      const sent = await call(cover, counts + '/' + row.id + '/submit', 201, { expectedVersion: edited.version });
      const decision = { expectedVersion: sent.version, postKey: randomUUID() };
      await call(cover, counts + '/' + row.id + '/approve', 403, decision);
      await call(f.pm, counts + '/' + row.id + '/approve', 201, decision);
      assert.equal(await balance(site.id), '8.0000');
    });

    const corrections = '/inventory/movement-corrections';
    const correction = () => ({ requestKey: randomUUID(), reason: 'Wrong issue recorded' });
    await t.test('duty 6: drafts are edited and submitted records corrected or cancelled through the Project Manager', async () => {
      const draft = await call(cover, issues, 201, issue(site.id, f.warehouse.id));
      await call(cover, issues + '/' + draft.id, 200, { remarks: 'Corrected before submission' }, 'PATCH');
      const posted = await newIssue('1.0000', true);
      assert.equal(await balance(site.id), '7.0000');
      // The powerless grant the Store role still carries does not reverse anything.
      await call(cover, issues + '/' + posted + '/reverse', 409, { reversalKey: randomUUID(), reason: 'Direct reversal' });
      const reversal = await call(cover, corrections + '/sources/MATERIAL_ISSUE/' + posted + '/requests', 201, correction());
      await call(cover, corrections + '/' + reversal.id + '/approve', 403, { comment: 'Self decision' });
      assert.equal(await balance(site.id), '7.0000');
      await call(f.pm, corrections + '/' + reversal.id + '/approve', 201, { comment: 'Agreed' });
      assert.equal(await balance(site.id), '8.0000');
      const waiting = await newIssue('1.0000', false);
      const cancel = await call(cover, corrections + '/sources/MATERIAL_ISSUE/' + waiting + '/cancellation-requests', 201, correction());
      await call(cover, corrections + '/' + cancel.id + '/approve', 403, { comment: 'Self decision' });
      await call(f.pm, corrections + '/' + cancel.id + '/approve', 201, { comment: 'Agreed' });
      assert.equal(await balance(site.id), '8.0000');
    });

    await t.test('approval authority gained during cover never reaches the covered site', async () => {
      const waiting = await newIssue('1.0000', false);
      const stock = await balance(site.id);
      // The covering Storekeeper also becomes a Project Manager, with every approval permission and the workflow role.
      await db.userRole.create({ data: { companyId: f.company.id, userId: cover.user.id, roleId: f.pm.role.id } });
      for (const [path, body] of [
        [issues + '/' + waiting + '/approve', { postKey: randomUUID() }],
        [coverPath, { employeeId: cover.employee.id }],
        [coverPath + '/' + coverId + '/end', { assignmentId }],
      ] as [string, unknown][]) assert.equal((await send(cover, path, body)).status, 403, path);
      await refused(atSite, siteTool.id);
      assert.equal((await db.materialIssue.findUniqueOrThrow({ where: { id: waiting } })).postedAt, null);
      assert.equal(await balance(site.id), stock);
      // Back to Store duties only, the Project Manager can arrange cover again.
      await db.userRole.deleteMany({ where: { userId: cover.user.id, roleId: f.pm.role.id } });
      await refused(atSite, siteTool.id);
      assert.equal(await arrange(), coverId);
      await call(cover, issues, 201, issue(site.id, f.warehouse.id, '1.0000'));
    });

    await t.test('when cover ends, open work at the site closes to them while their own site still works', async () => {
      const draft = await call(cover, issues, 201, issue(site.id, f.warehouse.id));
      const posted = await newIssue('1.0000', true);
      const counted = await call(cover, '/inventory/stock-counts', 201, count(site.id, f.warehouse.id));
      const lent = await call(cover, custodyPath, 201, loan(site.id, siteTool.id));
      const sheet = await call(cover, '/inventory/material-requests', 201, request(site.id, f.warehouse.id));
      await upload(site.id, 'MATERIAL_REQUEST', sheet.id, 'before-end');
      await call(f.pm, coverPath + '/' + coverId + '/end', 201, { assignmentId, note: 'Regular Storekeeper is back' });

      await refused(atSite, siteTool.id);
      const before = await footprint(site.id);
      const stock = await balance(site.id);
      for (const [path, body, method] of [
        [issues + '/' + draft.id, { remarks: 'Late edit' }, 'PATCH'],
        [issues + '/' + draft.id + '/submit', { workflowCode: flows.issue }, 'POST'],
        [corrections + '/sources/MATERIAL_ISSUE/' + posted + '/requests', correction(), 'POST'],
        ['/inventory/stock-counts/' + counted.id + '/submit', { expectedVersion: counted.version }, 'POST'],
        [custodyPath + '/' + lent.id + '/return', { returnedOn: day, conditionIn: 'Good' }, 'POST'],
        ['/documents/projects/' + site.id + '/targets/MATERIAL_REQUEST/' + sheet.id, evidence('late'), 'POST'],
        [issues + '/' + draft.id, undefined, 'GET'],
        ['/inventory/material-requests/' + sheet.id, undefined, 'GET'],
      ] as [string, unknown, string][]) {
        const result = await send(cover, path, body, method);
        assert.ok([403, 404].includes(result.status), method + ' ' + path + ' ' + result.status + ' ' + JSON.stringify(result.body));
      }
      assert.equal(await footprint(site.id), before);
      assert.equal(await balance(site.id), stock);
      assert.equal(await db.movementCorrectionRequest.count({ where: { sourceId: posted } }), 0);
      await call(cover, issues, 201, issue(home.id, homeStore.id, '1.0000'));
    });
  } finally {
    await app.close();
    await db.$disconnect();
    if (oldStorage === undefined) delete process.env.STORAGE_ROOT; else process.env.STORAGE_ROOT = oldStorage;
    await rm(storage, { recursive: true, force: true });
  }
});
