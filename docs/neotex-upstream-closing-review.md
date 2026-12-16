# Neotex upstream closing review — QA-02/QA-03

Deployment authority: BrainWise-DEV/POSNext at 1858667d10e2374210348fa7fb25b54f0cbbe7c1; RetailEdge cc55f48d3fcf4679832881c67d2b7b056449f027; installed extension 34b3a762089371b0077167d5f7216a7e45069275 (PR 27). Do not replace upstream with olayemigod/POSNext; fork PR 3 is reference evidence only.

This separate extension change starts from main 374f517064755cfa56f20e8740a00721210d1f96; PR 27 changes unrelated settings and its associated tests. Combine only reviewed exact candidates for recovery. Existing cash-custody override ordering is unchanged. Read-only current receivables reuse the exact authorized RetailEdge My Work provider, returning only aggregate fields after native own-open-shift read and company/profile/shift validation. No new Sales Invoice permissions. No new native closing preview calls (upstream preview can submit printed drafts). No changes to original tender, expected amounts, submission, accounting, or history.

BrainWise's component exposes no supported UI slot for the two metrics. The extension uses the existing presentation bridge only when the pinned English closing dialog and review summary are recognized. Blind mode stays hidden. Native net value is hidden visually and replaced with neutral text and, when the exact preview and input rows match, the signed net, gross overage, shortage and absolute variance. Zero net never claims balance; entered amounts are not proof of physical counts. If the exact response is unavailable, display native net magnitude with a warning, not inferred gross figures. Original tender card labels are clarified; per-invoice status semantics, fully reactive localized UI, and enforcing explicit count entry are upstream contribution candidates, not silently changed by an extension. No native component or fork is installed.

Release gate: quick extension tests, browser/persona acceptance against actual BrainWise version and integrated RetailEdge/extension stack, blind/nonblind modes, no zero-green net indicator, scope denial, stale/missing response, light/dark, current 5000 vs original 10000, offsetting 500/500, unchanged custody. New summary is display-time, not a persisted closing document field. The new API intentionally supports own cashier shift only; manager view and unsupported locale/UI shapes are not accepted without further work. No merge/deployment authorized.

## Recovery browser findings and display correction

On the consolidated d392a446 candidate the operator verified gross sales 173000, original tender 163000, untendered at sale 10000, current outstanding 5000. Expected cash 47500 and Moniepoint 100000 remained correct. Balanced counts yielded zero differences; Moniepoint 99500 and cash 48000 yielded net 0, shortage 500, overage 500, absolute 1000 and exceptions detected. No closure was submitted in these tests. Remaining display defects are addressed in this PR: uncounted payment methods must be neutral with Not Counted rather than default-zero shortages; discrepancy wording is payment-neutral; the duplicate native signed-net header is suppressed and the footer presents separate variance lines. Explicit input/change events are tracked per input/preview, not inferred from native zero. Final disabled native values remain displayable. This is a display contract only; native submission, validation and accounting are untouched. Test initial state, partial count, explicit zero, clearing a count, both balanced and offset counts, dialog reopen, blind mode, light/dark and native totals before acceptance. Browser acceptance of this revision is pending.

Final-report distinction: a temporarily disabled input is not proof of a count. Disabled values without entry events are accepted for presentation only when the pinned native card also displays its Final Amount label. Existing submitted values remain visible. Native submit behavior is unchanged.


## Current invoice settlement display (PP-01)

Recovery QA observed two originally partial Sales Invoices with original untendered total NGN 10,000 but current outstanding NGN 5,000. At the pinned BrainWise revision, `_process_invoice` calculates outstanding as base invoice value less original net tender; both mobile and desktop closing rows use those historical values. Do not replace those fields, native Vue state, or reconciliation inputs. The earlier aggregate-only limitation is now extended for the recognized English closing dialog.

