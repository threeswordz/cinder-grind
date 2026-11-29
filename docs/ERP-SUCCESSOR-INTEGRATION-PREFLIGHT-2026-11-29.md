# Coordinator-only successor integration preflight — 29 Nov 2026 SGT
Status: preparation complete for the pinned input comparison only. No runtime integration admitted, no independent review or native/Prisma/browser PASS claimed. #414/#467/#468/#469; frozen main and three sole-writer branches preserved.

## Exact source inputs and mechanical checks
| Lane | Commit | Schema blob | Changed paths |
|---|---|---|---:|
| Frozen | d517b88c9eff001fd829599eb638214896164f0f | c1a4f592034353ab61e1f0a71ceeee396ea28d52 | 0 |
| HR02 | 3d142862d513786dc862e03c9d50bbe69a714a57 | f0acd93913f90bdbb9af82b17f04e3fd0955d6b3 | 25 |
| HR03 | 36c2664d357b0011ced8d7e396fbf3bc8704ae40 | 639edb87f1178cead4875ebcb7f500eb5c15a216 | 16 |
| ACC01 | 242b4e2b9b29afa99e93f74aa905db12b514e8b7 | ccf84d5ca44a044aa98a493a85330afda8cc657c | 15 |

Actual connector compare found only apps/api/prisma/schema.prisma shared across all candidate path sets. Parsed 173 model/enum/generator/datasource blocks from base. In each candidate, all nonblank lines of every existing block remain an ordered subsequence, every existing block retained, and candidate-only field names within each existing model and added block names across lanes disjoint. 13 new models, 19 existing-model field insertions; zero removed base blocks, zero non-additive block edits, zero cross-lane model/field collisions. This is a structural check, not a Prisma parser, migration compatibility, exact tree equivalence or runtime proof; repeat only on changed inputs.

| Existing model | HR02 additions | HR03 additions | ACC01 additions |
|---|---|---|---|
| Company | hrAttendanceBatches | — | glDrafts, glAccounts, glPeriods, glRuleRevisions |
| Employee | hrAttendanceLines | hrWorkRequests | — |
| User | hrAttendanceRevisions | hrWorkRequestMakers | glDraftActors, glJournalActors |
| Project | attendanceSendingAssignments, attendanceReceivingAssignments, hrAttendanceBatches | hrWorkRequestRevisions | glJournalLines |
| HrEmploymentRevision | attendanceLines | workRequestRevisions | — |
| ApprovalInstance | — | hrWorkRequestRevision | — |

Additive new model inventory: HR02 HrAttendanceBatch/Revision/Line/Allocation; HR03 HrWorkRequest/Revision/Day; ACC01 GlAccount/Period/RuleRevision/Journal/JournalLine/JournalDraft. Preserve exact named relations and FK maps. Never select one entire candidate schema over the others.

## Migration and integration order
All 184 historical SQL paths immutable. Exact new ordered migration directories:
1. 20261129050000_hr02_attendance_foundation
2. 20261129060000_acc01_gl_foundation
3. 20261129070000_hr03_request_foundation
4. 20261129071000_hr03_return_resubmission
5. 20261129080000_acc01_draft_snapshots
6. 20261129090000_acc01_synthetic_mapping_registry

Expect 190 migrations before any new integration migration. Re-read heads, compare changes, classify any new migration, check model relations/table/constraint/trigger and capability key collision, apply forward-only to an isolated populated source and fresh disposable target, generate Prisma and validate native affected paths. Do not amend any migration already applied to a governed target; new cross-lane evidence persistence may require additional separately numbered migration. Do not apply on retained Mac or Production. Consolidate registration/test wiring only after stable handoff; unchanged past evidence remains valid for unchanged isolated slice, not proof of integrated candidate.

