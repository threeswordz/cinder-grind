// Exact additive finance, payroll and leave layer (#469): twenty-three forward
// migrations, 48 new tables, two owner-defined cutoff functions (F3-2), no change to an existing column and no role grant.
// Source and historical proof only; it authorizes no access or Production use.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,readdirSync} from 'node:fs';
export const businessPredecessor='7d806a2c7cf94810f0e588fcac601680cdff7a39';
export const businessPriorSchemaBlob='d92338bb0ed25f522799d782836b59947faa6e77';
export const businessSchemaBlob='75ab1b575a8926dfa3199afa783b663e78ce5bef';
export const businessMigrationPins=Object.freeze({
 '20261226010000_payment_cheque_lifecycle':'be0e18491896a1f22fc0391a162b5858981e43fa',
 '20261226020000_petty_cash_funds':'19474c47b2558d920ba8a5e447e4e10c2b925e72',
 '20261226030000_supplier_advances':'db7bb45647a5c4b16eb58381ba178d644239c011',
 '20261226040000_bank_reconciliation':'f1bcb89fb97987b5c0294ae0224cab18b3acf9b5',
 '20261226050000_hr_payroll':'31652e70f942cbe629a732125e526bad3be43462',
 '20261226060000_reimbursements_and_payment_plans':'b4f59c79c286b55549a4491d404233b16e943536',
 '20261226070000_hr_request_permissions':'ab54e399e70e17b4bcbde94e0c45d84c3b91cc40',
 '20261226080000_bank_reimbursement_matches':'ae19778c41e20bb0bad72da6eea7e343474091e2',
 '20261226090000_petty_cash_returns_and_handover':'222ab3278917394107ea8ac46a49b8143208fa83',
 '20261226100000_certificate_plans_and_manager_leave':'9de0f726c999e8bcb751e24a0f70006aa39dcce3',
 '20261226110000_bank_matches_and_payroll_lock':'dc2355b8d19f5e8cd7ab3e3d96e9db2ace3d5284',
 '20261226120000_ledger_entries':'b24d77403ce784ced18c0f4e751f833ac48362ac',
 '20261226180000_ledger_books':'d6c25a99fb993f41dd8e087614aed9f34d4590b3',
 '20261226190000_hr_deadlines':'1d0b836f67652c20a501f8f40cb88d7ca1d41b6b',
 '20261226200000_hr_departures':'8895d5d05fc42012187c1720647975a7bb5ff79b',
 '20261227010000_hr_corrections':'a6a04350d25f408468ac892ef624a451983edd21',
 '20261227020000_other_income':'7dc5cb4d2cf733dedc892428191fededc84c0c92',
 '20261227050000_company_borrowing':'fc086d9fa3b5930d23f8726ce9ff0eba4813a9fd',
 '20261229010000_bank_reconciliation_integrity':'b0d27fd93522100cc9b55a15dd05933e1f7b3de7',
 '20261229020000_hr_review_corrections':'765553d7debb5bd6466853d1dd8358f733e61120',
 '20261229140000_policy_review_corrections':'3933b4a1657adff0a87aa2f846e7801371a87251',
 '20261229141000_auth_departure_cutoff_acl':'cb056a44c6b0aa19dd3e6775f6dc6f25bdab9c84',
 '20261230120000_departure_cutoff_commit_binding':'2ce3b2de7ebe0eb895f58d1cf9a6356ec52ef97c',
});
export const businessModels=Object.freeze([
 'PaymentCheque','PaymentChequeEvent','EmployeeReimbursement','EmployeeReimbursementEvent','PaymentPlan','PaymentPlanInstalment',
 'PaymentPlanEvent','SupplierAdvance','SupplierAdvanceEvent','BankReconciliation','BankStatementLine','BankStatementMatch',
 'BankStatementReimbursement','BankStatementSalary','BankStatementCash','BankLatePayment','BankStatementClaim','BankLateItem','BankReconciliationEvent','PettyCashFund',
 'PettyCashRequest','PettyCashEvent','PettyCashFile','HrPayProfile','HrPayrollSetting','HrPayrollRun',
 'HrPayrollLine','HrPayrollPayment','HrPayrollEvent','LedgerEntryRule','LedgerEntryBatch','LedgerEntry','LedgerBookRequest','HrDeadline','HrDeparture','HrDepartureCheck','HrDepartureDecision','HrCorrectionRequest','OtherIncome','OtherIncomeEvent','BankStatementIncome',
 'CompanyBorrowing','BorrowingReceipt','BorrowingEvent','BorrowingFile','BankStatementBorrowing',
 'HrPayrollPaymentReversal','MaterialRequestReceiptBehalf',
]);
export const businessTables=Object.freeze([
 'bank_late_items','bank_late_payments','bank_reconciliation_events','bank_reconciliations','bank_statement_borrowings','bank_statement_cash','bank_statement_claims','bank_statement_incomes','bank_statement_lines','bank_statement_matches',
 'bank_statement_reimbursements','bank_statement_salaries','borrowing_events','borrowing_files','borrowing_receipts','company_borrowings','employee_reimbursement_events','employee_reimbursements','hr_correction_requests','hr_deadlines','hr_departure_checks','hr_departure_decisions','hr_departures','hr_pay_profiles','hr_payroll_events',
 'hr_payroll_lines','hr_payroll_payment_reversals','hr_payroll_payments','hr_payroll_runs','hr_payroll_settings','ledger_book_requests','ledger_entries','ledger_entry_batches','ledger_entry_rules','material_request_receipt_behalves','other_income_events','other_incomes','payment_cheque_events','payment_cheques',
 'payment_plan_events','payment_plan_instalments','payment_plans','petty_cash_events','petty_cash_files','petty_cash_funds',
 'petty_cash_requests','supplier_advance_events','supplier_advances',
]);
/** Guards by table, including the ones added to existing tables. */
export const businessTriggers=Object.freeze({
 bank_late_items:['bank_late_item_claim','bank_late_item_guard','bank_late_item_no_truncate'],
 bank_late_payments:['bank_late_payment_claim','bank_late_payment_guard','bank_late_payment_no_truncate'],
 bank_statement_claims:['bank_statement_claim_guard','bank_statement_claim_no_truncate'],
 bank_reconciliation_events:['bank_reconciliation_event_immutable','bank_reconciliation_event_no_truncate'],
 bank_reconciliations:['bank_reconciliation_commit_guard','bank_reconciliation_guard','bank_reconciliation_no_truncate'],
 bank_statement_borrowings:['bank_statement_borrowing_claim','bank_statement_borrowing_guard','bank_statement_borrowing_no_truncate'],
 borrowing_events:['borrowing_event_immutable','borrowing_event_no_truncate'],
 borrowing_files:['aa_borrowing_file_lock','borrowing_file_guard','borrowing_file_no_truncate'],
 borrowing_receipts:['borrowing_receipt_commit_guard','borrowing_receipt_guard','borrowing_receipt_no_truncate'],
 company_borrowings:['company_borrowing_commit_guard','company_borrowing_guard','company_borrowing_no_truncate'],
 bank_statement_cash:['bank_statement_cash_claim','bank_statement_cash_guard','bank_statement_cash_no_truncate'],
 bank_statement_incomes:['bank_statement_income_claim','bank_statement_income_guard','bank_statement_income_no_truncate'],
 bank_statement_lines:['bank_statement_line_guard','bank_statement_line_no_truncate'],
 bank_statement_matches:['bank_statement_match_claim','bank_statement_match_guard','bank_statement_match_no_truncate'],
 bank_statement_reimbursements:['bank_statement_reimbursement_claim','bank_statement_reimbursement_guard','bank_statement_reimbursement_no_truncate'],
 bank_statement_salaries:['bank_statement_salary_claim','bank_statement_salary_guard','bank_statement_salary_no_truncate'],
 document_links:['aa_private_file_link_guard'],
 employee_reimbursement_events:['employee_reimbursement_event_immutable','employee_reimbursement_event_no_truncate','employee_reimbursement_payer_guard'],
 employee_reimbursements:['employee_reimbursement_commit_guard','employee_reimbursement_guard','employee_reimbursement_no_truncate'],
 gl_accounts:['ledger_book_account_guard'],
 gl_journals:['ledger_book_journal_guard','ledger_book_opening_commit_guard','ledger_entry_journal_commit_guard','ledger_entry_journal_guard'],
 gl_periods:['ledger_book_period_guard','ledger_entry_period_guard'],
 gl_rule_revisions:['ledger_book_revision_guard','ledger_entry_revision_guard'],
 hr_attendance_revisions:['hr_attendance_payroll_lock'],
 hr_correction_requests:['hr_correction_request_guard','hr_correction_request_no_truncate'],
 hr_deadlines:['hr_deadline_guard','hr_deadline_no_truncate'],
 hr_departure_checks:['hr_departure_check_guard','hr_departure_check_no_truncate'],
 hr_departure_decisions:['hr_departure_decision_guard','hr_departure_decision_no_truncate'],
 hr_departures:['hr_departure_confirm_hold','hr_departure_decision_record','hr_departure_guard','hr_departure_no_truncate'],
 hr_pay_profiles:['hr_pay_profile_guard','hr_pay_profile_people_guard','hr_payroll_no_delete','hr_payroll_no_truncate'],
 hr_payroll_events:['hr_payroll_immutable','hr_payroll_no_truncate'],
 hr_payroll_lines:['hr_payroll_commit_guard','hr_payroll_immutable','hr_payroll_line_guard','hr_payroll_no_truncate'],
 hr_payroll_payment_reversals:['hr_payroll_commit_guard','hr_payroll_no_truncate','hr_payroll_reversal_guard'],
 hr_payroll_payments:['hr_payroll_commit_guard','hr_payroll_immutable','hr_payroll_no_truncate','hr_payroll_payment_guard','hr_payroll_transfer_guard'],
 hr_payroll_runs:['hr_payroll_approval_lock','hr_payroll_cancel_guard','hr_payroll_commit_guard','hr_payroll_no_delete','hr_payroll_no_truncate','hr_payroll_run_guard'],
 hr_payroll_settings:['hr_payroll_no_delete','hr_payroll_no_truncate','hr_payroll_setting_guard'],
 ledger_book_requests:['ledger_book_request_commit_guard','ledger_book_request_guard','ledger_book_request_no_truncate'],
 ledger_entries:['ledger_entry_guard','ledger_entry_no_truncate'],
 ledger_entry_batches:['ledger_entry_batch_commit_guard','ledger_entry_batch_guard','ledger_entry_batch_no_truncate'],
 ledger_entry_rules:['borrowing_rule_guard','ledger_entry_rule_guard','ledger_entry_rule_no_truncate'],
 payment_cheque_events:['payment_cheque_event_immutable','payment_cheque_event_no_truncate'],
 payment_cheques:['payment_cheque_commit_guard','payment_cheque_guard','payment_cheque_no_truncate'],
 payment_plan_events:['payment_plan_event_immutable','payment_plan_event_no_truncate'],
 payment_plan_instalments:['payment_plan_instalment_commit_guard','payment_plan_instalment_guard','payment_plan_instalment_no_truncate'],
 payment_plans:['payment_plan_commit_guard','payment_plan_guard','payment_plan_no_truncate'],
 material_request_receipt_behalves:['material_request_behalf_guard','material_request_behalf_no_truncate'],
 other_income_events:['other_income_event_immutable','other_income_event_no_truncate'],
 other_incomes:['other_income_commit_guard','other_income_guard','other_income_no_truncate'],
 subcontract_certifications:['subcontract_certification_plan_guard'],
 payments:['ledger_entry_payment_guard','payment_live_cheque_guard','payment_plan_payment_guard','supplier_advance_payment_guard'],
 petty_cash_events:['petty_cash_event_commit_guard','petty_cash_event_immutable','petty_cash_event_no_truncate'],
 petty_cash_files:['aa_petty_cash_file_lock','petty_cash_file_guard','petty_cash_file_no_truncate'],
 petty_cash_funds:['petty_cash_fund_commit_guard','petty_cash_fund_guard','petty_cash_fund_no_truncate'],
 petty_cash_requests:['petty_cash_request_commit_guard','petty_cash_request_guard','petty_cash_request_no_truncate'],
 supplier_advance_events:['supplier_advance_event_immutable','supplier_advance_event_link_guard','supplier_advance_event_no_truncate'],
 supplier_advances:['supplier_advance_commit_guard','supplier_advance_guard','supplier_advance_no_truncate'],
 supplier_payment_allocations:['supplier_advance_allocation_guard','supplier_advance_allocation_link_guard'],
 user_sessions:['hr_departure_session_cap'],
 users:['hr_departure_relink_cap'],
});
/** Ordinary payment steps and every login check these tables, so the one restricted application login may read them. Nothing else. */
export const businessReads=Object.freeze(['hr_departures','ledger_entries','payment_cheques','payment_plan_instalments','payment_plans','supplier_advance_events','supplier_advances']);
const names=Object.keys(businessMigrationPins),schemaPath='apps/api/prisma/schema.prisma';
const pathOf=name=>'apps/api/prisma/migrations/'+name+'/migration.sql';
const blob=input=>{const bytes=Buffer.from(input);return createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');};
const layer=new RegExp('\\b(?:'+businessModels.join('|')+')\\b');

/** Returns the exact predecessor schema; a partial or edited layer is refused. */
export function stripBusinessSchema(schema){
 if(!layer.test(schema))return {text:schema,present:false};
 assert.equal(blob(schema),businessSchemaBlob,'Unknown or partial business function schema');
 const text=execFileSync('git',['show',businessPredecessor+':'+schemaPath],{encoding:'utf8',maxBuffer:16777216});
 assert.equal(blob(text),businessPriorSchemaBlob,'Predecessor schema bytes changed');
 const lines=schema.split('\n');let at=0;
 for(const line of text.split('\n')){at=lines.indexOf(line,at)+1;assert.ok(at>0,'Business functions may only add schema lines');}
 return {text,present:true};
}
// All twenty-three exact files or none; a partial, duplicate or edited layer is refused.
export function verifyBusinessMigrationSource(migrationNames,read=readFileSync){
 const present=migrationNames.filter(name=>Object.hasOwn(businessMigrationPins,name));
 if(!present.length)return false;
 assert.deepEqual([...present].sort(),names,'Partial or duplicate business function migration group');
 for(const name of names)assert.equal(blob(read(pathOf(name))),businessMigrationPins[name],'Changed business function migration '+name);
 return true;
}
// Accepts `git diff --name-status` rows; returns the exact rows this layer explains.
export function admittedBusinessChanges(changes){
 const migrationNames=changes.map(row=>row.split('\t')[1]?.split('/').at(-2)).filter(Boolean);
 return verifyBusinessMigrationSource(migrationNames)?names.map(name=>'A\t'+pathOf(name)):[];
}
/** The exact migrations and empty tables a forward upgrade to this source must add; empty without the layer. */
export function businessUpgradeLayer(migrationNames=readdirSync('apps/api/prisma/migrations'),read=readFileSync){
 if(!verifyBusinessMigrationSource(migrationNames,read))return {migrations:[],tables:[]};
 return {migrations:names.map(name=>({name,checksum:createHash('sha256').update(read(pathOf(name))).digest('hex')})),tables:businessTables.map(name=>'public.'+name)};
}
export const requiresBusinessLayer=delta=>names.some(name=>delta.includes(pathOf(name)));
const byCode=(a,b)=>a.permission_code<b.permission_code?-1:1;
/** Permission definitions, read from the pinned migrations. */
export function businessCatalog(read=readFileSync){
 assert.equal(verifyBusinessMigrationSource(names,read),true);
 const row=/\(gen_random_uuid\(\),\s*'([a-z_.]+)',\s*'([A-Z]+)',\s*'((?:[^']|'')+)'\s*\)/g;
 const rows=names.flatMap(name=>[...String(read(pathOf(name))).matchAll(row)]).map(([,permission_code,module_code,text])=>({permission_code,module_code,description:text.replaceAll("''","'")})).sort(byCode);
 assert.equal(rows.length,53,'Every new permission definition must be read');
 return rows;
}
const guards=Object.entries(businessTriggers).flatMap(([table,list])=>list.map(name=>table+'.'+name)).sort();
const absent={present:false,ids:[]};
/** The departure cutoff answer for restricted logins: owner-defined, read-only, fixed search path, never PUBLIC. */
export const businessFunction='public.xp_session_effective_expiry(uuid,uuid,uuid)';
export const businessFunctionSecurity=Object.freeze({definer:true,volatility:'s',config:['search_path=pg_catalog, pg_temp'],everyone:false,regrantable:false});
/** The commit binding: owner-defined, locks and bounds the calling transaction, fixed search path, never PUBLIC. */
export const businessBinding='public.xp_access_cutoff_bind(uuid,uuid,uuid)';
export const businessBindingSecurity=Object.freeze({...businessFunctionSecurity,volatility:'v'});
const functionSql="SELECT p.prosecdef AS definer,p.provolatile::text AS volatility,p.proconfig AS config,EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0) AS everyone,EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.is_grantable AND a.grantee<>p.proowner) AS regrantable FROM pg_proc p WHERE p.oid=to_regprocedure($1)";
export async function verifyBusinessHistoricalIncrement(db,before,approved){
 const expected=approved&&before!==undefined,catalog=businessCatalog();
 assert.ok(!before?.migrations?.some(row=>names.includes(row.migration_name)),'Already-installed business function predecessor needs a dedicated upgrade contract');
 const rows=await db.$queryRawUnsafe('SELECT migration_name,checksum,finished_at IS NOT NULL AS finished,rolled_back_at IS NOT NULL AS "rolledBack" FROM public._prisma_migrations WHERE migration_name=ANY($1::text[]) ORDER BY migration_name',names);
 const tables=await db.$queryRawUnsafe("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename=ANY($1::text[]) ORDER BY tablename",[...businessTables]);
 const triggers=await db.$queryRawUnsafe("SELECT c.relname||'.'||t.tgname AS name,t.tgenabled::text AS enabled FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE NOT t.tgisinternal AND n.nspname='public' AND (c.relname=ANY($1::text[]) OR c.relname||'.'||t.tgname=ANY($2::text[]))",[...businessTables],guards);
 const permissions=await db.$queryRawUnsafe('SELECT id::text AS id,permission_code,module_code,description FROM public.permissions WHERE permission_code=ANY($1::text[])',catalog.map(row=>row.permission_code));
 const functions=[...await db.$queryRawUnsafe(functionSql,businessFunction),...await db.$queryRawUnsafe(functionSql,businessBinding)];
 if(!expected){
  assert.deepEqual({rows,tables,triggers,permissions,functions},{rows:[],tables:[],triggers:[],permissions:[],functions:[]},'Business function layer present outside an approved upgrade');
  return absent;
 }
 assert.deepEqual(rows,names.map(name=>({migration_name:name,checksum:createHash('sha256').update(readFileSync(pathOf(name))).digest('hex'),finished:true,rolledBack:false})),'Exact business function migration history required');
 assert.deepEqual(tables.map(row=>row.tablename),[...businessTables],'Business function table set drifted');
 assert.deepEqual([...triggers].sort((a,b)=>a.name<b.name?-1:1),guards.map(name=>({name,enabled:'O'})),'Business function guards drifted');
 assert.deepEqual(functions,[businessFunctionSecurity,businessBindingSecurity],'Departure cutoff function security drifted');
 const ids=permissions.map(row=>row.id);
 assert.ok(ids.every(id=>/^[0-9a-f-]{36}$/.test(id))&&new Set(ids).size===catalog.length,'Invalid new permission identities');
 assert.deepEqual(permissions.map(({id,...row})=>row).sort(byCode),catalog,'Exact business function permission definitions required');
 assert.deepEqual(await db.$queryRawUnsafe('SELECT count(*)::text AS count FROM public.role_permissions WHERE permission_id=ANY($1::uuid[])',ids),[{count:'0'}],'Business function upgrade must not grant access');
 for(const table of businessTables)
  assert.deepEqual(await db.$queryRawUnsafe('SELECT count(*)::text AS count FROM public."'+table+'"'),[{count:'0'}],'Historical upgrade fabricated business records: '+table);
 const grants=await db.$queryRawUnsafe("SELECT c.relname AS name,a.privilege_type AS privilege,a.is_grantable AS grantable,a.grantee::text AS grantee FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN LATERAL aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a WHERE n.nspname='public' AND c.relname=ANY($1::text[]) AND a.grantee<>c.relowner ORDER BY c.relname,a.privilege_type",[...businessTables]);
 if(grants.length){
  assert.ok(grants[0].grantee!=='0','Business function table granted to everyone');
  assert.deepEqual(grants,businessReads.map(name=>({name,privilege:'SELECT',grantable:false,grantee:grants[0].grantee})),'Business function table granted beyond the exact read list');
 }
 assert.deepEqual(await db.$queryRawUnsafe("SELECT count(*)::text AS count FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=ANY($1::text[]) AND a.attacl IS NOT NULL",[...businessTables]),[{count:'0'}],'Business function column granted');
 return {present:true,ids};
}
export function assertBusinessRehearsalEvidence(evidence,expectedTree,requiresLayer){
 const selected=(evidence.migrationNames??[]).filter(name=>Object.hasOwn(businessMigrationPins,name));
 assert.deepEqual([...selected].sort(),requiresLayer?names:[],'Unexpected or incomplete business function rehearsal migrations');
 if(!requiresLayer){assert.equal(evidence.businessFunctions,undefined,'Unexpected business function receipt');return;}
 assert.match(expectedTree,/^[a-f0-9]{40}$/);
 assert.deepEqual(evidence.businessFunctions,{releaseTree:expectedTree,historicalPreservation:'PASS',rollbackAbsence:'PASS'},'Exact business function historical/rollback receipt required');
}