The opt-in RetailEdge provider (candidate c484af378151daba70b3a00f4c6b5f8fa59aaa89) reuses the exact opening-shift query, owner, company, branch and submitted-document scope; the normal daily activity response remains capped and unchanged. The extension enforces the native own-open-shift read, verifies the provider's shift/profile/company/user identity, and returns only invoice reference, native status and current company-currency outstanding. The display matches exact Sales Invoice references in the native preview and authorized response. Return and POS Invoice rows remain native; missing, duplicate or mismatched current detail is not inferred from tender. Historical partial-payment badges and untendered amounts are explicitly distinguished from current settlement; no accounting data is changed. The native blind-review exclusion and stale generation checks remain mandatory.

Test-first evidence: backend CI run 49620920005 failed on the four new missing-contract tests (88 existing tests passed). Frontend CI run 49621983894 failed on the new missing settlement-display helper. Backend quick CI at 6b6165712e6d passed; final combined candidate, permission tests, native desktop/mobile rendering, light/dark, large/multi-day shifts and final closing behaviour still require acceptance. Verify settled 07440 reads Paid/current outstanding zero, 07441 remains Partially Paid/current outstanding 5,000, original untendered remains 10,000, and expected till cash remains 47,500. No merge or Production deployment authorized.


## Recovery QA follow-up candidate (2026-12-15)

- OFF-01: use the native POSNext `offlineStateChange` and recognized accessible header state to display a persistent warning. Do not create another monitor, queue, checkout mechanism or infer server failure from browser connectivity alone. Red CI 49622495778 reproduced the missing notice; quick CI 49622573772 passed after correction. Browser disconnect, server-only failure, reconnect, queued invoice integrity and cart preservation remain acceptance checks.
- DM-01: standalone POS receives optional EdgeSuite theme CSS and a host-specific adapter using the existing shared `createThemeController`. The adapter supplies cosmetic user identity without modifying authentication, stores no separate preference, and maps the pinned POS light utility classes to semantic dark tokens. Missing EdgeSuite retains native appearance. Quick CI 49624581809 passed (asset injection and controller contract); visual contrast, actual asset delivery, per-user storage, cross-tab/Auto/System, dialog/print and no-EdgeSuite fallback browser checks remain required.
- DM-02/03: RetailEdge candidate b1c222b31cbcf8dc481f44c99f839851e9a77e52 includes My Work status foreground/background pairing and a scoped dark branch context-chip correction. Root cause is the product-local override, so no EdgeSuite repo change. RetailEdge Theme Compatibility 49623912704 and Linters 49623912694 passed; actual cashier/browser and full CI remain pending.
- UX-01: pinned native closing dialog uses Frappe UI Input model updates for totals and per-method difference; recovery QA observed delayed native display until blur. Use entered DOM values only for the separate editable review preview with exact shift/mode identity, preserving native model, final-report controls, submission and accounting. Initial CI 49624901014 reproduced the missing entered-total calculation. Candidate 96afb1912dec2dbb885df0ef975057732af52f47 adds immediate entered total and per-method variance. Expected cash 47,500 / actual 48,000, expected Moniepoint 100,000 / actual 99,500: total actual 147,500, net zero, overage 500, shortage 500, absolute variance 1,000. Re-edit without blur, zero/blank/negative entry, blind mode, and final submitted figures require verification.

Stop adding unrelated features. Consolidate the immutable combined candidate, inspect all final CI results (earlier superseded integrated runs may be cancelled), verify real-site migrations, permissions and asset build on the disposable site, and complete recovery browser acceptance before requesting merge or Production authority. A successful quick CI is not a release gate by itself. No Production changes authorized.


### 2026-12-15 consolidated recovery browser theme follow-up

The recovery site on Frappe/ERPNext 16.61.0 passed migration and the
read-only integrated probe (the recovery composition does not install the
standalone Payments app). The original EdgeSuite branch chip and My Work
shift-open badge were visibly corrected; all eight cash custody amounts
matched the existing scenario.

