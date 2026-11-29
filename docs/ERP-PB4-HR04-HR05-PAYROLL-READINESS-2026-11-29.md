# PB4 — HR-04/05 payroll readiness and HR handoff
29 November 2026 SGT | #470 | PREPARATION ONLY / NOT EXECUTABLE OR APPROVED CONFIGURATION

## 1. Scope, source pins and precedence
Frozen baseline [d517b88c9eff001fd829599eb638214896164f0f](https://github.com/threeswordz/cinder-grind/commit/d517b88c9eff001fd829599eb638214896164f0f). Read AGENTS.md, PROJECT-GOVERNANCE, DEVELOPMENT-OPERATING-MODEL, DEC-039/047/049/042/022/051–053, requirements, current-state/roadmap and relevant CI policy. Source keys below refer to exact repository evidence, not an external legal opinion:
- **T**: [Thai requirements v4, 27 Oct, sections cited below](https://github.com/threeswordz/cinder-grind/blob/d517b88c9eff001fd829599eb638214896164f0f/docs/HR-PAYROLL-REQUIREMENTS-TH-2026-10-27.md); recorded source SHA256 102d8023e8e8cbe65fd3ee6cb0e99cfd314f2307ba19ff1ed386b1a0786da0cf.
- **O16**: [16 Nov overlay / DEC-047](https://github.com/threeswordz/cinder-grind/blob/d517b88c9eff001fd829599eb638214896164f0f/docs/ROLE-REQUIREMENTS-2026-10-30/15-owner-decisions-2026-11-16.md).
- **O17**: [17 Nov overlay / DEC-049](https://github.com/threeswordz/cinder-grind/blob/d517b88c9eff001fd829599eb638214896164f0f/docs/ROLE-REQUIREMENTS-2026-10-30/16-owner-decisions-2026-11-17.md); supersedes only identified earlier requirements.
- **E**: [HR03/04 bounded entry 9c047737b65ea8e5238e5dee9699afc0ec1fbfec](https://github.com/threeswordz/cinder-grind/blob/9c047737b65ea8e5238e5dee9699afc0ec1fbfec/docs/ERP-HR03-HR04-ENTRY-2026-11-29.md).
- **P**: [HR staged preparation](https://github.com/threeswordz/cinder-grind/blob/d517b88c9eff001fd829599eb638214896164f0f/docs/HR-PAYROLL-ENTRY-PREPARATION.md); historical pending labels overridden by O16/O17 where specified.
- **A**: [HR1-A privacy entry](https://github.com/threeswordz/cinder-grind/blob/d517b88c9eff001fd829599eb638214896164f0f/docs/HR1-A-ENTRY-CONTRACT.md), DEC-039, [#283](https://github.com/threeswordz/cinder-grind/issues/283).
- **C**: [coordinator first artifact](https://github.com/threeswordz/cinder-grind/issues/470#issuecomment-7251165044), [#470](https://github.com/threeswordz/cinder-grind/issues/470). Dependencies [#467](https://github.com/threeswordz/cinder-grind/issues/467), [#468](https://github.com/threeswordz/cinder-grind/issues/468). No assertion of successor integration.

T §§7.1,11.1 explicitly pay on the 5th/20th even on holidays: C's generic holiday-adjustment question is resolved by the primary source. Actual bank cutoff mechanics are not resolved. T §9 gives exact two distinct rounding tables: source-backed fixture expectations below replace C's pending readback; no runtime authority. O17 resolves allowance amounts, historical opening aggregate approach, welfare tracking and leave-policy statements, not their effective legal configuration. No Thai statutory law, statutory rates, or accountant certification has been obtained or represented. No real employees, accounts, salaries, approvals or rule versions are included.

## 2. Effective-dated rule matrix
Every row has jurisdiction TH, Company scope explicitly supplied (MKE/TCJ when authorized), source and evidence ID below. Version labels Rxx-prep-v1 are documentation identifiers ONLY; operational version, effectiveFrom/To, approval reference/time and verifier signoff are **UNSET** for every row. Source dates above are publication dates, not operative dates. No row is executable; no synthetic version is importable.
Status: REQ = recorded requirement, not activated; REVIEW = legal/accountant or policy reconciliation required; PAUSED = explicitly disabled/no formula. Verifier codes K=Koh, N=Nancy, B=Ben, X=external Thai accountant. K compiles; X verifies statutory inputs; N approves verified rules; K configures only after separate authority. Individual salary/allowance rights: K records, B approves, N acknowledges before use; final payroll approval N.

| ID / version suffix | Rule input / unit / basis | Source / requirement evidence | State / accountable verifier / approval |
|---|---|---|---|
| R01 | Inclusive 1–15, pay 20 same month; 16–actual month-end, pay 5 next month even on holiday; local calendar | T §7.1,11.1; E; F01–04 | REQ K/N; D01 bank mechanics |
| R02 | Monthly full eligible half = salary × 1/2; otherwise salary /30 × eligible days, not calendar month denominator | T §7.2; F05–08 | REQ K/N; D02 eligibility/rate changes |
| R03 | Daily wage × eligible actual minutes/480; normal work not rounded by R07/R08; worker actual last work vs office approved resignation date | T §7.3,19; F09–12 | REQ K/N; D02 classification |
| R04 | Office Sat/Sun and site Sunday rest; 08:00–17:00 with noon–13:00 break; common holiday calendar revision maintained K | T §§5–6; F13 | REQ K; D03 calendar |
| R05 | OT approved request revision plus actual approved time; missing != zero; excess requires K explanation, N considers batch; no pay based solely on request | T §8.1–2; E; F14–17 | REQ K/N/B; D04 HR02/03 integration |
| R06 | Reported daily average wage /8; monthly base /30/8; class-specific regular-day/holiday/holiday-OT multipliers and wage bases unresolved | T §8.3; E; F18 | REVIEW X/K/N; D05; reported example not law |
| R07 | OT remainder rounding: 0→0, 1–29→0, 30–55→30, 56–59→60 min; retain full hours and raw minutes | T §9; F19 | REQ K/N; D05 aggregation/effective legal review |
| R08 | Late remainder: 0→0, 1–35→30, 36–59→60; recorded deduction base monthly /30/8 or daily /8 × rounded hours; legal reconciliation first | T §9; F19–20 | REVIEW X/K/N; D05/D06 |
| R09 | Absence deduction based on absent time; leave paid/unpaid by approved type; no double-count with partial entitlement or lateness | T §§9,13–14; O17 §2; F21 | REVIEW X/K/N; D06 |
| R10 | Monthly position amount full on 20th, no reduction for holiday/leave; daily position actual eligible work minutes/480, no holiday entitlement, pay 5th/20th | T §10.2; F22 | REQ K/B/N; D02 |
| R11 | Telephone THB per month: Manager 2000; Head Foreman 1000; Foreman 300; Storekeeper 500; Pickup driver 300; Six-wheel driver 300; excavator not selected; once monthly on 5th | O17 §1; F23 | REQ K/B/N; D07 actual effective dates, proration/stacking |
| R12 | Vehicle care THB per month: Pickup driver 600; Six-wheel driver 1000; Excavator operator 1000; others not selected; once monthly on 5th | O17 §1; F23 | REQ K/B/N; D07 |
| R13 | Accommodation/food fixed per-person monthly entitlement split 50% on each pay date; included in slip | T §10.2; O17 §1; F24 | REQ K/B/N; D07 actual amounts/dates |
| R14 | Subsistence and attendance bonus paused; no other bonus selected; advances/loans/extra deductions excluded initial phase | O17 §1; T §10.2; F25 | PAUSED K/B/N; do not invent zero entitlement or resume |
| R15 | Annual/personal leave policy from T §14/E; sick/maternity/unpaid stated in O17 §2, notice rules and retrospective “should not exceed” two days; not executable statutory caps | T §§13–14; O17 §2; F21 | REVIEW X/K/N; D06; no guessed rejection |
| R16 | Social security accumulates by WORK month (both halves); remaining cap, highlight adjustment; employee/employer bases/rates/effective rules unset | T §15.1–2; F26–29 | REVIEW X/K/N; D08; no example rate/cap as law |
| R17 | Thai payroll tax withholding: applicable basis, allowances, cumulative annual method, withholding date, rates/thresholds/rounding and forms require dated accountant confirmation; do not inherit work-month basis | T §15.1,18; F28–29 | REVIEW X/K/N; D09 |
| R18 | Employee Welfare Fund: employee vs employer contributions separately and total, cumulative; remittance/arrears/refunds not selected | O17 §3; T §15.3; F30 | REVIEW X/K/N; D10 |
| R19 | Aggregate opening balances from employment incl pre-ERP when evidenced; cutoff/source/completeness; unknown != zero; no recreated periods | O17 §3; F31 | REQ K/X/N; D11 |
| R20 | THB, payslip and payout 2 decimals; exact intermediate values and satang final representation; component vs total rounding not selected | T §7.4; E; F32 | REQ K/X/N; D12 |
| R21 | Allocate wage/additions/employer contributions by actual Project hours incl small jobs; home Company pays; no posting | T §4.3; F33–34 | REQ K/N/accounting; D13 |
| R22 | Review/approval/transfer/correction chain, scoped maker/checker, no inferred substitution | T §11; P; A; F35–40 | REQ K/N/Porn; D14 |
| R23 | Thai HR-distributed masked payslip; approved bank transfer only; accountant approved export; separate wage and bank action rights | T §§12,17–18; O16/O17; F41–44 | REQ K/N/Porn; D15/16 |

Required future rule revision fields: ruleKey, jurisdiction, companyScope, effectiveFrom, effectiveToExclusive (proposed technical convention), effectiveDateBasis (work-date/pay-date/work-month as individually approved), ruleVersion, sourceReference and section, evidenceDigest, basis, unit, exact value/table, precision/roundingMode, accountableVerifier, verifiedAt, approvalReference, approvedAt, state. Draft values may be absent; an applicable missing, expired, overlapping, unverified or unapproved version blocks calculation. Never silently substitute latest, zero or another Company rule. Work date/pay date basis for each rate revision needs approval; historical frozen results retain original rule and evidence references. Dates in fixture cases do not authorize real start dates.

## 3. Synthetic calculation and denial fixtures
All amounts below invented for arithmetic only (except O17 published position allowance rates). IDs Fxx are proposed acceptance cases; **manually derived expected values, not executed tests or payroll evidence**. Synthetic identity namespace SYN- only; no live data. Amounts THB unless stated; actual inputs explicit. Expected outputs are base/intermediate calculations unless a complete synthetic case says otherwise. BLOCKED means no payable result, not zero.

| ID | Input | Expected output / invariant |
|---|---|---|
| F01 | 2027-02-01–15 | 15 calendar dates; pay 2027-02-20 even though Saturday |
| F02 | 2027-02-16–28 | 13 dates; pay 2027-03-05 |
| F03 | 2028-02-16–29 | 14 dates; pay 2028-03-05 even though Sunday |
| F04 | 2027-12-16–31 | 16 dates; pay 2028-01-05; no month/year drift |
| F05 | Monthly 30000, complete first half | 15000 |
| F06 | Monthly 30000, eligible all second half of Feb 2027/2028 | 15000 in each, not 13000/14000 |
| F07 | Monthly 30000, incomplete half, 3 verified eligible days | 3000 |
| F08 | Monthly 30000, Jan 20–31 eligible 12 days | 12000; distinguish full half from partial |
| F09 | Daily 800; 480 actual eligible minutes | 800 |
| F10 | Daily 800; 240 minutes | 400 |
| F11 | Daily 800; 181 minutes | exact 800×181/480 = 301 2/3; final rounding method pending D12; not rounded normal time |
| F12 | Daily 800; worker document end 20th but last verified work 17th | no wages inferred for 18–20; office approved end date distinct; missing evidence blocks |
| F13 | 08:00–17:00 schedule, noon break 60 min, ordinary full shift | 480 normal minutes; calendar snapshot distinguishes office Saturday from site Saturday |
| F14 | approved requested OT 120; actual missing | BLOCKED; requested is not actual |
| F15 | approved requested 120; approved actual 0 | actual 0, rounded OT 0; missing rule may still block entire pay batch |
| F16 | requested 120; actual 150; excess explanation absent | BLOCKED |
| F17 | same 150 actual; K reason and accepted revision | raw 150, rounded 150; monetary OT BLOCKED until class-specific rule approved |
| F18 | synthetic daily 800 /8; monthly 30000 /30/8 | hourly bases 100 and 125 as recorded arithmetic; no universal multiplier; holiday class requires verified rule |
| F19 | table below, each tested at 0 and 1 full preceding hours | distinct OT and late expectations, no mutation of raw ledger |
| F20 | monthly 30000; 80 actual late minutes -> 90 rounded; daily 800 same | candidate deduction magnitude 187.50 and 150.00, respectively; not authorized statutory deduction |
| F21 | approved paid vs unpaid leave vs missing approval; same missing work interval also marked late | classify once, no duplicate deduction; missing or conflicting payable classification BLOCKED; no statutory entitlement cap asserted |
| F22 | monthly position synthetic 1000, pay 20th; daily position 50, 240 minutes | 1000 on 20th (0 on 5th for this component only); 25 daily |
| F23 | eligible pickup, full monthly entitlement fixture, 5th vs 20th | telephone 300 + vehicle 600 = 900 on 5th, no second charge 20th; multiple roles/midmonth change BLOCKED pending D07 |
| F24 | synthetic accommodation 2000 and food 1000 monthly | 1500 each pay date; actual entitlement not inferred |
| F25 | attendance complete or absent; subsistence flagged | both components PAUSED, no calculated lines or inferred entitlement; no default bonus |
| F26 | synthetic cap 1000, prior half contribution 600, candidate 550 | allowed 400, adjustment 150; flag; cap is invented not Thai law; both halves tied to work month |
| F27 | prior 1000, candidate 100; next work month prior 0 | same-month remaining 0; next month independent, candidate 100 under same synthetic cap; not tax behavior |
| F28 | synthetic revision effective boundary 2027-03-01; date 2027-02-28 then 2027-03-01; explicitly work-date basis in fixture only | select distinct version for each date; approved historical result unchanged; missing/overlap BLOCKED |
| F29 | tax/SSO/welfare rule missing, unapproved, overlapping or expired | BLOCKED, no silent zero/default, no approved payroll or bank batch |
| F30 | dummy welfare employee 20, employer 30; known opening 100/200 | period total 50; cumulative 120/230/350; no remittance events |
| F31 | missing opening vs evidenced zero vs known 100 | unknown coverage label vs verified zero vs 100 with source/cutoff; never fabricate employment-to-date coverage |
| F32 | exact rational amount 1.005 THB; mixed component fractional satang | retain exact amount; payout 2 decimals required; expected rounding deliberately BLOCKED until D12 |
| F33 | actual project minutes 384/96 (home/site and small job); wages 800, additions 100, employer 50 | 80:20 allocation: 640/160, 80/20, 40/10; total 950; no journal/payment; home Company pays if cross-Company authorized |
| F34 | zero total minutes or 3 equal Projects, total 1 satang | denominator zero BLOCKED; residual allocation policy D13 pending; sum must equal exact final eligible allocation total |
| F35 | K maker and N checker; same actor both, or SYS_ADMIN only | distinct authorized maker/checker succeeds structurally; same actor denied absent explicit exception; admin only denied |
| F36 | approved unpaid batch with mistake | N returns, K creates reasoned successor revision, N reapproves; old approval cannot release successor |
| F37 | paid error +100, or retroactive rule change old 1000 new 1100 | original paid immutable; next-period proposed +100 adjustment linked to original revision, N approval required |
| F38 | synthetic approved 1000, successful paid 600, failed retry 400 | outstanding 400, retry only outstanding; no repeat payroll approval within same approved amount; replay cannot duplicate payment |
| F39 | stale attendance revision, overlapping cross-site minutes, mismatched employee/company, unapproved HR03 revision | BLOCKED; no guessed linkage |
| F40 | same idempotency key/same payload vs changed payload or two concurrent approval requests | original result replay vs conflict; one approval receipt, no overwritten audit |
| F41 | dummy slip, masked ID/bank, K scoped download vs site direct URL | correct Thai slip field set, site denied; no real file |
| F42 | approved dummy batch 700 + 300, row count 2 | total 100000 satang; wrong sum/count, changed bank revision or stale approval BLOCKED pending refreshed authorized snapshot |
| F43 | authorized MKE HR category but no TCJ, revoked session, wrong key/tamper | deny unauthorized cross-Company/private read, no plaintext/log/cache exposure |
| F44 | payroll-to-GL handoff and salary-free operational views | only approved aggregate cost references proposed, no individual salary/bank/private details leaked, no posting or second ledger |

F19 exact rounding table from T §9. Each row adds the respective remainder to full preceding hours; the 60-minute row is a whole-hour rollover, not a remainder. No interpolation. These are recorded company rules, not statutory approval.

| Raw minutes | OT minutes | Lateness minutes | Raw with 60 preceding | OT total | Late total |
|---:|---:|---:|---:|---:|---:|
| 0 | 0 | 0 | 60 | 60 | 60 |
| 1 | 0 | 30 | 61 | 60 | 90 |
| 29 | 0 | 30 | 89 | 60 | 90 |
| 30 | 30 | 30 | 90 | 90 | 90 |
| 35 | 30 | 30 | 95 | 90 | 90 |
| 36 | 30 | 60 | 96 | 90 | 120 |
| 55 | 30 | 60 | 115 | 90 | 120 |
| 56 | 60 | 60 | 116 | 120 | 120 |
| 59 | 60 | 60 | 119 | 120 | 120 |
| 60 | 60 | 60 | 120 | 120 | 120 |

Additional source examples 80 min -> OT 60 / late 90; 110 min -> OT 90 / late 120. Aggregation interval (per occurrence/day/period), seconds policy, legal treatment and effective approval remain D05/D06. Test negatives for negative/fractional unsupported minute input; do not reinterpret invalid data as zero.

## 4. Canonical input and immutable correction contract (proposed, no runtime)
HR02 is sole authoritative time writer (#467). HR03 (#468) supplies approved request/actual-time evidence referencing HR02; never parallel time ledger. Proposed snapshot includes Company, employmentEpisode and employee scoped identity, inclusive period, calendar revision, approved attendance/submission revision per site and source actual interval IDs including small-job and cross-Company attribution; approved HR03 request and actual/correction revision IDs where applicable; each rate/allowance/rule version, opening-balance evidence/cutoff, maker/checker receipt and content digest. Approval must bind exact snapshot plus component and totals digest. Preserve raw intervals and provenance. Reject missing required evidence, wrong Company/employment/date, stale approvals, overlapping intervals, ambiguous linkage or duplicated records. Unknown is not zero. No dependency on current mutable employee rate/profile for historic reconstruction.

Proposed states: draft calculation -> K review/submission -> N approval -> authorized Porn transfer preparation -> N transfer/evidence -> paid/part-paid/failed within approved limit. States describe requirements only, no implemented transitions. Paid amount immutable; retry/outstanding balance derived from successful payment receipts. N authorizes reopening closed period; unpaid returns create new reviewed revision; paid errors or retroactive rate changes create linked next-period adjustment, original never overwritten. Special manual adjustment: K records exact amount, reason and evidence, N approves; no generic unrestricted deduction. No self-approval substitution until explicit reconciled exception, duration, Company, scope and audit approved; do not discard source T §11.3. Bank record updates K only, notify authorized Porn, do not silently mutate already approved export. Proposed invalidation/refresh handling D15. All write paths eventually require durable replay, optimistic/concurrent version guard, atomic audit, scoped authorization and no sensitive values in audit. No payments or accounting posting here.

## 5. Synthetic export data contract (proposal, not bank/accountant layout)
Payslip logical payload (Thai presentation, HR distribution only; no employee payslip self-service): companyRef SYN-CO-A, employeeDummyRef SYN-EMP-A, employmentEpisodeRef SYN-EP-A, employeeCode SYN0001, dummy Thai display name "พนักงาน ทดสอบ", periodStart 2027-02-01, periodEnd 2027-02-15, payDate 2027-02-20, currency THB, maskedIdentity "***", maskedBank "***", workedDays/minutes, absence/late/leave breakdown, OT raw/rounded minutes and applicable approved rate, itemized earning/deduction codes and signed amounts in integer satang, gross/deductions/net, cumulative welfare employee/employer/total and coverage status, ruleVersion/evidence refs, attendanceRevision, approvedRequestRevision where applicable, calculationRevision and approvalReceipt. Example filename Slip-270220-SYN0001-พนักงาน ทดสอบ.pdf; no real identity. Deterministic safe filename, Unicode handling, sanitization and exact archived revision retrieval require future tests. No inferred YTD tax or periodic employer slip fields not selected by source.

Restricted bank logical payload separate from slip: companyRef, batchDummyRef SYN-BATCH-A, approvedRevision/receipt, payDate, currency, rowCount, totalSatang, per-row synthetic employee/payment refs, bankAccountDummyRef (SYN-BANK-A, deliberately not valid bank digits), approved transfer amount satang, authorized bank snapshot revision, idempotency/export digest. Example rows SYN-EMP-A 70000 and SYN-EMP-B 30000, total 100000; no actual account, routing or transfer instructions. Bank-specific format, encoding, headers/footers, file permissions, cutoffs and validation require D15. Do not export HR private documents or salary beyond necessary recipient/action. No real upload or payment.

Accountant logical handoff: approved Company/month, approved revision, required payroll/tax/SSO facts and source references, aggregate controls, restricted access and export digest. Actual Excel/PDF/forms, Thai filing calendar, tax basis and columns awaiting D09/D15. This schema is not a tax return or bank-ready file.

## 6. HR01 privacy readback and HR06 integration checklist
Proposed evidence reuse, not a claim of new execution:
- HRA-AC-001/007/009: immutable canonical Company employee code/employment history; rehire/transfer new scoped episode; no guessed person match; old references remain.
- HRA-AC-002/003/004/011: explicit persisted action AND target-Company/category; fixed roles; separate view/manage/approve/export; authorized K/N/B/Porn future wages only by approved scope; no implied access to full bank/identity; site Store/Foreman/Khaimook salary-free Project-scoped whitelist; deny list/search/direct ID/export/errors/caches; SYS_ADMIN alone no business rights. Revoked/inactive sessions deny; clear browser/cache when context changes.
- HRA-AC-005/006/012: protected canonical encrypted bytes/history, no plaintext temporary custody or filenames through generic routes; external key custody/version, wrong/missing key and tamper denial, scoped backup and actual nonempty restore readback. Do not commit keys, retained data or real salary.
- HRA-AC-008: replay and concurrent mutations guarded, audit atomic and reasoned. HRA-AC-010: no runtime posting by this prep. HRA-AC-013/014: reuse prior exact evidence only where applicable; stable independent review and technical gates coordinator-owned; retained grants and real-role readback separately controlled.
- HR06 only after HR02/03/04/05 stable integration; confirm complete canonical snapshot, one cost handoff contract, Company/Project scopes, payment/adjustment idempotency and end-to-end synthetic journeys; defer actual eight-role UAT to final integrated prototype per DEC-042. No grant/config/deployment now.

## 7. Unresolved decision register (only real gaps)
Each row OPEN unless PAUSED; assigned accountable *function* for review, not a claim of approval. Existing settled requirements not reopened. Deliverables are specific evidence needed to unblock the associated rules.

| ID | Needed decision/evidence | Accountable / dependency | Gate |
|---|---|---|---|
| D01 | Bank execution cutoff/holiday operational mechanics while preserving fixed pay dates | N/Porn, bank sample | HR05 export/payment |
| D02 | Dated individual rate/entitlement revisions, partial day eligibility/classification, mid-period change handling and termination evidence | K/B/N, source employee template | HR04 inputs |
| D03 | Verified annual/substitution holiday calendar version, exact operative dates | K | HR03/04 date classes |
| D04 | Canonical HR02 approved revision and HR03 approved request/actual-time linkage contract incl excess reason, stale revision/overlap handling | PB1/PB2 coordinator | HR04 integration |
| D05 | Accountant-dated OT normal/holiday/holiday-OT bases/classes/multipliers, averaging period, rounding legality and aggregation granularity; no 1.5 default | X/K/N | HR04 execution |
| D06 | Thai effective leave/pay and deduction law review: statutory maternity/paid portion, sick evidence, personal/annual leave/carryover, notice, absence/lateness legality, no duplicate deductions; reconcile company policy | X/K/N/Owner if conflict | HR03 entitlement/HR04 |
| D07 | Employee allowance effective dates, role mapping, actual position/accommodation/food amounts, midmonth proration, stacking, pay-date eligibility | K/B/N | HR04 allowances |
| D08 | Dated SSO eligibility, bases, rates, employee/employer caps, work-month aggregation and rounding incl rule changes | X/K/N | HR04 statutory |
| D09 | Thai payroll withholding calculation, year/pay-date basis, exemptions/allowances, rounding, PND1/accountant formats and deadlines | X/K/N | HR04/05 statutory |
| D10 | Welfare fund applicability/effective dates, bases, separate employee/employer rates/caps and rounding; no remittance/refund expansion | X/K/N | HR04 statutory |
| D11 | Actual aggregate opening evidence, cutoff, completeness per Company/employee; secure import reconciliation | K/X/N | HR04/05 start |
| D12 | Exact money rounding stage/mode, tie handling, negative corrections and residuals | X/K/N | HR04 arithmetic |
| D13 | Actual cost allocation recognition date, destination/account mapping, zero-hour/residual handling, intercompany and reversal; no duplicate posting | N/accounting coordinator | HR06/ACC successor |
| D14 | Explicit narrow Nancy-as-HR substitution approval or dual-control alternative, duration/scope, audit and approval exception; do not silently enable | Owner/N/K | HR04/05 approval |
| D15 | Actual bank/payslip/accountant sample layouts, encoding/cutoff, bank revision refresh and export authorizations; exact first pay period for both Companies, separate secured data/grant approval | N/Porn/K/X/Owner | HR05 release |
| D16 | Future wage-category view/download vs bank/payment action matrix, approved target-Company grants and HR01 protected record readback evidence | N/K/Owner/coordinator | HR01/05/06 activation |
| D17 | Subsistence and attendance bonus conditions remain PAUSED; no other bonus selected | Owner/K/B/N only if later explicitly resumed | not a current activation task |

Accountant evidence request: dated signed rule sheet for each D05/06/08/09/10/12 item, authoritative legal instrument/source URL and effective dates, bases/units/thresholds/rates/classification, example calculations including boundary/changeover, responsible verifier, approval receipt and version. No current statutory numeric values recorded in this preparation; authoritative Thai labour, Social Security Office and Revenue Department materials must be verified for the actual effective period by accountant and reconciled by N. Unverified cases block; this is not legal advice or certification.

## 8. Handoff and accounting of effort
Changes limited to this document on an isolated docs branch, no PR, CI dispatch, runtime/schema/module changes, statutory configuration, retained grants, actual posting, production or human acceptance. Four baseline workflow push filters exclude docs-pb4-* (validate.yml main/vfull-*, validate-branch.yml v*, two explicit UOM branch names); do not open PR without coordinator. Fixture expectations are static/manual arithmetic and assertions, not executed CI. Conditional package estimates per #470 unchanged: HR01 30→30h, HR04 75→75h, HR05 30→30h, HR06 30→30h, total 165→165h, verified runtime retirement 0h. No additional scope estimate or self-approved forecast change. Coordinator alone integrates, decides validation and reconciles #414. PB4 preparation handoff ready for review; runtime activation remains blocked by verified rule and policy decisions above.
