# Accounting consolidated development branch — 22 December 2026 SGT

Development tracking only; the canonical rolling hours ledger remains on the designated docs-only branch. **436.5h governed = 385.5h defined + 51h preserved contingency; Accounting 135.5h. No forecast retirement.** Starting tree: reviewed PR #545 head `ffae35c158273e7d2953920ddb1a6013903f78c7`, tree `8e5ea27e284e258514ba56e9b7d254459b0ea2e7`; protected main `2ba027602c66aebba16550b2e706781cf7915197`. #545 remains untouched and requires exact Owner authorization. This ordinary development branch is stacked on its reviewed tree; forward-reconcile after governed predecessor integration. No production deployment, real grants, statutory rule or live GL activation.

| Package | Development status and next functional exit |
| --- | --- |
| ACC-01 General ledger | Existing balanced immutable THB draft/post/reversal/trial-balance path is disposable only under #469. Actual operational posting remains held for an approved chart, source-event posting rules, effective dates/opening balances, and scoped maker/checker permissions. Do not remove the test fence or grant roles implicitly. |
| ACC-02 AP | Existing operational invoice preparation/approval and outstanding balances; new multi-source payable draft can allocate exact amounts against multiple eligible same-supplier invoices atomically. Remaining: approved mismatch/hold and correction decisions, complete posting and operational acceptance. |
| ACC-03 AR | Existing invoice/confirmed issuance and receipts; new multi-source customer receipt draft against eligible same-customer invoices; existing approval workflow remains unchanged. Remaining: full billing/collection workflow decisions, operational posting and acceptance. |
| ACC-04 Payments/settlement | New end-to-end split allocated-draft command, scoped UI and immutable retry. Native AP and AR fixture covers later-member failure, no partial draft/reservation/audit/sequence, replay, scope, permissions, maker-checker and per-invoice approved balances; extended Chromium fixture covers actual form and lost response. Native/Chromium execution pending. Existing bank intake is not verified bank execution; cheque/settlement authority and bank matching/disposition policy remain gated. |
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
- [ ] Native PostgreSQL and real Chromium execution on an admitted exact candidate.
- [ ] Ordinary branch CI compile/typecheck and focused tests.
- [ ] Subsequent consolidated source, final exact full CI, independent DEC-022, exact Owner authorization and DEC-053 before any governed effort retirement.

No package is declared complete based on this branch. Policy-dependent work remains fail-closed; implementation may continue independently on permitted workflows. See #414 and approved decisions/role requirements for governing source authority.
