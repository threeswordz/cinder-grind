import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import test from 'node:test';
const hook=registerHooks({resolve:(specifier,context,next)=>next(/^\.\/payroll-[a-z]+$/.test(specifier)?specifier+'.ts':specifier,context)});
const {known,languages,say}=await import('../payroll/payroll-words.ts'),policy=await import('../payroll/payroll-policy.ts'),compare=await import('../payroll/payroll-compare.ts');
hook.deregister();
const source=name=>readFileSync(new URL('../payroll/'+name,import.meta.url),'utf8'),screens=['PayrollWorkspace.tsx','PayrollCompare.tsx','PayrollMonth.tsx'];
test('every payroll text has a Thai and a Chinese version with the same values in it',()=>{
 const used=new Set();
 for(const name of [...screens,'payroll-policy.ts'])for(const m of source(name).matchAll(/(?<![\w.])t\((?:[^'"()]*\? )?(?:'([^']+)'|"([^"]+)")(?: : (?:[^'"()]*\? )?'([^']+)')?(?: : '([^']+)')?/g))for(const text of m.slice(1))if(text)used.add(text);
 for(const list of screens.flatMap(name=>[...source(name).matchAll(/\[\['[a-zA-Z]+', ["'].*?\]\]/g)]))for(const m of list[0].matchAll(/\['[a-zA-Z]+', '([^']+)'\]/g))used.add(m[1]);
 for(const labels of [policy.stateLabel,policy.paymentLabel,policy.rateState,policy.timeLabel,policy.componentLabel,policy.lineLabel,policy.problemLabel,policy.actionLabel,policy.leaveLabel,compare.compareLabel,compare.halfText,compare.stateText,compare.problemText])for(const text of Object.values(labels))used.add(text);
 assert.ok(used.size>200,String(used.size));
 const values=text=>(text.match(/\{\d\}/g)??[]).sort().join();
 for(const language of ['th','zh-TW']){assert.deepEqual([...used].filter(text=>!known(language,text)),[]);for(const text of used)assert.equal(values(say(language)(text,'{0}','{1}','{2}')),values(text),language+': '+text);}
});
test('no English text is left outside the wording list',()=>{
 for(const name of screens){const text=source(name);assert.deepEqual([...text.matchAll(/>\s*([A-Z][a-z]+[^<>{}=;]*)<\//g)].map(m=>m[1]),[],name);assert.deepEqual([...text.matchAll(/(?<![\w-])(?:label|helperText|aria-label)="([^"]+)"/g)].map(m=>m[1]),[],name);}
});
test('values are filled in, and a file heading means the same column in every language',()=>{
 assert.equal(say('en')('{0} to {1}','a','b'),'a to b');assert.equal(say('th')('Transferred {0} on {1}','10','X'),'โอน 10 วันที่ X');assert.equal(say('th')('T1 · Site'),'T1 · Site');
 const seen=new Map();for(const text of [...Object.values(compare.compareLabel),'Employee code','Name','Pay round','Reason for difference'])for(const [language] of languages){const label=say(language)(text).normalize('NFKC').toLowerCase();assert.ok((seen.get(label)??text)===text,label);seen.set(label,text);}
});
test('a blank file in Thai or Chinese can be filled in and read on any screen',()=>{
 const runs=[{half:'SECOND',employees:[{employeeCode:'T1',employeeName:'สมชาย',problems:[],result:{net:'9.00',lines:[{code:'ABSENT',amount:'-1.00'}],company:{sso:'0',fund:'0'}}}]}];
 for(const language of ['th','zh-TW']){const [head,row]=compare.compareTemplate(runs,language).split('\r\n'),half='"'+say(language)('Second half')+'"',{rows,problems}=compare.readFile(head+'\r\n'+row.replace(half+',""',half+',"9.00"'));assert.deepEqual(problems,[]);assert.equal(compare.compareMonth(runs,rows).rows[0].state,'SAME');}
});