## HR03 actual-time linkage — precise adapter and acceptance
Read apps/api/src/hr/attendance-evidence.ts (HR02) and apps/api/src/hr/requests/actual-overtime-evidence.ts (HR03). readCurrentAttendanceEvidence accepts companyId, employeeId, sourceProjectId nullable for OFFICE and civil date. It selects only the batch's current SUBMITTED revision. Its return exposes sourceProjectId and workCompanyId/workProjectId distinctly; HR03 AttendanceSource expects projectId, currentVersion and state. For initially supported same-Company unallocated row, map projectId=sourceProjectId, currentVersion=version, state=SUBMITTED **only because the exact canonical query predicate proves those fields**. Validate workCompanyId=companyId and workProjectId=sourceProjectId and allocationId=null. No client-supplied rows, version, state or duration. No silent conflation of receiving Project with sending Project. Allocated or changed employment-pin cases fail closed pending explicit integrated semantics. Do not fabricate HR03 eligibility for small-job cases.

Within the same serializable server transaction: reauthorize live session/Company/employee/source Project from persisted approved request/day facts; read canonical rows; verify requested employee, employment revision and day; pass explicit line IDs and minute subsets to prepareActualOvertime; persist immutable evidence plus pinned batch/revision/version/line and scope, request version and excess reason. Before later consumption, recheck currentness or require explicit reconciliation; preserve prior facts on return/correction. Distinguish no eligible evidence (null) from valid explicit zero; raw worked duration never equals overtime by default. No salary or statutory wage behavior.

Acceptance cases (independent synthetic fixtures, not executed):
- Request 60 min, current source 480–1020, selected 960–1020: actual60, excess0; raw540 is not OT.
- Same source/request, selected 930–1020, reason absent: reject excess; reason supplied: actual90/excess30.
- Valid current source, explicit empty selection: actual0. No source: reject/no evidence, actual remains null.
- Duplicate/overlapping selections or out-of-range endpoints: reject; original request/history unchanged.
- Current revision returned/superseded: no fallback to older submitted source; stale pin not accepted.
- Wrong employee, company, source project, date or employment revision: reject; no cross-company disclosure.
- Allocation/foreign work attribution: fail closed until coordinated contract; source attendance preserved.
- Identical authorized replay: no duplicate fact; changed payload or revoked scope: conflict/deny before replay; actual integration test required.
- Concurrent source correction vs evidence capture: serialize or fail/retry safely, no mixed-version record.

## Runtime registration safety
Frozen HrModule currently registers HrController/HrService only; ApprovalModule exports ApprovalService. HR03 controller requires injected HR03_SYNTHETIC_SCOPES ReadonlyMap of SyntheticSiteLeaveService(db, approvals, audit, explicit scope); ACC01 controller requires ACC01_SYNTHETIC_SCOPES ReadonlyMap of SyntheticLedgerService. Both are test-only unregistered scoped controllers. Build isolated disposable module composition, server-owned explicit scope map and deny unknown scopes. Never insert a populated synthetic map into ordinary retained app registration, never derive scope from arbitrary request data, no real grants. Compose actual browser panel mount with authenticated fixture identities, verify deny/revoke/no-store/CSRF and role visibility. Production registration requires separately approved real persisted scope/authority contract; do not promote test-only scope maps. HR02 already modifies HrModule-dependent service/controller and HrWorkspace/AdminConsole, coordinator owns any shared registrations and navigation. No separate finance ledger or authorization engine.

## Exact evidence reuse and admission
Latest focused run 46224941324: HR02 browser failure job141227761536 (menu lifecycle, no successful browser receipt); HR03 web PASS job141227761312; ACC01 HTTP PASS job141227761423, web TS2339 failure. Preserve previous native evidence; PB1 root cause fix, PB2/PB3 owned browser fixtures and PB3 web-only fix outstanding. No validation until demonstrated affected changes. Then targeted validation with appropriate native/HTTP/web/browser checks, isolated integrated upgrade/recovery, stable DEC022 review/full exact PR per governing policy and authorization. Frozen M1–M8 remain preserved; no full CI or Codex in this preparation turn. No statutory activation, real posting/grants, human acceptance or Production. No newly earned forecast hours; working1192, conditional1141, active88 (11/29/48); actual labor unknown. This is a coordinator deliverable, not a change to any Builder branch.
