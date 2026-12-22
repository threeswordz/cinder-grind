import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepareReviewedJournalDraftCommands as prepare,assertReviewedAssetPostingDates} from './reviewed-journal-draft-command.ts';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const target=(period,rule,draft,version=0)=>({periodId:id(period),ruleId:id(rule),draftId:id(draft),expectedVersion:version,fixturePostingDate:'2026-12-18'});
const pair=(p,r,amount,project=null)=>[
 {periodId:id(p),ruleId:id(r),accountId:id(7),projectId:project,side:'DEBIT',amountTHB:amount},
 {periodId:id(p),ruleId:id(r),accountId:id(8),projectId:null,side:'CREDIT',amountTHB:amount},
];
const a=target(1,2,3),b=target(4,2,5),lines=[...pair(1,2,'12.00'),...pair(4,2,'88')],pin='a'.repeat(64);
const asset=(l=lines,t=[a,b],p=pin)=>prepare('ASSET',id(11),id(12),p,'REGISTER',l,t);
test('complete multi-period asset drafts, normalized exact amount and stable replay order',()=>{
 const x=asset();assert.equal(x.commands.length,2);assert.deepEqual(asset(lines.toReversed(),[b,a]),x);
 assert.equal(x.commands[1].command.lines[0].amount,'88.00');
 assert.match(x.commandPin,/^[0-9a-f]{64}$/);
 const changed=asset(lines,[{...a,expectedVersion:1,draftId:id(10),previous:{draftId:a.draftId,commandPin:x.commandPin}},b],'b'.repeat(64));
 assert.notEqual(changed.commandPin,x.commandPin);
 assert.equal(changed.commands[0].command.sourceEventKey,x.commands[0].command.sourceEventKey);
});
test('partial membership, repeated partition, draft ID collision and cross-period imbalance deny',()=>{
 for(const t of [[a],[a,a],[a,{...b,draftId:a.draftId}]])assert.throws(()=>asset(lines,t),/HOLD/);
 assert.throws(()=>asset([lines[0],{...lines[1],amountTHB:'12.01'},...lines.slice(2)]),/HOLD/);
 assert.throws(()=>asset(lines,[{...a,fixturePostingDate:'2026-02-30'},b]),/HOLD/);
});
test('payroll project and company balancing credit persist as distinct exact line facts',()=>{
 const l=pair(1,2,'120.01',id(9));
 const x=prepare('PAYROLL',id(11),id(12),pin,'2026-12-01',l,[a]);
 assert.equal(x.commands[0].command.lines.find(r=>r.side==='DEBIT').projectId,id(9));
 assert.equal(x.commands[0].command.lines.find(r=>r.side==='CREDIT').projectId,null);
 assert.notEqual(x.commands[0].command.sourceEventKey,prepare('PAYROLL',id(11),id(12),pin,'2026-12-16',l,[a]).commands[0].command.sourceEventKey);
 assert.notEqual(x.commandPin,prepare('PAYROLL',id(11),id(13),pin,'2026-12-01',l,[a]).commandPin);
 const remapped=prepare('PAYROLL',id(11),id(12),pin,'2026-12-01',pair(4,6,'120.01',id(9)),[target(4,6,21)]);
 assert.equal(remapped.commands[0].command.sourceEventKey,x.commands[0].command.sourceEventKey,'a changed rule/GL period cannot create a second payroll source');
 assert.notEqual(remapped.commandPin,x.commandPin);
 assert.throws(()=>prepare('PAYROLL',id(11),id(12),pin,'2026-12-01',lines,[a,b]),/HOLD/);
 for(const amount of ['0','1.001','NaN','-1','92233720368547758.08'])assert.throws(()=>prepare('PAYROLL',id(11),id(12),pin,'2026-12-01',pair(1,2,amount),[a]),/HOLD/);
});

test('asset save binds synthetic date to each reviewed canonical period, not just arbitrary in-period date',()=>{
 const periods=[{id:a.periodId,startDate:a.fixturePostingDate},{id:b.periodId,startDate:b.fixturePostingDate}];
 assert.doesNotThrow(()=>assertReviewedAssetPostingDates(periods,[b,a]));
 for(const targets of [[a],[a,{...b,fixturePostingDate:'2026-12-19'}],[a,{...b,periodId:id(99)}]])
  assert.throws(()=>assertReviewedAssetPostingDates(periods,targets),/HOLD/);
 assert.throws(()=>assertReviewedAssetPostingDates([periods[0],periods[0]],[a,b]),/HOLD/);
});

test('asset source is stable across reviewed remapping and split rule partitions hold',()=>{
 const x=asset();
 const remap=asset([...pair(1,6,'12.00'),...pair(4,2,'88')],[target(1,6,22),b]);
 assert.equal(remap.commands[0].command.sourceEventKey,x.commands[0].command.sourceEventKey);
 assert.throws(()=>asset([...lines,...pair(1,6,'12.00')],[a,b,target(1,6,22)]),/HOLD/);
});
test('reviewed replacement requires the exact predecessor ID and command pin',()=>{
 const v=asset(),replacement={...a,draftId:id(21),expectedVersion:1};
 for(const previous of [undefined,{draftId:a.draftId,commandPin:'bad'},{draftId:replacement.draftId,commandPin:v.commandPin}])
  assert.throws(()=>asset(lines,[{...replacement,previous},b]),/HOLD/);
 const next=asset(lines,[{...replacement,previous:{draftId:a.draftId,commandPin:v.commandPin}},b]);
 const other=asset(lines,[{...replacement,previous:{draftId:a.draftId,commandPin:pin}},b]);
 assert.notEqual(next.commandPin,other.commandPin);
 assert.equal(next.commands[0].command.sourceEventKey,v.commands[0].command.sourceEventKey);
});

test('one reviewed asset series cannot consume a predecessor twice or reference another proposed member',()=>{
 const x={...a,expectedVersion:1,previous:{draftId:id(100),commandPin:pin}};
 const y={...b,expectedVersion:1,previous:{draftId:id(101),commandPin:pin}};
 assert.doesNotThrow(()=>asset(lines,[x,y]));
 for(const t of [[x,{...y,previous:x.previous}],[{...x,previous:{draftId:b.draftId,commandPin:pin}},b],
   [x,,y],[x,null]])assert.throws(()=>asset(lines,t),/HOLD/);
});
