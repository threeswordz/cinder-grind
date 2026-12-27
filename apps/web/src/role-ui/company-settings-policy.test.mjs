import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {
  companyCommand, companyDraft, companyDraftDirty, companyIdentityError, companyReceiptMatches,
  reconcileCompanyDraft, sameCompanySource,
} from '../admin/company-settings-policy.ts';

const source = {id:'company-a', companyCode:'TCJ-SYNTHETIC', companyName:'Synthetic company',
  baseCurrencyCode:'USD', isActive:true};

test('only verified current idle sources can dispatch identity commands', () => {
  const draft = {...companyDraft(source), companyName:'  Synthetic revised  '};
  assert.equal(companyCommand('identity',source,draft,false,false),null);
  assert.equal(companyCommand('identity',source,draft,true,true),null);
  assert.equal(companyCommand('identity',undefined,draft,true,false),null);
  assert.equal(companyCommand('identity',source,null,true,false),null);
  assert.deepEqual(companyCommand('identity',source,draft,true,false),{
    kind:'identity',companyId:source.id,patch:{companyName:'Synthetic revised'},
  });
  assert.equal(companyCommand('identity',source,companyDraft(source),true,false),null);
});

test('dirty same-company refresh retains input and blocks stale submit until explicit reset', () => {
  const draft = {...companyDraft(source),companyCode:'LOCAL-EDIT'};
  assert.ok(companyDraftDirty(draft));
  assert.deepEqual(reconcileCompanyDraft(draft,{...source}),draft);
  const changed = {...source,companyName:'Remote change'};
  const retained = reconcileCompanyDraft(draft,changed);
  assert.deepEqual(retained,draft);
  assert.equal(sameCompanySource(retained.base,changed),false);
  assert.equal(companyCommand('identity',changed,retained,true,false),null);
  assert.equal(companyCommand('currency',changed,retained,true,false),null);
  assert.deepEqual(reconcileCompanyDraft(companyDraft(source),changed),companyDraft(changed));
});

test('different company discards old draft and forbids its command', () => {
  const draft = {...companyDraft(source),companyName:'Pending edit'};
  const other = {...source,id:'company-b'};
  assert.equal(companyCommand('identity',other,draft,true,false),null);
  assert.deepEqual(reconcileCompanyDraft(draft,other),companyDraft(other));
});

test('standalone THB action never carries identity fields and refuses dirty draft', () => {
  const draft=companyDraft(source);
  const command=companyCommand('currency',source,draft,true,false);
  assert.deepEqual(command,{kind:'currency',companyId:source.id,patch:{baseCurrencyCode:'THB'}});
  assert.equal(companyCommand('currency',source,{...draft,companyName:'Unsaved'},true,false),null);
  const thb={...source,baseCurrencyCode:'THB'};
  assert.equal(companyCommand('currency',thb,companyDraft(thb),true,false),null);
  assert.equal(companyReceiptMatches(command,{...source,baseCurrencyCode:'THB'}),true);
  assert.equal(companyReceiptMatches(command,source),false);
  assert.equal(companyReceiptMatches(command,{...source,id:'different',baseCurrencyCode:'THB'}),false);
});

test('identity validation mirrors existing API limits, trims and never sends currency', () => {
  const draft=companyDraft(source);
  for(const companyCode of ['','a b','-a','A'.repeat(51)]) {
    const invalid={...draft,companyCode};
    assert.ok(companyIdentityError(invalid));
    assert.equal(companyCommand('identity',source,invalid,true,false),null);
  }
  for(const companyName of [' ','A'.repeat(201)]) {
    assert.ok(companyIdentityError({...draft,companyName}));
  }
  const edited={...draft,companyCode:'  UPDATE-1  ',companyName:'  Synthetic New  '};
  const command=companyCommand('identity',source,edited,true,false);
  assert.deepEqual(command.patch,{companyCode:'UPDATE-1',companyName:'Synthetic New'});
  assert.equal(companyReceiptMatches(command,{...source,...command.patch}),true);
  assert.equal(companyReceiptMatches(command,{...source,companyCode:'UPDATE-1'}),false);
});

test('panel dispatches only captured command patches and gates on verified source', () => {
  const source=readFileSync(new URL('../admin/CompanyPanel.tsx',import.meta.url),'utf8');
  assert.match(source,/query\.isSuccess && query\.isFetchedAfterMount && !query\.isFetching/);
  assert.match(source,/reconcileCompanyDraft\(previous, source\)/);
  assert.match(source,/adminApi\.updateCompany\(command\.patch\)/);
  assert.match(source,/companyReceiptMatches\(command, response\.data\)/);
  assert.match(source,/companyCommand\(kind, source, draft, verified, pending \|\| locked\.current\)/);
  assert.match(source,/onClick=\{\(\) => run\('currency'\)\}/);
  assert.match(source,/disabled=\{!identity\}/);
});