The POS main screen followed the selected appearance but its native Frappe
UI Dialog surfaces, neutral buttons, light gradient headers, cart total,
category edge fades, posting-date control, and extension cashier-expense
form were not consistently dark. Screenshots covered shift opening, draft
invoices, invoice history, return invoice, shift history, customer creation,
POS settings and cashier expenses. This is one bounded theme follow-up to
the existing recovery PR, not an upstream lifecycle change.

- Native Frappe UI uses the `data-theme` host attribute. Mirror the
  EdgeSuite controller's resolved appearance on the standalone POS root
  (including subscription changes); keep the same per-user preference and
  do not write a second storage preference.
- Map the observed native semantic modal and light-gradient families to
  the existing EdgeSuite-backed POS tokens. Preserve directional category
  fades, saturated primary actions and disabled/permission behavior.
- Use the same POS surface/ink/line tokens for the extension-owned expense
  form and posting-date presentation. No change to expense authorization,
  document posting, shift closure or payment calculations.
- RetailEdge candidate `031b006c7be61a069243771312272f4e7898ab5a` separates dark accent foregrounds from
  primary action fills for Business Hub labels/links, date preset and branch
  icon. The existing branch badge correction remains in place.

Regression proof: the new runtime test failed on the original candidate
because the native dark theme attribute was undefined (CI 49635959238).
The POS theme correction at `1955910f9b634fcd3a923cfa41cc9efffbae863d` passed executable JavaScript
runtime checks and all 94 Python tests (CI 49636326241).
Re-run the exact combined candidate gates before any further recovery
installation. Static/runtime contract checks are not evidence that each
actual native dialog renders correctly; recheck all listed surfaces in both
appearances, plus payment and closing review, at the recovery browser gate.

The observed native offline state and empty item list need separate
connectivity/cache evidence on the isolated site; do not bypass offline
transaction restrictions or infer a production connectivity defect from
loopback-only browser behavior. Historical invoice history displays
NHQ-SI-26-07440 as Paid and NHQ-SI-26-07441 as Partly Paid; closing-review
current versus original tender presentation remains a separate pending test.
No upstream POSNext, shared EdgeSuite, Frappe/ERPNext or production changes.


#### Guided RetailEdge cashier expense follow-up (DM-10)

The separate RetailEdge Record Cashier Expense modal has white cashier,
company, branch, open-shift and cash-summary tiles in dark appearance.
Unlike the POS extension expense form, this is
`SimpleCashierExpenseDialog.vue` inside the shared EdgeModal. Its local
styles used legacy surface/text aliases with light fallbacks. Replace
those aliases with shared EdgeSuite semantic surface, border, ink and
danger tokens, pair the value foreground explicitly, and keep expense
category, draft, submission and permission logic intact. Test coverage
added before the style fix. RetailEdge candidate `38b306120fddd8c1da4dc99f72c6d63cbd07fdeb` includes
this follow-up; verify this modal in light and dark appearance along with
the standalone POS expense form in the same recovery browser sweep.


#### Recovery permission and infrastructure follow-up

The recovery browser network state changed from offline to online after a
dummy interface was added inside its isolated namespace (no default route).
Item/customer cache population reached 332/522. Realtime port 9085 accepted
an Engine.IO handshake after launching the recovery-only service; authenticated
browser realtime and stock readiness still require verification.

The role-exact cashier has Customer Read/Select but not Create/Write, and
no Sales Person, Selling Settings, Customer Group or Territory access.
The Abuja profile explicitly disables salesperson selection and silent
printing. Customer phone policy uses the older extension fallback (optional).
Do not grant additional roles, broaden master permissions, generate QZ
credentials or change the profile configuration to silence the console.

The extension now returns an empty salesperson picker only for a signed-in
user assigned to a profile with explicit Disabled selection. Enabled or
unknown settings delegate to the original permission-aware upstream API.
Customer create/edit action presentation uses native Customer permission
flags, including the extension's optional-phone fallback. No customer
creation or editing authority is added. The pinned English button selectors
need browser acceptance; authorized customer maintenance remains subject to
native APIs and reference permissions. QZ's unnecessary certificate request
is unresolved; it is not evidence that silent printing must be enabled.
