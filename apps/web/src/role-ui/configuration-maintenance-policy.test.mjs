import assert from 'node:assert/strict';
import test from 'node:test';
import {
  executeSettingWrite, executeStatusWrite, newStatusDraft, nextStatusOrder,
  planSetting, planStatus, sameSetting, settingJson, settingValue, statusDraft,
  visibleSettings, visibleStatuses,
} from '../admin/configuration-maintenance-policy.ts';

const a = { id: 'a', entityType: 'PROJECT', statusCode: 'ACTIVE', statusLabel: 'Active', sortOrder: 10, isActive: true };
const b = { id: 'b', entityType: 'PROJECT', statusCode: 'CLOSED', statusLabel: 'Closed', sortOrder: 30, isActive: false };
const c = { id: 'c', entityType: 'ACTIVITY', statusCode: 'DONE', statusLabel: 'Done', sortOrder: 200, isActive: true };
const statuses = [c, b, a];
const statusCreate = (draft = {}) => ({ kind: 'create', draft: { ...newStatusDraft(), statusCode: 'HOLD', statusLabel: 'On hold', ...draft } });
const statusEdit = (draft = {}, before = a) => ({ kind: 'edit', before, draft: { ...statusDraft(before), ...draft } });
const setting = { id: 's1', settingKey: 'ui.default_page_size', settingValue: { count: 25, columns: ['name', 'code'] } };
const other = { id: 's2', settingKey: 'ui.locale', settingValue: 'th' };
const settings = [setting, other];
const createSetting = (key, json) => ({ kind: 'create', key, json });
const editSetting = (json, before = setting) => ({ kind: 'edit', before, json });

