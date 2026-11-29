# ACC-02–08 decision-ready implementation entry contracts — 29 November 2026 SGT

Owner-authorized preparation only: [#469 instruction](https://github.com/threeswordz/cinder-grind/issues/469#issuecomment-7252632568). Frozen operational source d517b88c9eff001fd829599eb638214896164f0f; planning source 13549fe74d818c526a2fdac5cd3029a21c7f8540 (ERP-ACC01-ENTRY, itemized 60-package roadmap, DEC-047/054 overlay). Integrated ACC01 source 080fdcbbb6ffd804ea8b5e2805b5349d1d0a3437; PR474 observed edac2c99ce023c9098f59a485e4a060efaca20f3 (read-only, not admission). Reuse native 46223458747/141223112229, HTTP 46224941324/141227761423, browser 46229516454/141241964922, locale/Project 46230944163/141246364566; do not repeat. Prior exact evidence is not proof of new successor behavior. No runtime entry, grants, statutory activation, actual posting or Production. Proposed implementation path names below reserve no actual write authority.

## Shared event contract — coordinator decision/implementation ownership
One Company-scoped immutable event per canonical source transition, never mutable document text, caller-supplied actor or report row. Proposed identity tuple (Company, event type, immutable source ID, source revision/transition evidence ID); immutable rule revision, posting date, THB integer satang, normalized ordered lines, source links and payload digest. Use unique DB constraint, serializable transaction and canonical AuditService with same tx; identical replay returns original, changed facts conflict, concurrent duplicate yields one committed journal, rollback no partial audit/source/ledger. Corrections create separately authorized linked balanced reversals or successor events, never edit posted lines. Closed period rejects new event; historical exact replay policy preserves existing receipt. Drafts never affect balance. No tax/rounding/opening assumption or cross-Company settlement. Live actor authorization, active employee and canonical ProjectAccessService intersection, explicit Company scope, no implicit SYS_ADMIN authority. Reports may expose only approved dimensions; restricted source salary/attachments never leak. Existing Finance/DirectCost/stock sources canonical, do not replace them or double-count. Synthetic adapters only after applicable predecessor, source/rule decision and explicit bounded entry gates. No inferred permission grants or activation. Exact current synthetic service is not an operational public posting API.

## Ownership and conditional backlog
A ACC-02/03 118h; B ACC-04 75h; C ACC-05/06 96h; D ACC-07/08 64h. Total 353h, unchanged, not additive to overall forecast. Per-package hours in manifest are the existing roadmap estimates, not labor or new commitments. Coordinator is sole writer of shared schema/migrations/event interfaces, permission catalog, registration, shared validation and #414 forecast; PB4 owns HR04/05, PB5 owns #245, PB6 security/hosting and PB7 intake/UAT. No competing writers or source changes. Lane paths are proposals pending coordinator admission. Source inventory uses frozen main unless explicitly integrated ACC01; no new source extraction from retained data.

## ACC-02 — lane A, 63h conditional
**Dependencies:** ACC-01.
**First bounded slice:** Read-only approved matched supplier-invoice evidence snapshot; derive candidate liability event from immutable approval and item source facts; hold mismatches. No credit/settlement activation.

| Existing source path | Read/transition anchors |
|---|---|
| `apps/api/src/finance/finance.service.ts` | createInvoice/addLine/submit/approve/revalidateInvoiceSources/claimReplay |
| `apps/api/src/subcontracts/subcontracts-certification.service.ts` | financeReference/approveCertification/reverseCertification |

Models/source references: SupplierInvoice, SupplierInvoiceItem, SubcontractCertification, PurchaseOrderLine, GoodsReceiptItem. Proposed event: AP_RECOGNIZED: SupplierInvoice.id + immutable final approval evidence; credit/reversal uses separately approved correction identity linked to original, not invoice edits. Certification event belongs here only for recognition, not payment.

Proposed mapping boundary: Proposed symbolic Dr expense/asset/GR clearing as accountant determines; Cr AP. No automatic double counting DirectCostPosting, GR or subcontract certification.

Business decisions / evidence before activation:
- Accountant/Nancy approve recognition and GR clearing versus expense, COA, tax/gross basis, source quantities and price tolerance (none inferred), credit/correction policy and evidence.
- Porn/Jai confirm source correction evidence and hold release; Nancy remains AP approval.

Proposed isolated paths (not created): `apps/api/src/accounting/successors/ap/`, `apps/web/src/accounting/successors/ap/`. Coordinator reserves shared paths and source transitions; no lane independently changes the existing Finance service or canonical HR/GL.

Acceptance vectors (proposed, not executed against runtime):
| ID | Class | Expected |
|---|---|---|
| ACC-02-MATCHED | POSITIVE | Approved matched invoice 100.01 THB produces one proposed liability event, exact balanced 10001 satang; no operational mutation. |
| ACC-02-HOLD | DENIAL | Quantity/price discrepancy, missing approved PO/GR or missing correction evidence => no candidate recognition/release. |
| ACC-02-REPLAY | REPLAY | Same immutable approval/source snapshot => same key; changed amount under same key => conflict. |
| ACC-02-ROLLBACK | ROLLBACK | Injected audit/ledger failure leaves no event/journal; source invoice unchanged. |
| ACC-02-CREDIT | DENIAL | Credit without separate approved correction identity/original relation => hold; no invoice overwrite. |

## ACC-03 — lane A, 55h conditional
**Dependencies:** ACC-01.
**First bounded slice:** Explicit Ben work-confirmation evidence to one Porn issuance candidate; reconcile FIN-013 approved-only current read contract before implementing recognition. Do not bypass existing approval or add second billing approval.

| Existing source path | Read/transition anchors |
|---|---|
| `apps/api/src/finance/client-invoice.service.ts` | create/submit/approve/accountsReceivable/retainedDecisionEvidence |
| `apps/api/src/budget/customer-boq.service.ts` | history/decide |
| `apps/api/src/cost-control/project-variation.service.ts` | approve/createReversal |
| `apps/api/src/finance/retention.service.ts` | list |

Models/source references: ClientInvoice, ClientInvoiceItem, ClientReceiptAllocation, CustomerBoqVersion, ProjectVariation. Proposed event: AR_ISSUED: ClientInvoice.id + immutable issuance receipt tied to Ben-confirmed work/contract instalment and approved VO. Receipts belong ACC-04; no duplicate receivable for billing and invoice.

Proposed mapping boundary: Proposed Dr AR / Cr approved revenue and separately approved tax components; contract-specific retention as accountant directs; receipt allocation does not recognize revenue again.

Business decisions / evidence before activation:
- Owner/Nancy/Porn confirm state transition/actor configuration resolving FIN-013 versus DEC-047 immediate AR on issuance; missing ACC14 verifier and ACC16 actor wording must be recovered.
- Accountant approves recognition, contract-specific retention base/rate/rounding, discounts/tax, credit-note and other-income treatment. Quotation approval by Nancy retained; borrowing not revenue or company lending.

Proposed isolated paths (not created): `apps/api/src/accounting/successors/ar/`, `apps/web/src/accounting/successors/ar/`. Coordinator reserves shared paths and source transitions; no lane independently changes the existing Finance service or canonical HR/GL.

Acceptance vectors (proposed, not executed against runtime):
| ID | Class | Expected |
|---|---|---|
| ACC-03-ISSUE | POSITIVE | Ben-confirmed 250.05 THB issuance by Porn yields one AR candidate immediately; no repeated approval. |
| ACC-03-UNCONFIRMED | DENIAL | Missing Ben confirmation, wrong actor, unapproved VO/quotation or duplicate instalment => no issue event. |
| ACC-03-REPLAY | REPLAY | Same issuance receipt yields same identity; different amount for same key conflicts. |
| ACC-03-ROLLBACK | ROLLBACK | Failure between issuance evidence and journal leaves no partial entry; source transition rollback if atomic design approved. |
| ACC-03-RETENTION | DENIAL | No universal percentage/base or tax assumption; absent contract rule blocks retention-bearing candidate. |

## ACC-04 — lane B, 75h conditional
**Dependencies:** ACC-01, ACC-02, ACC-03.
**First bounded slice:** Read-only exact allocation and channel evidence snapshot, distinguish approval/execution/clearance from current APPROVED/CANCELLED state. First synthetic settlement and linked failure reversal only after rule approval.

| Existing source path | Read/transition anchors |
|---|---|
| `apps/api/src/finance/payment.service.ts` | create/addAllocation/submit/approve/cancel/assertTargetCapacity/claimReplay |
| `apps/api/src/finance/cash-flow.service.ts` | portfolioProjectCashFlows/projectCashFlow |
| `apps/api/src/finance/retention.service.ts` | list |
| `apps/api/src/subcontracts/subcontracts-certification.service.ts` | financeReference/reverseCertification |

Models/source references: Payment, SupplierPaymentAllocation, ClientReceiptAllocation, SubcontractPaymentAllocation, RetentionLedgerEntry. Proposed event: SETTLEMENT_EXECUTED: Payment.id + immutable execution/clearance evidence + allocation IDs; FAILED_SETTLEMENT: unique Porn-confirmed failure evidence, linked to original. One payment journal per event, not one per report/approval.

Proposed mapping boundary: Proposed outbound Dr AP/subcontract payable Cr bank/cash, inbound Dr bank/cash Cr AR; explicit unallocated/advance/retention/WHT only with approved accounts; failure reverses exact original allocated satang once.

Business decisions / evidence before activation:
- Porn confirms failed transfer/returned cheque and restores AP; Nancy checks monthly reconciliation (Porn 1st), approves payments; Ben cheque signature. No extra Nancy failure approval.
- Accountant/Nancy confirm recognition point per channel, evidence stages, cash/bank clearing and reconciliation cutoffs, payment limits, refunds/advances, residuals and partial allocation. #245 allocation/XP-D01 owned PB5; no overlap.
- Known regular 15th/month-end, complete docs 7 working days before; holiday/out-of-cycle and additional partial requests unresolved. Separate MKE/TCJ petty-cash limits and narrow exceptions retained.

Proposed isolated paths (not created): `apps/api/src/accounting/successors/settlement/`, `apps/web/src/accounting/successors/settlement/`. Coordinator reserves shared paths and source transitions; no lane independently changes the existing Finance service or canonical HR/GL.

Acceptance vectors (proposed, not executed against runtime):
| ID | Class | Expected |
|---|---|---|
| ACC-04-ALLOCATED | POSITIVE | Payment 100.01 split 60.00+40.01, no residual, one settlement event, exact THB. |
| ACC-04-CAPACITY | DENIAL | Over-allocation, foreign target, missing channel evidence, mere approval without required execution => hold. |
| ACC-04-REPLAY | REPLAY | Same execution/clearance evidence returns original; altered allocation conflicts. |
| ACC-04-ROLLBACK | ROLLBACK | Injected failure leaves allocation/source balances unchanged and no partial journal. |
| ACC-04-FAILED | POSITIVE | Porn-confirmed returned cheque reverses exact 100.01 and restores AP once; second failure replay no double restoration. |
| ACC-04-CROSS | DENIAL | Cross-Company or unapproved #245 cross-Project split cannot be silently enabled. |

## ACC-05 — lane C, 60h conditional
**Dependencies:** ACC-01, ACC-02, ACC-03, ACC-04.
**First bounded slice:** Dated accountant-approved tax rule registry and synthetic input/output evidence projection; no rates or filing assumptions; no statutory activation.

| Existing source path | Read/transition anchors |
|---|---|
| `apps/api/src/finance/finance.service.ts` | getInvoice/accountsPayable |
| `apps/api/src/finance/client-invoice.service.ts` | get/accountsReceivable |
| `apps/api/src/finance/payment.service.ts` | get |
| `apps/api/src/finance/retention.service.ts` | list |

Models/source references: SupplierInvoice, ClientInvoice, Payment. Proposed event: TAX_FACT: immutable source invoice/payment evidence ID + component + rule revision/effective date; distinct correction identity linked to source. Tax component included once in originating journal, not duplicated by report export.

Proposed mapping boundary: Symbolic input/output VAT, WHT payable/receivable and settlement components only after approved mapping; do not derive rates from payment totals.

Business decisions / evidence before activation:
- Thai accountant supplies current effective-law sources, dated rates/exemptions/tax point, VAT base, WHT applicability, rounding, certificate numbering, periods, correction rules, signed report/form templates; Nancy approves accounting configuration.
- Porn supplies document evidence. Accountant checks/filing and tax payable advice; no direct ERP login; no fabricated statutory values.

Proposed isolated paths (not created): `apps/api/src/accounting/successors/tax/`, `apps/web/src/accounting/successors/tax/`. Coordinator reserves shared paths and source transitions; no lane independently changes the existing Finance service or canonical HR/GL.

Acceptance vectors (proposed, not executed against runtime):
| ID | Class | Expected |
|---|---|---|
| ACC-05-DATED | POSITIVE | Synthetic rule revision with explicitly supplied components 100.01+7.00=107.01; exact arithmetic only, 7.00 is fixture amount not a rate. |
| ACC-05-NO_RULE | DENIAL | Missing effective rule, ambiguous tax base or expired revision => hold, never default to zero or guessed rate. |
| ACC-05-REPLAY | REPLAY | Same source/component/revision deduplicates; changed payload conflicts. |
| ACC-05-ROLLBACK | ROLLBACK | Failed journal or certificate export does not mark tax fact posted or filed. |
| ACC-05-CORRECTION | DENIAL | Historical rule not overwritten; new correction must reference original and approved revision. |

## ACC-06 — lane C, 36h conditional
**Dependencies:** ACC-01.
**First bounded slice:** Read-only CG##### registered asset evidence to proposed depreciation schedule for one synthetic asset, with approved cost/date/life/residual supplied; no valuation defaults.

| Existing source path | Read/transition anchors |
|---|---|
| `apps/api/src/equipment/equipment-asset-register.service.ts` | read/set/scoped/versions |
| `apps/api/src/equipment/equipment.service.ts` | operational equipment source |
| `apps/api/src/cost-control/direct-cost.service.ts` | create/approve/createReversal |

Models/source references: Equipment, DirectCostPosting. Proposed event: DEPRECIATION_PERIOD: Equipment.id + immutable asset accounting basis revision + fiscal period ID; linked correction/reversal event, no overwrite of Jai register. Disposal source must be separately approved.

Proposed mapping boundary: Proposed Dr depreciation expense Cr accumulated depreciation; cost/asset disposal mapping separately approved. Operational equipment assignment is not a financial posting.

Business decisions / evidence before activation:
- Jai owns operational register; Nancy owns depreciation; accountant supplies capitalization threshold, acquisition/ready date, basis, method/useful life/residual, prorating, disposal/impairment and rounding; approve periods and opening asset evidence.
- No actual cost or depreciation from CG number alone.

Proposed isolated paths (not created): `apps/api/src/accounting/successors/assets/`, `apps/web/src/accounting/successors/assets/`. Coordinator reserves shared paths and source transitions; no lane independently changes the existing Finance service or canonical HR/GL.

Acceptance vectors (proposed, not executed against runtime):
| ID | Class | Expected |
|---|---|---|
| ACC-06-SCHEDULE | POSITIVE | Explicit synthetic approved basis 120.00 and fixture allocation 12.00 for one period; balanced 1200 satang and immutable basis. |
| ACC-06-MISSING | DENIAL | Missing basis/life/method or foreign/unregistered asset => no candidate; no inferred default. |
| ACC-06-REPLAY | REPLAY | Same asset/basis/period one event, changed amount conflicts. |
| ACC-06-ROLLBACK | ROLLBACK | Failed audit/ledger leaves no depreciation entry and no change to asset register. |
| ACC-06-CLOSE | DENIAL | Locked period or attempted duplicate depreciation after asset correction => hold/linked correction only. |

## ACC-07 — lane D, 30h conditional
**Dependencies:** ACC-01, HR-04, HR-05.
**First bounded slice:** Restricted synthetic approved payroll summary adapter contract only; await HR04/05 exact approved payroll run and allocation source, no parallel payroll formula or source schema ownership.

| Existing source path | Read/transition anchors |
|---|---|
| `apps/api/src/cost-control/direct-cost.service.ts` | assertDimensions/create/approve/createReversal |
| `apps/api/src/accounting/synthetic-ledger.service.ts` | integrated PR source: preview/saveDraft/postDraft/reverse/balance |

Models/source references: DirectCostPosting, GlJournal, GlJournalLine. Proposed event: PAYROLL_APPROVED: immutable approved HR payroll run/revision ID + Company + accounting period; settlement separately identified, corrections linked; summary excludes employee-level identity/salary outside approved audience.

Proposed mapping boundary: Proposed Dr payroll expense by authorized Project/cost dimension Cr payroll liability; settlement/withholding only approved mappings. No double count from DirectCostPosting or individual attendance.

Business decisions / evidence before activation:
- PB4 owns D01–17 payroll rules/approval and synthetic pay vectors; HR source owners must publish exact approved run/revision, allocation, correction and privacy contract; accountant/Nancy approve GL accounts and recognition.
- Payroll processor/checker and permitted salary-visible actors remain as approved HR policy, not inferred from Finance role; no pay rates or statutory formulas in this lane.

Proposed isolated paths (not created): `apps/api/src/accounting/successors/payroll-gl/`, `apps/web/src/accounting/successors/payroll-gl/`. Coordinator reserves shared paths and source transitions; no lane independently changes the existing Finance service or canonical HR/GL.

Acceptance vectors (proposed, not executed against runtime):
| ID | Class | Expected |
|---|---|---|
| ACC-07-SUMMARY | POSITIVE | Synthetic approved aggregate 200.03 THB, authorized dimensions sum exactly 20003 satang; no employee/salary detail in GL evidence. |
| ACC-07-PRIVACY | DENIAL | Unapproved run, missing allocation, cross-Company or unauthorized salary drilldown => deny. |
| ACC-07-REPLAY | REPLAY | Same immutable approved run/period one event; changed payload conflicts. |
| ACC-07-ROLLBACK | ROLLBACK | Failure leaves HR approved run immutable, no partial ledger/cost posting. |
| ACC-07-CORRECT | DENIAL | New payroll correction cannot overwrite prior journal or silently reclassify source. |

## ACC-08 — lane D, 34h conditional
**Dependencies:** ACC-01, ACC-02, ACC-03, ACC-04, ACC-05, ACC-06, ACC-07.
**First bounded slice:** Read-only period tie-out from canonical posted lines and operational subledgers, immutable close checklist/export manifest. Existing ACC01 lock retained; no reopening policy inferred.

| Existing source path | Read/transition anchors |
|---|---|
| `apps/api/src/accounting/synthetic-ledger.service.ts` | integrated PR source: balance/journals/journalBySource/lockPeriod |
| `apps/api/src/reporting/reporting.service.ts` | portfolioSignals/procurement/projectEngineer |
| `apps/api/src/finance/cash-flow.service.ts` | projectCashFlow/portfolioProjectCashFlows |
| `apps/api/src/finance/retention.service.ts` | list |

Models/source references: GlPeriod, GlJournal, GlJournalLine, RetentionLedgerEntry. Proposed event: PERIOD_CLOSE: Company + GlPeriod.id + immutable approved close checklist digest; EXPORT: close/checklist revision + artifact manifest. Reports/exports never create a journal. Any approved adjustment uses canonical linked event.

Proposed mapping boundary: No new Dr/Cr for reporting; posted journals only; exact opening/period movement/closing tie-out using approved opening source. Financial statements need accountant-approved classification and presentation.

Business decisions / evidence before activation:
- Porn prepares/records GL; external accountant checks corrections and prepares statements, monthly/on-request Excel/PDF/original files; no direct login or CSV/API mandate.
- Nancy/accountant approve fiscal dates, opening balances, close checklist, materiality, reconciliation signoff, export templates, privacy redaction and reopening/correction policy; no fabricated balance or signed acceptance.

Proposed isolated paths (not created): `apps/api/src/accounting/successors/close-report/`, `apps/web/src/accounting/successors/close-report/`. Coordinator reserves shared paths and source transitions; no lane independently changes the existing Finance service or canonical HR/GL.

Acceptance vectors (proposed, not executed against runtime):
| ID | Class | Expected |
|---|---|---|
| ACC-08-TIE | POSITIVE | Posted debit/credit 123.45 each, draft excluded, source and subledger differences explained; no reporting journal. |
| ACC-08-CLOSE_DENIAL | DENIAL | Unreconciled balance, missing approved opening/close evidence or unauthorized actor => no close/export approval. |
| ACC-08-REPLAY | REPLAY | Identical close/export manifest yields same immutable receipt; altered content conflicts. |
| ACC-08-ROLLBACK | ROLLBACK | Export failure does not lock period or mark external handoff complete. |
| ACC-08-LEAK | DENIAL | Cross-Company or restricted payroll detail in export blocked; attachment originals permission checked. |

## Entry and evidence gates
1. Coordinator binds exact accepted predecessor and actual business decision receipts, identifies smallest allowed scope and single writer. Current full PR474 and retained recovery/independent review remain coordinator-owned; no gate bypass.
2. For each candidate, run only affected source/ledger/security/native HTTP/browser/forward migration checks after implementation and scope admission; reuse unchanged receipts. Test exact satang, duplicate concurrent event, changed replay, foreign Company/Project, revoked roles, locked period, reversal and forced rollback, immutable source/audit, historical preservation; no real accounts/data/grants.
3. Independent stable review and applicable release gates, then human UAT/accountant signoff and separate Production authority. No successor claimed ready merely because preparation is complete.

## Preparation verification
Seven unique packages, exact 353h split, distinct proposed path prefixes, each package has positive/denial/replay/rollback vectors and source paths verified against frozen main or observed integrated PR tree. 59 standalone structural assertions executed in authoring environment; these are contract checks, NOT application/DB/browser/business acceptance. 36 proposed vectors not executed as runtime tests. No CI or duplicate earlier preparation. No forecast credit: 353h remains conditional; release exit allowance remains coordinator-owned. Unresolved actual mappings, accounting decisions, predecessor/recovery/review gates remain entry blockers.
