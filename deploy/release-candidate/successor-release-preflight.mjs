// Exact successor release preflight contract; not yet wired into historical release gate.
import assert from 'node:assert/strict';
export const frozenPredecessor="d517b88c9eff001fd829599eb638214896164f0f";
export const successorRuntime="7839b2979b0ad705c8d6269c09d6851310a47f10";
export const migrationBlobs=Object.freeze({
  "20261129050000_hr02_attendance_foundation": "a163ccc7ce292829b6ee3c5ac5daf483c8f15332",
  "20261129060000_acc01_gl_foundation": "d5290371b6b82594509ad140b622c2ae7c4b84f3",
  "20261129070000_hr03_request_foundation": "004646d5ef8a5d2a2d6286de77e5d5e320a9c7aa",
  "20261129071000_hr03_return_resubmission": "59661e5dae1460e6fe3562e9876a62378c1936e2",
  "20261129080000_acc01_draft_snapshots": "8d476063b4e2cf87ef83c47ba0238db798382b94",
  "20261129090000_acc01_synthetic_mapping_registry": "21de33917d91192cbfd8e1926e5e65263c523816",
  "20261129100000_hr03_actual_overtime_evidence": "377e38eec8a5432c295e5748bf767402a2d41a75"
});
const models=Object.freeze({
  "HrAttendanceBatch": "model HrAttendanceBatch {\nid String @id @default(uuid()) @db.Uuid\ncompanyId String @map(\"company_id\") @db.Uuid\nprojectId String? @map(\"project_id\") @db.Uuid\nscopeKey String @map(\"scope_key\") @db.VarChar(36)\nperiodStart DateTime @map(\"period_start\") @db.Date\ncurrentVersion Int @default(0) @map(\"current_version\")\ncreatedAt DateTime @default(now()) @map(\"created_at\") @db.Timestamptz(6)\ncompany Company @relation(fields: [companyId], references: [id], onDelete: Restrict, onUpdate: Restrict)\nproject Project? @relation(fields: [companyId, projectId], references: [companyId, id], onDelete: Restrict, onUpdate: Restrict)\nrevisions HrAttendanceRevision[]\n@@unique([companyId, scopeKey, periodStart])\n@@unique([companyId, id])\n@@map(\"hr_attendance_batches\")\n}",
  "HrAttendanceRevision": "model HrAttendanceRevision {\nid String @id @default(uuid()) @db.Uuid\ncompanyId String @map(\"company_id\") @db.Uuid\nbatchId String @map(\"batch_id\") @db.Uuid\nversion Int\nstate String @db.VarChar(12)\naction String @db.VarChar(12)\nactorUserId String @map(\"actor_user_id\") @db.Uuid\nreason String? @db.VarChar(1000)\ncreatedAt DateTime @default(now()) @map(\"created_at\") @db.Timestamptz(6)\nbatch HrAttendanceBatch @relation(fields: [companyId, batchId], references: [companyId, id], onDelete: Restrict, onUpdate: Restrict, map: \"hr_attendance_revisions_batch_fkey\")\nactor User @relation(\"HrAttendanceActor\", fields: [actorUserId], references: [id], onDelete: Restrict, onUpdate: Restrict, map: \"hr_attendance_revisions_actor_fkey\")\nlines HrAttendanceLine[]\n@@unique([batchId, version])\n@@unique([companyId, id])\n@@map(\"hr_attendance_revisions\")\n}",
  "HrAttendanceLine": "model HrAttendanceLine {\nid String @id @default(uuid()) @db.Uuid\ncompanyId String @map(\"company_id\") @db.Uuid\nrevisionId String @map(\"revision_id\") @db.Uuid\nemployeeId String @map(\"employee_id\") @db.Uuid\nemploymentRevisionId String @map(\"employment_revision_id\") @db.Uuid\nworkDate DateTime @map(\"work_date\") @db.Date\nstartMinute Int @map(\"start_minute\")\nendMinute Int @map(\"end_minute\")\nworkType String @map(\"work_type\") @db.VarChar(100)\nallocationId String? @map(\"allocation_id\") @db.Uuid\nallocation HrAttendanceAllocation? @relation(fields: [allocationId], references: [id], onDelete: Restrict, onUpdate: Restrict)\nrevision HrAttendanceRevision @relation(fields: [companyId, revisionId], references: [companyId, id], onDelete: Restrict, onUpdate: Restrict, map: \"hr_attendance_lines_revision_fkey\")\nemployee Employee @relation(fields: [companyId, employeeId], references: [companyId, id], onDelete: Restrict, onUpdate: Restrict, map: \"hr_attendance_lines_employee_fkey\")\nemploymentRevision HrEmploymentRevision @relation(fields: [employmentRevisionId], references: [id], onDelete: Restrict, onUpdate: Restrict, map: \"hr_attendance_lines_employment_fkey\")\n@@unique([revisionId, employeeId, workDate, startMinute, endMinute], map: \"hr_attendance_lines_interval_key\")\n@@index([companyId, employeeId, workDate])\n@@map(\"hr_attendance_lines\")\n}",
  "HrAttendanceAllocation": "model HrAttendanceAllocation {\nid String @id @default(uuid()) @db.Uuid\nsourceCompanyId String @map(\"source_company_id\") @db.Uuid\nsourceProjectId String @map(\"source_project_id\") @db.Uuid\ntargetCompanyId String @map(\"target_company_id\") @db.Uuid\ntargetProjectId String @map(\"target_project_id\") @db.Uuid\nvalidFrom DateTime @map(\"valid_from\") @db.Date\nvalidThrough DateTime @map(\"valid_through\") @db.Date\nauthorizationReference String @map(\"authorization_reference\") @db.VarChar(200)\nrevokedAt DateTime? @map(\"revoked_at\") @db.Timestamptz(6)\ncreatedAt DateTime @default(now()) @map(\"created_at\") @db.Timestamptz(6)\nsourceProject Project @relation(\"AttendanceSendingProject\", fields: [sourceCompanyId, sourceProjectId], references: [companyId, id], onDelete: Restrict, onUpdate: Restrict, map: \"hr_attendance_allocations_source_fkey\")\ntargetProject Project @relation(\"AttendanceReceivingProject\", fields: [targetCompanyId, targetProjectId], references: [companyId, id], onDelete: Restrict, onUpdate: Restrict, map: \"hr_attendance_allocations_target_fkey\")\nlines HrAttendanceLine[]\n@@index([sourceCompanyId, sourceProjectId, validFrom, validThrough], map: \"hr_attendance_allocations_source_dates_idx\")\n@@map(\"hr_attendance_allocations\")\n}",
  "HrWorkRequest": "model HrWorkRequest {\nid String @id @default(uuid()) @db.Uuid\ncompanyId String @map(\"company_id\") @db.Uuid\nemployeeId String @map(\"employee_id\") @db.Uuid\nkind String @db.VarChar(10)\ncurrentVersion Int @default(0) @map(\"current_version\")\ncreatedAt DateTime @default(now()) @map(\"created_at\") @db.Timestamptz(6)\nemployee Employee @relation(fields:[companyId,employeeId],references:[companyId,id],onDelete:Restrict,onUpdate:Restrict)\nrevisions HrWorkRequestRevision[]\n@@unique([companyId,id])\n@@index([companyId,employeeId])\n@@map(\"hr_work_requests\")\n}",
  "HrWorkRequestRevision": "model HrWorkRequestRevision {\nid String @id @default(uuid()) @db.Uuid\ncompanyId String @map(\"company_id\") @db.Uuid\nrequestId String @map(\"request_id\") @db.Uuid\nversion Int\noperation String @db.VarChar(12)\nresubmittedFromRevisionId String? @unique @map(\"resubmitted_from_revision_id\") @db.Uuid\nresubmittedFrom HrWorkRequestRevision? @relation(\"HrRequestResubmission\",fields:[resubmittedFromRevisionId],references:[id],onDelete:Restrict,onUpdate:Restrict,map:\"hr_work_request_resubmitted_from_fkey\")\nresubmission HrWorkRequestRevision? @relation(\"HrRequestResubmission\")\nemploymentRevisionId String @map(\"employment_revision_id\") @db.Uuid\nprojectId String? @map(\"project_id\") @db.Uuid\nmakerUserId String @map(\"maker_user_id\") @db.Uuid\napprovalInstanceId String @unique @map(\"approval_instance_id\") @db.Uuid\nleaveType String? @map(\"leave_type\") @db.VarChar(50)\nreason String @db.VarChar(1000)\ncreatedAt DateTime @default(now()) @map(\"created_at\") @db.Timestamptz(6)\nrequest HrWorkRequest @relation(fields:[companyId,requestId],references:[companyId,id],onDelete:Restrict,onUpdate:Restrict,map:\"hr_work_request_revisions_request_fkey\")\nemploymentRevision HrEmploymentRevision @relation(fields:[employmentRevisionId],references:[id],onDelete:Restrict,onUpdate:Restrict,map:\"hr_work_request_revisions_employment_fkey\")\nproject Project? @relation(fields:[companyId,projectId],references:[companyId,id],onDelete:Restrict,onUpdate:Restrict,map:\"hr_work_request_revisions_project_fkey\")\nmaker User @relation(\"HrWorkRequestMaker\",fields:[companyId,makerUserId],references:[companyId,id],onDelete:Restrict,onUpdate:Restrict,map:\"hr_work_request_revisions_maker_fkey\")\napprovalInstance ApprovalInstance @relation(fields:[approvalInstanceId],references:[id],onDelete:Restrict,onUpdate:Restrict)\ndays HrWorkRequestDay[]\nactualOvertimeEvidence HrActualOvertimeEvidence[]\n@@unique([requestId,version])\n@@unique([companyId,id])\n@@map(\"hr_work_request_revisions\")\n}",
  "HrWorkRequestDay": "model HrWorkRequestDay {\nid String @id @default(uuid()) @db.Uuid\ncompanyId String @map(\"company_id\") @db.Uuid\nrevisionId String @map(\"revision_id\") @db.Uuid\nworkDate DateTime @map(\"work_date\") @db.Date\nleavePortion String? @map(\"leave_portion\") @db.VarChar(10)\nrequestedOvertimeMinutes Int? @map(\"requested_overtime_minutes\")\nrevision HrWorkRequestRevision @relation(fields:[companyId,revisionId],references:[companyId,id],onDelete:Restrict,onUpdate:Restrict,map:\"hr_work_request_days_revision_fkey\")\nactualOvertimeEvidence HrActualOvertimeEvidence?\n@@unique([revisionId,workDate])\n@@map(\"hr_work_request_days\")\n}",
  "GlAccount": "model GlAccount {\nid String @id @default(uuid()) @db.Uuid\ncompanyId String @map(\"company_id\") @db.Uuid\ncode String @db.VarChar(50)\nname String @db.VarChar(200)\naccountType String @map(\"account_type\") @db.VarChar(20)\nisActive Boolean @default(true) @map(\"is_active\")\ncompany Company @relation(fields:[companyId],references:[id],onDelete:Restrict,onUpdate:Restrict)\nlines GlJournalLine[]\n@@unique([companyId,id])\n@@unique([companyId,code])\n@@map(\"gl_accounts\")\n}",
  "GlPeriod": "model GlPeriod {\nid String @id @default(uuid()) @db.Uuid\ncompanyId String @map(\"company_id\") @db.Uuid\nstartDate DateTime @map(\"start_date\") @db.Date\nendDate DateTime @map(\"end_date\") @db.Date\nclosedAt DateTime? @map(\"closed_at\") @db.Timestamptz(6)\ncompany Company @relation(fields:[companyId],references:[id],onDelete:Restrict,onUpdate:Restrict)\njournals GlJournal[]\ndrafts GlJournalDraft[]\n@@unique([companyId,id])\n@@unique([companyId,startDate])\n@@map(\"gl_periods\")\n}",
  "GlRuleRevision": "model GlRuleRevision {\nid String @id @default(uuid()) @db.Uuid\ncompanyId String @map(\"company_id\") @db.Uuid\nruleCode String @map(\"rule_code\") @db.VarChar(50)\nversion Int\nsourceType String @map(\"source_type\") @db.VarChar(50)\nevidenceReference String @map(\"evidence_reference\") @db.VarChar(200)\nsyntheticMapping Json? @map(\"synthetic_mapping\")\ncompany Company @relation(fields:[companyId],references:[id],onDelete:Restrict,onUpdate:Restrict)\njournals GlJournal[]\ndrafts GlJournalDraft[]\n@@unique([companyId,id])\n@@unique([companyId,ruleCode,version])\n@@map(\"gl_rule_revisions\")\n}",
  "GlJournal": "model GlJournal {\nid String @id @default(uuid()) @db.Uuid\ncompanyId String @map(\"company_id\") @db.Uuid\nperiodId String @map(\"period_id\") @db.Uuid\nruleRevisionId String @map(\"rule_revision_id\") @db.Uuid\nsourceEventKey String @map(\"source_event_key\") @db.VarChar(200)\nsourceType String @map(\"source_type\") @db.VarChar(50)\npostingDate DateTime @map(\"posting_date\") @db.Date\ncurrencyCode String @default(\"THB\") @map(\"currency_code\") @db.VarChar(3)\nactorUserId String @map(\"actor_user_id\") @db.Uuid\ndraftRevisionId String? @map(\"draft_revision_id\") @db.Uuid\nreversesJournalId String? @map(\"reverses_journal_id\") @db.Uuid\nsealedAt DateTime? @map(\"sealed_at\") @db.Timestamptz(6)\ncreatedAt DateTime @default(now()) @map(\"created_at\") @db.Timestamptz(6)\nperiod GlPeriod @relation(fields:[companyId,periodId],references:[companyId,id],onDelete:Restrict,onUpdate:Restrict,map:\"gl_journals_period_fkey\")\nruleRevision GlRuleRevision @relation(fields:[companyId,ruleRevisionId],references:[companyId,id],onDelete:Restrict,onUpdate:Restrict,map:\"gl_journals_rule_fkey\")\nactor User @relation(\"GlJournalActor\",fields:[companyId,actorUserId],references:[companyId,id],onDelete:Restrict,onUpdate:Restrict,map:\"gl_journals_actor_fkey\")\nreverses GlJournal? @relation(\"GlJournalReversal\",fields:[companyId,reversesJournalId],references:[companyId,id],onDelete:Restrict,onUpdate:Restrict,map:\"gl_journals_reversal_fkey\")\nreversal GlJournal? @relation(\"GlJournalReversal\")\ndraft GlJournalDraft? @relation(fields:[companyId,draftRevisionId],references:[companyId,id],onDelete:Restrict,onUpdate:Restrict,map:\"gl_journals_draft_fkey\")\nlines GlJournalLine[]\n@@unique([companyId,id])\n@@unique([companyId,sourceEventKey])\n@@unique([companyId,reversesJournalId])\n@@unique([companyId,draftRevisionId])\n@@map(\"gl_journals\")\n}",
  "GlJournalLine": "model GlJournalLine {\nid String @id @default(uuid()) @db.Uuid\ncompanyId String @map(\"company_id\") @db.Uuid\njournalId String @map(\"journal_id\") @db.Uuid\nlineNo Int @map(\"line_no\")\naccountId String @map(\"account_id\") @db.Uuid\nprojectId String? @map(\"project_id\") @db.Uuid\nside String @db.VarChar(6)\namountSatang BigInt @map(\"amount_satang\")\njournal GlJournal @relation(fields:[companyId,journalId],references:[companyId,id],onDelete:Restrict,onUpdate:Restrict,map:\"gl_journal_lines_journal_fkey\")\naccount GlAccount @relation(fields:[companyId,accountId],references:[companyId,id],onDelete:Restrict,onUpdate:Restrict,map:\"gl_journal_lines_account_fkey\")\nproject Project? @relation(fields:[companyId,projectId],references:[companyId,id],onDelete:Restrict,onUpdate:Restrict,map:\"gl_journal_lines_project_fkey\")\n@@unique([journalId,lineNo])\n@@index([companyId,accountId])\n@@map(\"gl_journal_lines\")\n}",
  "GlJournalDraft": "model GlJournalDraft {\nid String @id @db.Uuid\ncompanyId String @map(\"company_id\") @db.Uuid\nsourceEventKey String @map(\"source_event_key\") @db.VarChar(200)\nversion Int\nperiodId String @map(\"period_id\") @db.Uuid\nruleRevisionId String @map(\"rule_revision_id\") @db.Uuid\npostingDate DateTime @map(\"posting_date\") @db.Date\nmakerUserId String @map(\"maker_user_id\") @db.Uuid\nlines Json\ncreatedAt DateTime @default(now()) @map(\"created_at\") @db.Timestamptz(6)\ncompany Company @relation(fields:[companyId],references:[id],onDelete:Restrict,onUpdate:Restrict)\nperiod GlPeriod @relation(fields:[companyId,periodId],references:[companyId,id],onDelete:Restrict,onUpdate:Restrict,map:\"gl_drafts_period_fkey\")\nruleRevision GlRuleRevision @relation(fields:[companyId,ruleRevisionId],references:[companyId,id],onDelete:Restrict,onUpdate:Restrict,map:\"gl_drafts_rule_fkey\")\nmaker User @relation(\"GlDraftActor\",fields:[companyId,makerUserId],references:[companyId,id],onDelete:Restrict,onUpdate:Restrict,map:\"gl_drafts_maker_fkey\")\njournal GlJournal?\n@@unique([companyId,id])\n@@unique([companyId,sourceEventKey,version])\n@@map(\"gl_journal_drafts\")\n}",
  "HrActualOvertimeEvidence": "model HrActualOvertimeEvidence {\nid String @id @default(uuid()) @db.Uuid\ncompanyId String @map(\"company_id\") @db.Uuid\nrevisionId String @map(\"revision_id\") @db.Uuid\nworkDate DateTime @map(\"work_date\") @db.Date\nactorUserId String @map(\"actor_user_id\") @db.Uuid\nrequestedMinutes Int @map(\"requested_minutes\")\nactualMinutes Int @map(\"actual_minutes\")\nexcessReason String? @map(\"excess_reason\") @db.VarChar(1000)\nattendancePins Json @map(\"attendance_pins\")\nselectedIntervals Json @map(\"selected_intervals\")\ncreatedAt DateTime @default(now()) @map(\"created_at\") @db.Timestamptz(6)\nrevision HrWorkRequestRevision @relation(fields:[companyId,revisionId],references:[companyId,id],onDelete:Restrict,onUpdate:Restrict,map:\"hr_actual_ot_revision_fkey\")\nday HrWorkRequestDay @relation(fields:[revisionId,workDate],references:[revisionId,workDate],onDelete:Restrict,onUpdate:Restrict,map:\"hr_actual_ot_day_fkey\")\nactor User @relation(\"HrActualOvertimeActor\",fields:[companyId,actorUserId],references:[companyId,id],onDelete:Restrict,onUpdate:Restrict,map:\"hr_actual_ot_actor_fkey\")\n@@unique([revisionId,workDate],map:\"hr_actual_ot_revision_day_key\")\n@@map(\"hr_actual_overtime_evidence\")\n}"
});
const fields=Object.freeze({
  "Company": [
    "hrAttendanceBatches HrAttendanceBatch[]",
    "glDrafts GlJournalDraft[]",
    "glAccounts GlAccount[]",
    "glPeriods GlPeriod[]",
    "glRuleRevisions GlRuleRevision[]"
  ],
  "Employee": [
    "hrAttendanceLines HrAttendanceLine[]",
    "hrWorkRequests HrWorkRequest[]"
  ],
  "User": [
    "hrAttendanceRevisions HrAttendanceRevision[] @relation(\"HrAttendanceActor\")",
    "hrWorkRequestMakers HrWorkRequestRevision[] @relation(\"HrWorkRequestMaker\")",
    "glDraftActors GlJournalDraft[] @relation(\"GlDraftActor\")",
    "glJournalActors GlJournal[] @relation(\"GlJournalActor\")",
    "hrActualOvertimeEvidence HrActualOvertimeEvidence[] @relation(\"HrActualOvertimeActor\")"
  ],
  "ApprovalInstance": [
    "hrWorkRequestRevision HrWorkRequestRevision?"
  ],
  "Project": [
    "attendanceSendingAssignments HrAttendanceAllocation[] @relation(\"AttendanceSendingProject\")",
    "attendanceReceivingAssignments HrAttendanceAllocation[] @relation(\"AttendanceReceivingProject\")",
    "hrAttendanceBatches HrAttendanceBatch[]",
    "hrWorkRequestRevisions HrWorkRequestRevision[]",
    "glJournalLines GlJournalLine[]"
  ],
  "HrEmploymentRevision": [
    "attendanceLines HrAttendanceLine[]",
    "workRequestRevisions HrWorkRequestRevision[]"
  ]
});
const comment="// Disposable actual-time evidence only; no payroll entitlement or approval.";
const norm=s=>s.split(/\r?\n/).map(l=>l.trim().replace(/\s+/g,' ')).filter(Boolean).join('\n');
export function stripExactSuccessorSchema(schema){
 const seenModels=new Set(),seenFields=new Set();
 const stripped=schema.replace(/^model (\w+) \{[\s\S]*?^\}/gm,(block,name)=>{
  if(Object.hasOwn(models,name)){
   assert.ok(!seenModels.has(name),'Duplicate successor model '+name);
   assert.equal(norm(block),models[name],'Changed successor model '+name);
   seenModels.add(name);return '';
  }
  return block.split('\n').filter(line=>{
   const value=line.trim().replace(/\s+/g,' ');
   if(!(fields[name]??[]).includes(value))return true;
   const key=name+':'+value;
   assert.ok(!seenFields.has(key),'Duplicate successor field '+key);
   seenFields.add(key);return false;
  }).join('\n');
 });
 const occurrences=stripped.split(comment).length-1;
 const present=seenModels.size>0||seenFields.size>0||occurrences>0;
 if(present){
  assert.equal(seenModels.size,Object.keys(models).length,'Partial successor models');
  assert.equal(seenFields.size,Object.values(fields).flat().length,'Partial successor relations');
  assert.equal(occurrences,1,'Missing/duplicate successor comment');
 }
 return {text:present?stripped.replace(comment,''):stripped,present};
}
export function assertExactSuccessorDelta(previous,candidate){
 const before=stripExactSuccessorSchema(previous),after=stripExactSuccessorSchema(candidate);
 assert.equal(before.present,false);assert.equal(after.present,true);
 assert.equal(norm(after.text),norm(before.text),'Unapproved predecessor schema drift');
 return {models:Object.keys(models).length,parentFields:Object.values(fields).flat().length,migrations:Object.keys(migrationBlobs).length};
}
