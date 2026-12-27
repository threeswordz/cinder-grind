import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

import { dueLabel, pageCount } from '../equipment/tools-out.ts';

test('a tool says how late it is, or when it is due', () => {
  const today = '2026-12-26';
  assert.equal(dueLabel({ dueOn: '2026-12-25T00:00:00.000Z', daysOverdue: 1 }, today), '1 day late');
  assert.equal(dueLabel({ dueOn: '2026-11-26T00:00:00.000Z', daysOverdue: 30 }, today), '30 days late');
  assert.equal(dueLabel({ dueOn: '2026-12-26T00:00:00.000Z', daysOverdue: 0 }, today), 'Due today');
  assert.equal(dueLabel({ dueOn: '2026-12-27T00:00:00.000Z', daysOverdue: 0 }, today), 'Due 2026-12-27');
});

test('the last page is reachable and an empty list still has one page', () => {
  assert.deepEqual([0, 1, 50, 51, 100, 101].map((n) => pageCount(n, 50)), [1, 1, 1, 2, 2, 3]);
});

test('a loan opens and can be returned with custody rights alone, on any site', async () => {
  const vite = await createServer({ root: process.cwd(), server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'silent' });
  try {
    const { ToolCustody } = await vite.ssrLoadModule('/src/equipment/EquipmentCustodyPanel.tsx');
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    const loan = { id: 'l', equipmentId: 'e', projectId: 'p205', equipmentCode: 'CG00001', equipmentName: 'Drill' };
    client.setQueryData(['equipment-custody', 'projects'], { data: Array.from({ length: 205 }, (_, i) => ({ id: 'p' + (i + 1), projectCode: 'P' + (i + 1), projectName: 'Site' })) });
    client.setQueryData(['equipment-custody', 'loans', 'p205', 'e'], { data: [{ id: 'l', borrowerName: 'Somchai', siteLabel: 'Block A', issuedOn: '2026-12-01', dueOn: '2026-12-02', conditionOut: 'Good', returnedOn: null, conditionIn: null }] });
    const show = (props) => renderToStaticMarkup(React.createElement(QueryClientProvider, { client }, React.createElement(ToolCustody, { loan, selectedId: null, ...props })));
    const both = ['equipment.custody.view', 'equipment.custody.manage'], html = show({ permissions: both });
    for (const text of ['CG00001 · Drill', 'Somchai', 'Record Return']) assert.ok(html.includes(text), text);
    assert.ok(!show({ permissions: both.slice(0, 1) }).includes('Record Return'));
    assert.equal(show({ permissions: ['equipment.equipment.view'] }), ''); assert.equal(show({ loan: null, permissions: both }), '');
  } finally { await vite.close(); }
  const panel = readFileSync(new URL('../equipment/EquipmentPanel.tsx', import.meta.url), 'utf8');
  assert.ok(panel.includes('setOpenedLoan(loan);') && panel.includes('<ToolCustody loan={openedLoan} selectedId={selected?.id ?? null}'));
});