test('status create allocates next order for its own entity including inactive rows', () => {
  assert.equal(nextStatusOrder(statuses, 'PROJECT'), 31);
  assert.equal(nextStatusOrder(statuses, 'NEW'), 1);
  assert.deepEqual(planStatus(statusCreate(), statuses), { kind: 'create', body: {
    entityType: 'PROJECT', statusCode: 'HOLD', statusLabel: 'On hold', sortOrder: 31,
  } });
});
test('status create allows explicit bounded signed order and normalized text', () => {
  assert.deepEqual(planStatus(statusCreate({ entityType: ' PROJECT ', statusCode: ' NEW ', statusLabel: ' New status ', sortOrder: '-20' }), statuses).body,
    { entityType: 'PROJECT', statusCode: 'NEW', statusLabel: 'New status', sortOrder: -20 });
});
test('status create blocks duplicate within entity, but not across entities', () => {
  assert.throws(() => planStatus(statusCreate({ statusCode: 'ACTIVE' }), statuses), /already exist/);
  assert.equal(planStatus(statusCreate({ entityType: 'ACTIVITY', statusCode: 'ACTIVE' }), statuses).body.sortOrder, 201);
});
test('status create validation mirrors existing controller and prevents silent coercion', () => {
  for (const draft of [{ statusCode: '' }, { statusCode: 'A / B' }, { statusCode: 'A'.repeat(81) },
    { entityType: 'X'.repeat(101) }, { statusLabel: ' ' }, { statusLabel: 'A'.repeat(151) },
    { sortOrder: '1e2' }, { sortOrder: '1.2' }, { sortOrder: '0x10' }, { sortOrder: '1000001' },
    { isActive: false }]) assert.throws(() => planStatus(statusCreate(draft), statuses));
  assert.throws(() => nextStatusOrder([{ ...a, sortOrder: 1000000 }], 'PROJECT'), /explicitly/);
});
test('status edit writes only changed editable fields, supports deactivation and reactivation', () => {
  assert.deepEqual(planStatus(statusEdit({ statusLabel: 'In progress', sortOrder: '15', isActive: false }), statuses),
    { kind: 'edit', id: 'a', body: { statusLabel: 'In progress', sortOrder: 15, isActive: false } });
  assert.deepEqual(planStatus(statusEdit({ isActive: true }, b), statuses).body, { isActive: true });
});
test('status rejects changed code, no-op, missing and stale definition', () => {
  assert.throws(() => planStatus(statusEdit({ statusCode: 'OTHER' }), statuses), /cannot be changed/);
  assert.throws(() => planStatus(statusEdit(), statuses), /No status changes/);
  assert.throws(() => planStatus(statusEdit({ sortOrder: '11' }), [b,c]), /Reload/);
  assert.throws(() => planStatus(statusEdit({ sortOrder: '11' }), [{ ...a, isActive: false },b,c]), /Reload/);
});
test('status list filters by entity, active and search; retains entity sort order', () => {
  assert.deepEqual(visibleStatuses(statuses, 'PROJECT', 'all', '').map(x => x.id), ['a','b']);
  assert.deepEqual(visibleStatuses(statuses, '', 'inactive', ' closed ').map(x => x.id), ['b']);
  assert.deepEqual(visibleStatuses(statuses, 'ACTIVITY', 'active', 'DONE').map(x => x.id), ['c']);
  assert.deepEqual(statuses.map(x => x.id), ['c','b','a']);
});
test('status executor reads fresh list then creates or edits with exact request body', async () => {
  const calls = [];
  const api = {
    statuses: async () => { calls.push('GET'); return { data: statuses }; },
    createStatus: async body => { calls.push(['POST', body]); return { data: body }; },
    updateStatus: async (id,body) => { calls.push(['PATCH',id,body]); return { data: body }; },
  };
  await executeStatusWrite(statusCreate(), api);
  await executeStatusWrite(statusEdit({ statusLabel: 'Working' }), api);
  assert.deepEqual(calls, ['GET', ['POST', { entityType:'PROJECT',statusCode:'HOLD',statusLabel:'On hold',sortOrder:31 }], 'GET', ['PATCH','a',{statusLabel:'Working'}]]);
});
test('status executor rejects fresh duplicate, stale edit and read error without write', async () => {
  let writes = 0;
  const api = { statuses: async () => ({ data: [...statuses, { ...a, id:'new', statusCode:'HOLD' }] }),
    createStatus: async () => { writes++; }, updateStatus: async () => { writes++; } };
  await assert.rejects(executeStatusWrite(statusCreate(),api), /already exist/);
  await assert.rejects(executeStatusWrite(statusEdit({statusLabel:'Working'}), {...api,statuses:async()=>({data:[b,c]})}), /Reload/);
  await assert.rejects(executeStatusWrite(statusCreate(), {...api,statuses:async()=>{throw Error('offline');}}), /offline/);
  assert.equal(writes,0);
});
test('setting JSON keeps primitive, object, array and nested null types; rejects top-level null', () => {
  for(const [raw,expected] of [['false',false],['0',0],['"th"','th'],['[1,null]',[1,null]],['{"items":[true,0]}',{items:[true,0]}]]) assert.deepEqual(settingValue(raw), expected);
  for(const raw of ['null','undefined','{oops}','1e309','[1e309]']) assert.throws(()=>settingValue(raw));
  assert.deepEqual(JSON.parse(settingJson(setting.settingValue)), setting.settingValue);
});
test('settings block invalid/secret keys, nested secret fields and oversized JSON', () => {
  for(const k of ['UI.x','a b','ui.api_key','ui.secret','ui.private-key','ui.'.padEnd(151,'x')]) assert.throws(()=>planSetting(createSetting(k,'true'), settings));
  for(const json of ['{"nested":[{"password":"x"}]}','{"apiKey":"x"}','{"credential":"x"}',JSON.stringify('x'.repeat(16384))]) assert.throws(()=>settingValue(json));
  assert.equal(settingValue(JSON.stringify('x'.repeat(16382))).length,16382);
});
test('settings distinguishes create from edit; existing setting cannot be blindly upserted', () => {
  assert.throws(()=>planSetting(createSetting(setting.settingKey,'false'),settings), /already exists/);
  assert.deepEqual(planSetting(createSetting('ui.new_option','[1,2]'),settings),{key:'ui.new_option',value:[1,2]});
  assert.deepEqual(planSetting(editSetting('{"count":30,"columns":["name"]}'),settings),{key:setting.settingKey,value:{count:30,columns:['name']}});
});
test('setting semantic equality tolerates JSONB reorder but distinguishes arrays and identifiers', () => {
  const reordered = {...setting,settingValue:{columns:['name','code'],count:25}};
  assert.equal(sameSetting(setting,reordered),true);
  assert.throws(()=>planSetting(editSetting('{"columns":["name","code"],"count":25}'),[reordered,other]), /No setting changes/);
  assert.equal(sameSetting(setting,{...reordered,id:'other'}),false);
  assert.equal(sameSetting(setting,{...reordered,settingValue:{columns:['code','name'],count:25}}),false);
});
test('setting detects fresh change, deleted or replaced settings', () => {
  for(const rows of [[{...setting,settingValue:{count:26}},other],[other],[{...setting,id:'new'},other]])
    assert.throws(()=>planSetting(editSetting('30'),rows),/Reload/);
});
test('setting executor reads immediately before PUT and preserves intended JSON type', async () => {
  const calls = [];
  const api = {
    systemSettings: async()=>{calls.push('GET');return {data:settings};},
    setSystemSetting: async(key,value)=>{calls.push(['PUT',key,value]);return {data:{key,value}};},
  };
  await executeSettingWrite(createSetting('ui.flag','false'),api);
  await executeSettingWrite(editSetting('{"count":40}'),api);
  assert.deepEqual(calls,['GET',['PUT','ui.flag',false],'GET',['PUT',setting.settingKey,{count:40}]]);
});
test('setting executor never hits PUT when fresh read fails, collision or stale edit', async () => {
  let writes = 0;
  const api = {systemSettings:async()=>({data:settings}),setSystemSetting:async()=>{writes++;}};
  await assert.rejects(executeSettingWrite(createSetting(other.settingKey,'true'),api),/already exists/);
  await assert.rejects(executeSettingWrite(editSetting('0'),{...api,systemSettings:async()=>({data:[other]})}),/Reload/);
  await assert.rejects(executeSettingWrite(editSetting('0'),{...api,systemSettings:async()=>{throw Error('denied');}}),/denied/);
  assert.equal(writes,0);
});
test('settings filter on literal key, deterministic sort, no input mutation', () => {
  assert.deepEqual(visibleSettings(settings,'LOCALE').map(x=>x.id),['s2']);
  assert.deepEqual(visibleSettings([other,setting],'ui.').map(x=>x.id),['s1','s2']);
  assert.deepEqual(visibleSettings(settings,'missing'),[]);
});
