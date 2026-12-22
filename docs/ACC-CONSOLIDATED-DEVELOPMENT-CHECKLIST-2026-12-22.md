# Accounting consolidated development branch — 22 December 2026 SGT

Development tracking only; the canonical rolling hours ledger remains on the designated docs-only branch. **436.5h governed = 385.5h defined + 51h preserved contingency; Accounting 135.5h. No forecast retirement.** Starting tree: reviewed PR #545 head `ffae35c158273e7d2953920ddb1a6013903f78c7`, tree `8e5ea27e284e258514ba56e9b7d254459b0ea2e7`; protected main `2ba027602c66aebba16550b2e706781cf7915197`. #545 remains untouched and requires exact Owner authorization. This ordinary development branch is stacked on its reviewed tree; forward-reconcile after governed predecessor integration. No production deployment, real grants, statutory rule or live GL activation.

| Package | Development status and next functional exit |
| --- | --- |
| ACC-01 General ledger | Existing disposable path remains fenced under #469. Owner authorized development of the configurable operational GL engine on 22 December SGT. New unmounted approved-payment event writer consumes explicit, effective-dated, maker/checker-attested manifests pinned to immutable GL rule revisions; operational activation remains held for approved rules, chart, opening balances, persistent policy provisioning, protected writer admission and real permission grants. No implied financial decision. |
| ACC-02 AP | Existing operational invoice preparation/approval and outstanding balances; new multi-source payable draft can allocate exact amounts against multiple eligible same-supplier invoices atomically. Remaining: approved mismatch/hold and correction decisions, complete posting and operational acceptance. |
| ACC-03 AR | Existing invoice/confirmed issuance and receipts; new multi-source customer receipt draft against eligible same-customer invoices; existing approval workflow remains unchanged. Remaining: full billing/collection workflow decisions, operational posting and acceptance. |
| ACC-04 Payments/settlement | New end-to-end split allocated-draft command, scoped UI and immutable retry. Native AP and AR fixture covers later-member failure, no partial draft/reservation/audit/sequence, replay, scope, permissions, maker-checker and per-invoice approved balances; extended Chromium fixture covers actual form and lost response. Prior exact-head native and Chromium evidence recorded in #414. Existing bank intake is not verified bank execution; cheque/settlement authority and bank matching/disposition policy remain gated. |
| ACC-05 Tax | Existing bounded disposable tax evidence and WHT review binding; actual effective-dated Thai VAT/WHT rules, tax point, evidence and filing authority/account mappings require approved accountant policy. No statutory computation or filing enablement. |
| ACC-06 Assets | Existing reviewed disposable depreciation draft/preservation boundary. Actual register activation, depreciation method/useful lives/residual value/start conventions and posting authorization remain held where not approved. |
| ACC-07 Payroll accounting | Existing reviewed aggregate payroll journal draft and confidential employee-level source; actual payable payroll and ledger mapping/period authority depend on HR-04/05 and reviewed posting rules. |
| ACC-08 Close | Existing disposable same-snapshot TB/P&L and reviewed lock; actual periods, opening balance, posting and close authorities are required before live financial close/accountant handoff. |

## Batch 1 — split allocated payment/receipt draft (ACC-02/03/04 shared, credit once only)

- [x] Source implementation: separate strict decimal-string endpoint; 2–25 distinct, same-type sources, exact satang total, order-independent command hash, existing per-source transaction locks and capacity checks, one Payment number and atomic allocation/audit; no automatic submit, approval, posting or bank instruction.
- [x] React workflow: select distinct current scoped sources and exact amounts, retain immutable draft/allocations/key across uncertain result, enforce existing create/edit/view requirements and reset on scope change.
- [x] Local focused: 7/7 API normalization + UI selection/legacy transaction tests; 7/7 immutable creation custody tests (Node TS resolution for the historical JS import).
- [x] Exact native Finance regression and Chromium journeys implemented and registered in existing suites; focused role UI glob includes split validation.
- [x] Focused native concurrency scenario added to the registered disposable Accounting stage: competing splits, exactly one winner, unchanged retry, retained ceiling, permission and Project denial, approved AP balances and no GL effects.
- [x] Prior exact-head focused native PostgreSQL + Chromium run 50990304094, job 157419038155, passed (candidate 21830f8c5cbfdc21f24f3885ff015e0e0c959eea).
- [x] Prior exact-head focused workflow 50990221162 passed (18/18).
- [ ] Subsequent consolidated source, final exact full CI, independent DEC-022, exact Owner authorization and DEC-053 before any governed effort retirement.

No package is declared complete based on this branch. Policy-dependent work remains fail-closed; implementation may continue independently on permitted workflows. See #414 and approved decisions/role requirements for governing source authority.

## Batch 2 — configurable operational GL payment-event writer (ACC-01/02/03/04)

- [x] Shared canonical approved-payment and independent invoice-side allocation census, exact source/approval evidence reconciliation; existing disposable wrapper remains test-only, previous pin contract retained.
- [x] Explicit trusted server-composed immutable, effective-dated and Project-scoped policy manifests with distinct preparer/approver, no default mapping, reject overlap, SHA-256 anchored to a matching existing immutable GL rule revision (no synthetic mapping). Explicit fixture accounts and payment-date basis only; no accounting rule is approved by this implementation.
- [x] Preview and separately permission-fenced canonical journal post within live-authorization serializable transaction; source maker cannot post; exact review pin and durable unique economic event; two balanced same-Company/Project THB lines; seal and audit atomically; exact replay only. No bank clearance, cancellation or reversal asserted.
- [x] Focused local 17/17 contract and existing source-preview regression tests.
- [x] Exact corrected candidate `149ec13ad3f00b6f58ea33921ad0c3919737c48b`, tree `d1543cd2445c7fac27dfe093fe70467595d1bf74`: focused branch run 50996029869 job 157437617263 PASS; native Accounting run 50996083884 job 157437792107 PASS with `ACC01_OPERATIONAL_GL_POSTING_NATIVE_PASS` and retained split allocation concurrency marker. Initial strict initialization failure was corrected forward; original failed runs 50995694137 / 50995822870 were not rerun unchanged. Local source and ledger boundary regressions 24/24. Native explicitly provisioned disposable permissions and rules only; proved sealed journal, exact replay, stale review/grant/isolation denial, source maker denial, immutable lines and closed-period replay.
- [ ] Operational activation remains held: no controller/module wiring, production manifest, policy administration/provisioning, protected database writer admission, real role grants or policy-approved event expansion. Native test is not release admission. Additional event types, operational UX, ledger reports/close, accountant approval and final integration remain outstanding.

## Batch 3 — atomic approved-payment journal batch (ACC-01/02/03/04)

- [x] Selected distinct 2–20 payment events within one Company, Project and GL period; stable review pin covers all member source/rule review pins, exact gross THB totals, no implicit accounts. Post all reviewed journals and receipt evidence in one live-authority serializable transaction. Standalone or partially existing postings cannot be mistaken for a full batch replay.
- [x] Implemented native AP + AR operational source workflow, matched explicit disposable account mappings and exact debit/credit lines, audit-induced later-member rollback, replay, grant denial and stale review denial. No real rule or role activation.
- [x] Local focused 25/25 policy, settlement and ledger-boundary regressions.
- [ ] Exact ordinary focused CI and native PostgreSQL execution of Batch 3.
