# PB4 offline synthetic oracle — evidence and handoff (29 Nov 2026 SGT)
Scope: [#470 acceleration](https://github.com/threeswordz/cinder-grind/issues/470#issuecomment-7252102529), [#414 coordinator](https://github.com/threeswordz/cinder-grind/issues/414#issuecomment-7252097524). Parent d6e5de52c2527cd410cdedb1163eb6af0f9548e5; frozen main d517b88c9eff001fd829599eb638214896164f0f. Original source pins and exact F01–44 expected results in [PB4 matrix](../ERP-PB4-HR04-HR05-PAYROLL-READINESS-2026-11-29.md). Source IDs T/O17/E/A/D/F retain meaning there.

Standalone fixture suite: `node docs/pb4-payroll-preparation/synthetic-oracle.mjs`. Pure JS, exact BigInt rational arithmetic, UTC date-only calculation, no import, dependencies, network, database, payroll runtime, statutory rate, real grant, payment, schema or shared driver. The only money conversion refuses nonintegral satang; no final component aggregation or rounding decision is made. Rule selector accepts explicitly synthetic version references only; selection does not establish legal validity or authorization. No payroll engine or importable rules. Synthetic cap is invented; never a statutory value. For F19 the table is the T §9 business requirement, not legal certification.

## Source-to-vector mapping and scope
| Vector IDs | Source in matrix | Oracle evidence |
|---|---|---|
| F01–04 | R01/T §§7.1,11.1 | inclusive half-month, leap/nonleap, year rollover, fixed weekend pay dates and invalid date refusal |
| F05–08 | R02/T §7.2 | complete half vs partial day formula |
| F09–12 | R03/T §7.3 | exact normal-time fractions; last verified site date; absent evidence blocked; office termination orchestration delegated |
| F13 | R04/T §5 | ordinary schedule and distinct weekly rest; annual calendar integration delegated |
| F14–18 | R05/06/T §8 | absent vs zero, excess reason, raw/rounded actual, bases only; monetary OT not computed |
| F19–20 | R07/08/T §9 | ten exact boundaries at two full-hour offsets, examples, invalid-input rejection, deduction magnitude only |
| F21 | R09/15/T §§9,13–14/O17 §2 | conflicting or missing classification refuses, no statutory leave computation |
| F22–25 | R10–14/T §10/O17 §1 | position pay timing, pickup single-role rates, food/accommodation split, paused lines absent; D07 not assumed |
| F26–27 | R16/T §15 | synthetic cap crossing, independent work month, mismatch denial, no tax interpretation |
| F28–29 | R16–18/E | version boundary, missing/expired/overlapping/draft/wrong-scope/missing approval and invalid intervals; synthetic version evidence only |
| F30–31 | R18–19/O17 §3 | employee/employer totals and unknown/evidenced-zero distinction |
| F32 | R20/T §7.4 | exact fractions, reject unapproved fractional-satang rounding |
| F33–34 | R21/T §4.3 | exact allocation and conservation; zero denominator/residual refused; no GL posting |
| F35–36 | R22/T §11/A | PB4 scope refusal ONLY; actual maker/checker and immutable transitions delegated |
| F37–38 | R22/T §11 | exact signed difference and unpaid balance only; no approval, persistence, transfer or idempotency proof |
| F39–40 | E/A/#467/#468 | PB4 scope refusal ONLY; canonical linking/replay/concurrency delegated |
| F41 | R23/T §17/A | PB4 scope refusal ONLY; protected export/authorization delegated |
| F42 | R23/C | synthetic row count and satang totals; bank snapshot/approval checks delegated |
| F43–44 | A/R21 | PB4 scope refusal ONLY; real privacy/key/session and posting controls delegated |

## Actual execution receipt
The identical `run()` function serialized into synthetic-oracle.mjs was executed in an isolated JavaScript V8 tool runtime before publication. Its actual full structured result is [execution-result.json](execution-result.json). This was an offline execution of the test function, not a Node CLI invocation, CI run, runtime test or evidence of any other lane's controls. Node invocation is provided for independent reproducibility. PASS for a delegated vector proves only that PB4 refuses the operation, not that the delegated control is implemented or tested.

Observed: 44 distinct source vector IDs, 56 passing checks, 0 failed. 2 explicit delegated-boundary-only checks plus other delegated refusal assertions. No runtime credit. D05/06/07/08/09/10/12/13/14/15/16 and other open decisions remain unchanged; no dated accountant signoff. No new scope estimate, no claim of executed runtime or business UAT. Conditional HR01/04/05/06 30/75/30/30h unchanged (165→165h, 0h verified retirement); #414 sole forecast writer. No PR or CI dispatch. This is offline preparation, not a payroll engine, statutory activation, payment, permission grant or integration branch change.
