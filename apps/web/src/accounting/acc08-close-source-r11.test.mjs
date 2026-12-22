import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcileCloseSources as check} from './acc08-close-source.ts';
const master=()=>({periods:[{id:'P',companyId:'C',startDate:'2026-12-01T00:00:00.000Z',endDate:'2026-12-31T00:00:00.000Z'}],accounts:[{id:'A',companyId:'C',code:'SYN-CASH',name:'Cash',accountType:'ASSET'}]});
const report=()=>({balance:{periodId:'P',startDate:'2026-12-01',endDate:'2026-12-31',journalCount:1,rows:[{accountId:'A',accountCode:'SYN-CASH',accountName:'Cash',accountType:'ASSET'}]},drafts:[{id:'D',sourceEventKey:'E',version:1,postingDate:'2026-12-04',journal:{id:'J'}}],journals:[{id:'J',sourceEventKey:'E',postingDate:'2026-12-04',draftRevisionId:'D'}]});
const run=(r=report(),m=master())=>check('C','P',m,r);
test('current period dates, sealed list, account labels and retained draft lineage tie out',()=>{assert.equal(run(),true);const r=report();r.drafts.push({id:'OTHER',sourceEventKey:'X',version:1,postingDate:'2026-12-04',journal:{id:'UNSEALED'}});assert.equal(run(r),true);});
test('equal amounts and counts cannot hide wrong account label, account identity or period dates',()=>{for(const mutate of [r=>r.balance.rows[0].accountCode='OTHER',r=>r.balance.rows[0].accountName='Other',r=>r.balance.rows[0].accountType='LIABILITY',r=>r.balance.rows[0].accountId='X',r=>r.balance.startDate='2026-12-02',r=>r.balance.periodId='Q',r=>r.balance.journalCount=2]){const r=report();mutate(r);assert.equal(run(r),false);}const m=master();m.accounts[0].companyId='X';assert.equal(run(report(),m),false);});
test('sealed draft-derived journal requires the exact selected-period source and date; direct journals remain supported',()=>{for(const mutate of [r=>r.journals[0].draftRevisionId='X',r=>r.drafts[0].journal.id='X',r=>r.journals[0].sourceEventKey='OTHER',r=>r.journals[0].postingDate='2026-12-05',r=>r.drafts[0].postingDate='2027-01-01']){const r=report();mutate(r);assert.equal(run(r),false);}const r=report();r.journals[0].draftRevisionId=null;r.drafts=[];assert.equal(run(r),true);});
test('duplicate sealed identities, duplicate draft versions or missing source hold',()=>{const r=report();r.journals.push({...r.journals[0]});r.balance.journalCount=2;assert.equal(run(r),false);const d=report();d.drafts.push({...d.drafts[0],id:'D2'});assert.equal(run(d),false);assert.equal(check('C','P',undefined,report()),false);assert.equal(check('C','P',master(),undefined),false);});
test('one journal cannot be claimed by multiple draft revisions, sealed or unsealed',()=>{
 const sealed=report();sealed.drafts.push({id:'D2',sourceEventKey:'E2',version:1,postingDate:'2026-12-04',journal:{id:'J'}});
 assert.equal(run(sealed),false);
 const unsealed=report();unsealed.drafts.push({id:'D2',sourceEventKey:'E2',version:1,postingDate:'2026-12-04',journal:{id:'UNSEALED'}},{id:'D3',sourceEventKey:'E3',version:1,postingDate:'2026-12-04',journal:{id:'UNSEALED'}});
 assert.equal(run(unsealed),false);
});
test('a sealed direct journal cannot simultaneously have a draft link; unsealed distinct and null journal links remain valid',()=>{
 const conflicting=report();conflicting.journals[0].draftRevisionId=null;assert.equal(run(conflicting),false);
 const valid=report();valid.drafts.push({id:'D2',sourceEventKey:'E2',version:1,postingDate:'2026-12-04',journal:{id:'UNSEALED'}},{id:'D3',sourceEventKey:'E3',version:1,postingDate:'2026-12-04',journal:null});assert.equal(run(valid),true);
 const malformed=report();malformed.drafts[0].journal={id:''};assert.equal(run(malformed),false);
});
