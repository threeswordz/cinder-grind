// Exact DEC-049 source contract, not production payroll admission.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {admittedBusinessChanges,stripBusinessSchema} from './business-functions-release-contract.mjs';
import {admittedGlOperationalChanges} from './gl-operational-release-contract.mjs';
import {admittedProjectAccessChanges} from './project-access-release-contract.mjs';
import {admittedSiteChangeMigrations} from './site-change-release-contract.mjs';
export const allowancePredecessor='1e2d03519020226aa3b28cc56ede1545df47f36a';
export const allowancePredecessorSchema='aa49c4c724d47cddab37a8dd70085cfaee0febca';
export const allowanceCandidateSchema='d92338bb0ed25f522799d782836b59947faa6e77';
export const allowanceMigration='20261217220000_hr_monthly_allowance_source';
export const allowanceMigrationBlob='35cbec6bcd7e96734ddbd79c8ea8bbb5e6d5e1b7';
const migrationPath='apps/api/prisma/migrations/'+allowanceMigration+'/migration.sql';
const blob=input=>{const bytes=Buffer.from(input);return createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');};
// Removes the separately pinned later business function layer first.
export function stripHrAllowanceSchema(candidate){
 const schema=stripBusinessSchema(candidate).text;
 if(!/HrPayrollAllowanceSource|hr_payroll_allowance_sources|hrPayrollAllowanceSources?/.test(schema))return {text:schema,present:false};
 assert.equal(blob(schema),allowanceCandidateSchema,'Unknown or partial HR allowance schema');
 const text=schema.replace(/^\/\/ DEC-049 bounded source custody; no payroll runtime grant or payment\.\nmodel HrPayrollAllowanceSource \{[\s\S]*?^\}\n\n/m,'')
 .replace(/^  hrPayrollAllowanceSources? HrPayrollAllowanceSource(?:\[\]|\?)(?: @relation\("HrAllowanceMaker"\))?\n/gm,'');
 assert.equal(blob(text),allowancePredecessorSchema,'Predecessor schema bytes changed');
 return {text,present:true};
}
export function classifyHrAllowanceUpgrade(previous,candidate){
 assert.equal(blob(previous),allowancePredecessorSchema,'Exact integrated predecessor required');
 const next=stripHrAllowanceSchema(candidate);
 assert.equal(next.present,true,'Exact HR allowance schema addition required');
 assert.equal(next.text,previous);
 return 'migration-aware-hr-allowance-schema';
}
export function verifyAllowanceMigration(sql){
 assert.equal(blob(sql),allowanceMigrationBlob,'Unknown HR allowance migration bytes');
 return createHash('sha256').update(sql).digest('hex');
}
export function verifyAllowanceCandidateSource(){
 const git=(...a)=>execFileSync('git',a,{encoding:'utf8'}).trimEnd();
 const path='apps/api/prisma/schema.prisma';
 const previous=execFileSync('git',['show',allowancePredecessor+':'+path]);
 assert.equal(classifyHrAllowanceUpgrade(previous.toString('utf8'),readFileSync(path,'utf8')),'migration-aware-hr-allowance-schema');
 const changes=git('diff','--no-renames','--name-status',allowancePredecessor,'HEAD','--','apps/api/prisma/migrations').split('\n');
 assert.deepEqual(changes.sort(),['A\t'+migrationPath,...admittedGlOperationalChanges(changes),...admittedBusinessChanges(changes),...admittedProjectAccessChanges(changes),...admittedSiteChangeMigrations(changes)].sort(),'Only the exact forward HR, operational GL and business function and Project access and Site change migrations may be added');
 assert.equal(git('hash-object',migrationPath),allowanceMigrationBlob);
 return verifyAllowanceMigration(readFileSync(migrationPath));
}

export function verifyAllowanceMigrationSource(names,expectedNew,read=readFileSync){
 const selected=names.filter(n=>n===allowanceMigration);
 assert.equal(selected.length,expectedNew?1:0,'Missing, duplicate or unexpected HR allowance migration');
 if(expectedNew)verifyAllowanceMigration(read(migrationPath));
}
export function assertAllowanceRehearsalEvidence(evidence,expectedTree,requiresLayer){
 const selected=evidence.migrationNames?.filter(n=>n===allowanceMigration)??[];
 assert.equal(selected.length,requiresLayer?1:0,'Unexpected or missing allowance rehearsal migration');
 if(!requiresLayer){assert.equal(evidence.hrAllowance,undefined,'Unexpected allowance receipt');return;}
 assert.match(expectedTree,/^[a-f0-9]{40}$/);
 assert.deepEqual(evidence.hrAllowance,{releaseTree:expectedTree,migrationBlob:allowanceMigrationBlob,historicalPreservation:'PASS',rollbackAbsence:'PASS'},'Exact HR allowance historical/rollback receipt required');
}
