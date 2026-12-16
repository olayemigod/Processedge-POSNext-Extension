import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const compatSource = await readFile(
  new URL("../public/js/processedge_pos_session_compat.js", import.meta.url),
  "utf8",
);
const source = await readFile(
  new URL("../public/js/processedge_posnext_override.js", import.meta.url),
  "utf8",
);

let printCount = 0;
let closingSubmitCalls = 0;
let closingPreviewCalls = 0;
const openedBrowserReports = [];
let authMode = "success";
let configuredPaperWidth = 58;
const printedDocuments = [];
let connectedProfile = "Default Receipt";
let disconnectCount = 0;
let boundConnectCount = 0;
let forceRestoredBindingMismatch = false;
let failSerialOwnershipHandoff = false;
const adapter = {
  getStatus() {
    return { connected: Boolean(connectedProfile), state: connectedProfile ? "connected" : "disconnected" };
  },
  async disconnect(transport) {
    assert.equal(transport, "serial");
    disconnectCount += 1;
    connectedProfile = null;
    return this.getStatus();
  },
  devices: {
    bindingMatchesStatus(profileName, status) {
      return Boolean(
        status.connected
        && profileName === connectedProfile
        && !forceRestoredBindingMismatch
      );
    },
    async connectBoundSerial(profileName) {
      boundConnectCount += 1;
      if (failSerialOwnershipHandoff) {
        const error = new Error("The receipt printer is being used in another browser tab. Disconnect it there, then try again.");
        error.code = "SERIAL_TAB_IN_USE";
        throw error;
      }
      connectedProfile = profileName;
      return { status: adapter.getStatus() };
    },
  },
  profiles: {
    normalize(profile) {
      return {
        ...profile,
        name: profile.name || "Default Receipt",
        transport: "serial",
      };
    },
    connectionOptions() {
      return { openOptions: { baudRate: 19200 } };
    },
    receiptOptions() {
      return {
        paper: configuredPaperWidth,
        charactersPerLine: configuredPaperWidth === 58 ? 32 : 48,
        feedLines: 1,
        copies: 1,
        autoCut: false,
        cutMode: "partial",
        cashDrawer: false,
        drawerPin: 0,
        printQr: true,
      };
    },
    textEncoder() {
      return (value) => new TextEncoder().encode(String(value));
    },
  },
  async printReceipt(document, options) {
    printCount += 1;
    printedDocuments.push({ document, options });
    await new Promise((resolve) => setTimeout(resolve, 5));
    return { bytesWritten: 10, status: { connected: true } };
  },
};

function jsonResponse(message) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => "application/json" },
    async json() {
      return { message };
    },
    async text() {
      return JSON.stringify({ message });
    },
    clone() {
      return jsonResponse(message);
    },
  };
}

function errorResponse(status, payload) {
  return {
    ok: false,
    status,
    headers: { get: () => "application/json" },
    async json() {
      return payload;
    },
    async text() {
      return JSON.stringify(payload);
    },
    clone() {
      return errorResponse(status, payload);
    },
  };
}

const windowObject = {
  __PROCESS_EDGE_POSNEXT_TEST_MODE__: true,
  processedgePosnextOverrideInitialized: false,
  location: {
    pathname: "/pos",
    hostname: "processedge-test.invalid",
    origin: "https://processedge-test.invalid",
  },
  EdgeSuitePrint: adapter,
  setTimeout,
  requestAnimationFrame: (fn) => fn(),
  open: (url, target) => {
    openedBrowserReports.push({ url, target });
    return {};
  },
  confirm: () => false,
};
windowObject.fetch = async (url) => {
  const text = String(url);
  if (text.includes("frappe.auth.get_logged_user")) {
    if (authMode === "network-error") {
      throw new TypeError("simulated startup network failure");
    }
    if (authMode === "permission-error") {
      return errorResponse(403, {
        exc_type: "PermissionError",
        exception: "frappe.exceptions.PermissionError",
      });
    }
    if (authMode === "authentication-error") {
      return errorResponse(401, {
        exc_type: "AuthenticationError",
        exception: "frappe.exceptions.AuthenticationError",
      });
    }
    return jsonResponse("browser-cashier@example.com");
  }
  if (text.includes("pos_next.api.shifts.submit_closing_shift")) {
    closingSubmitCalls += 1;
    return jsonResponse({ name: "POSA-CS-26-0000009", status: "success" });
  }
  if (text.includes("pos_next.api.shifts.get_closing_shift_data")) {
    closingPreviewCalls += 1;
    return jsonResponse({
      pos_opening_shift: "POSA-OS-26-0000009",
      pos_profile: "Ketu POS Profile",
      retailedge_cashier_expense_total: 1000,
      retailedge_cash_deposit_total: 2000,
      payment_reconciliation: [
        { mode_of_payment: "Cash", opening_amount: 10000, expected_amount: 10000 },
        { mode_of_payment: "Bank Draft", opening_amount: 0, expected_amount: 2000 },
      ],
    });
  }
  if (text.includes("get_edgesuite_receipt_print_payload")) {
    return jsonResponse({
      available: 1,
      configured: 1,
      profile: {
        name: "Default Receipt",
        profile_name: "Default Receipt",
        transport: "Serial",
        text_encoding: "UTF-8",
      },
      receipt: {
        company: "RetailEdge Consulting",
        branch: "Ketu",
        // A 58mm printer must not receive the default 80mm preformatted rows.
        blocks: [{ type: "text", text: "80mm default receipt" }],
        blocks_by_paper: {
          "58": [{ type: "text", text: "58mm receipt" }],
          "80": [{ type: "text", text: "80mm receipt" }],
        },
      },
    });
  }
  throw new Error(`Unexpected fetch URL: ${url}`);
};

const documentObject = {
  cookie:
    "user_lang=en; system_user=yes; full_name=Browser%20Cashier; user_id=browser-cashier%40example.com",
};

const context = vm.createContext({
  window: windowObject,
  document: documentObject,
  console,
  URL,
  URLSearchParams,
  FormData: globalThis.FormData,
  TextEncoder,
  Response: globalThis.Response,
  setTimeout,
  clearTimeout,
});
vm.runInContext(compatSource, context, { filename: "processedge_pos_session_compat.js" });
vm.runInContext(source, context, { filename: "processedge_posnext_override.js" });

const test = windowObject.__ProcessEdgePOSNextPrintingTest;

// The compatibility layer must never turn a read-only Customer role into
// a creator/editor. Native permissions are still enforced by the server.
const customerButtons = [];
function customerButton(title, textContent = "", nestedLabel = "") {
  const properties = new Map();
  const style = {
    getPropertyValue: (key) => properties.get(key)?.value || "",
    getPropertyPriority: (key) => properties.get(key)?.priority || "",
    setProperty: (key, value, priority = "") => properties.set(key, { value, priority }),
    removeProperty: (key) => properties.delete(key),
  };
  const button = {
    textContent, style,
    getAttribute: (key) => key === "title" ? title : null,
    querySelector: (key) => key === "p" && nestedLabel ? { textContent: nestedLabel } : null,
  };
  customerButtons.push(button);
  return button;
}
const createCustomer = customerButton("Create new customer");
const searchCreateCustomer = customerButton("", 'Create New Customer "Example"', "Create New Customer");
const editCustomer = customerButton("Edit customer details");
const selectCustomer = customerButton("Select customer");
documentObject.querySelectorAll = (selector) => selector === "button" ? customerButtons : [];
test.state.settings = { customer_create_allowed: 0, customer_write_allowed: 0 };
test.patchCustomerActionPermissions();
for (const button of [createCustomer, searchCreateCustomer, editCustomer]) {
  assert.equal(button.style.getPropertyValue("display"), "none");
}
assert.equal(selectCustomer.style.getPropertyValue("display"), "");
test.state.settings = { customer_create_allowed: 1, customer_write_allowed: 0 };
test.patchCustomerActionPermissions();
assert.equal(createCustomer.style.getPropertyValue("display"), "");
assert.equal(searchCreateCustomer.style.getPropertyValue("display"), "");
assert.equal(editCustomer.style.getPropertyValue("display"), "none");
test.state.settings.customer_write_allowed = 1;
test.patchCustomerActionPermissions();
assert.equal(editCustomer.style.getPropertyValue("display"), "");
test.state.settings = {};
assert.equal(test.customerActionAllowed("create"), false);
assert.equal(test.customerActionAllowed("write"), false);
delete documentObject.querySelectorAll;

assert.ok(test, "test seam should be exposed in explicit test mode");

// POS uses the shared theme controller, not a second preference store.
// Its standalone document may not have Desk's frappe.session global.
const { installPOSTheme } = await import("../public/js/processedge_pos_theme.mjs");
const themeRoot = { dataset: {}, style: {} };
const themeTarget = {
  location: { pathname: "/pos/" },
  document: { cookie: "system_user=yes; user_id=cashier%40example.com", documentElement: themeRoot },
  localStorage: { getItem() { return null; } },
  addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
  setTimeout, clearTimeout,
};
let sharedThemeCalls = 0;
let appearanceListener;
const sharedThemeFactory = (target) => {
  sharedThemeCalls++;
  assert.equal(target.frappe.session.user, "cashier@example.com");
  assert.equal(target.document, themeTarget.document);
  assert.equal(target.localStorage, themeTarget.localStorage);
  target.document.documentElement.dataset.edgeAppearance = "dark";
  return { destroy() {}, subscribe(listener) { appearanceListener = listener; return () => {}; } };
};
assert.ok(installPOSTheme(themeTarget, sharedThemeFactory));
assert.equal(themeRoot.dataset.processedgePosTheme, "1");
assert.equal(themeRoot.dataset.edgeAppearance, "dark");
assert.equal(themeRoot.dataset.theme, "dark", "frappe-ui semantic dialog tokens follow EdgeSuite");
themeRoot.dataset.edgeAppearance = "light";
appearanceListener();
assert.equal(themeRoot.dataset.theme, "light");
themeRoot.dataset.edgeAppearance = "dark";
appearanceListener();
assert.equal(themeRoot.dataset.theme, "dark");
const posThemeCSS = await readFile(new URL("../public/css/processedge_pos_theme.css", import.meta.url), "utf8");
assert.match(posThemeCSS, /\.bg-surface-modal/);
assert.match(posThemeCSS, /\.from-blue-50/);
assert.match(posThemeCSS, /\.from-white/);
assert.match(posThemeCSS, /\[data-processedge-posting-date-global\]/);
assert.match(source, /background:var\(--pos-surface,/);

assert.ok(installPOSTheme(themeTarget, sharedThemeFactory));
assert.equal(sharedThemeCalls, 1);
assert.equal(installPOSTheme({ ...themeTarget, location: { pathname: "/desk" } }, sharedThemeFactory), null);
assert.equal(installPOSTheme({ ...themeTarget, document: { cookie: "user_id=Guest", documentElement: {dataset:{}} } }, sharedThemeFactory), null);
assert.equal(sharedThemeCalls, 1);

const reviewPayload = { message: {
  pos_opening_shift: "OS-1", pos_profile: "Profile",
  payment_reconciliation: [
    {mode_of_payment: "Cash", expected_amount: 10000},
    {mode_of_payment: "Moniepoint", expected_amount: 5000},
  ],
}};
const beforeReview = JSON.stringify(reviewPayload);
assert.equal(test.extractClosingReviewNative(reviewPayload, "OTHER"), null);
const reviewSnapshot = test.extractClosingReviewNative(reviewPayload, "OS-1");
const variance = test.summarizeClosingReview(reviewSnapshot.rows,
  new Map([["Cash", "10500"], ["Moniepoint", "4500"]]));
assert.equal(variance.net, 0);
assert.equal(variance.over, 500);
assert.equal(variance.short, 500);
assert.equal(variance.absolute, 1000);
assert.equal(test.summarizeClosingReview(reviewSnapshot.rows, new Map([["Cash", "10500"]])), null);
assert.equal(test.summarizeClosingReview(reviewSnapshot.rows,
  new Map([["Cash", ""], ["Moniepoint", "4500"]])), null);
assert.equal(JSON.stringify(reviewPayload), beforeReview);

// The native amounts describe original tender, not today's settlement.
const settlementPreview = {message: {
  ...reviewPayload.message,
  pos_transactions: [
    {sales_invoice: "SETTLED", collected_amount: 5000, outstanding_amount: 5000},
    {sales_invoice: "PARTIAL", collected_amount: 5000, outstanding_amount: 5000},
    {sales_invoice: "RETURN", is_return: 1, collected_amount: -1000, outstanding_amount: 0},
    {pos_invoice: "POS-ONLY", collected_amount: 100, outstanding_amount: 200},
  ],
}};
const beforeSettlement = JSON.stringify(settlementPreview);
const settlementSnapshot = test.extractClosingReviewNative(settlementPreview, "OS-1");
const settlements = test.closingInvoiceSettlements(settlementSnapshot, {
  opening_shift: "OS-1", pos_profile: "Profile", currency: "NGN",
  invoice_statuses: [
    {reference: "SETTLED", status: "Paid", outstanding_amount: 0},
    {reference: "PARTIAL", status: "Partly Paid", outstanding_amount: 5000},
    {reference: "RETURN", status: "Return", outstanding_amount: -1000},
    {reference: "OTHER", status: "Paid", outstanding_amount: 0},
  ],
});
assert.equal(settlements.get("SETTLED").current, "Current payment: Paid — NGN 0.00 outstanding");
assert.equal(settlements.get("PARTIAL").current, "Current payment: Partially Paid — NGN 5,000.00 outstanding");
assert.match(settlements.get("SETTLED").historical, /Untendered at sale: NGN 5,000.00/);
assert.equal(settlements.has("RETURN"), false);
assert.equal(settlements.has("OTHER"), false);
assert.equal(settlements.has("POS-ONLY"), false);
assert.equal(JSON.stringify(settlementPreview), beforeSettlement);
const unknown = test.closingInvoiceSettlements(settlementSnapshot, null);
assert.equal(unknown.get("SETTLED").current, "Current payment: unavailable");
assert.equal(test.closingInvoiceSettlements(settlementSnapshot, {
  opening_shift: "OTHER", pos_profile: "Profile", currency: "NGN",
  invoice_statuses: [{reference: "SETTLED", status: "Paid", outstanding_amount: 0}],
}).get("SETTLED").current, "Current payment: unavailable");
assert.equal(test.closingInvoiceSettlements(settlementSnapshot, {
  opening_shift: "OS-1", pos_profile: "Profile", currency: "NGN",
  invoice_statuses: [{reference: "SETTLED", status: "Paid", outstanding_amount: 0},
    {reference: "SETTLED", status: "Partly Paid", outstanding_amount: 5000}],
}).get("SETTLED").current, "Current payment: unavailable");

// POSNext's native state remains authoritative. The warning must not
// create another queue or mistake browser-only offline state for server failure.
const serverOffline = {isOffline: true, manualOffline: false, serverOnline: false, browserOnline: true};
const browserOffline = {isOffline: true, manualOffline: false, serverOnline: true, browserOnline: false};
const manualOffline = {isOffline: true, manualOffline: true, serverOnline: true, browserOnline: true};
assert.match(test.posOfflineNotice(serverOffline), /Offline mode active/);
assert.match(test.posOfflineNotice(serverOffline), /server connection unavailable/i);
assert.match(test.posOfflineNotice(browserOffline), /browser reports no connection/i);
assert.doesNotMatch(test.posOfflineNotice(browserOffline), /server connection unavailable/i);
assert.match(test.posOfflineNotice(manualOffline), /manual offline mode/i);
assert.equal(test.posOfflineNotice({isOffline: false, serverOnline: true, browserOnline: true}), "");
assert.equal(test.posOfflineNotice(null), "");
assert.match(test.posOfflineNotice({isOffline: true}), /pending sync/i);
assert.match(test.posOfflineNotice(serverOffline), /pending sync/i);

// The native header is the only recognized mount point. Repeated patches
// must not duplicate the warning, and native recovery must remove it.
const noticeChildren = [];
const nativeHeader = {
  querySelector: (selector) => selector === "[data-processedge-offline-notice]"
    ? noticeChildren[0] || null : null,
  appendChild: (node) => noticeChildren.push(node),
};
let nativeOffline = true;
const nativeStatusButton = {
  getAttribute: (name) => name === "aria-label"
    ? (nativeOffline ? "Offline mode active" : "Online mode active") : null,
  closest: (selector) => selector === "div.sticky.top-0" ? nativeHeader : null,
};
documentObject.querySelectorAll = () => [nativeStatusButton];
documentObject.createElement = () => ({
  textContent: "", style: {}, setAttribute() {},
  remove() { noticeChildren.splice(noticeChildren.indexOf(this), 1); },
});
test.patchPOSOfflineNotice({detail: serverOffline});
assert.equal(noticeChildren.length, 1);
assert.match(noticeChildren[0].textContent, /server connection unavailable/i);
test.patchPOSOfflineNotice();
assert.equal(noticeChildren.length, 1);
nativeOffline = false;
test.patchPOSOfflineNotice({detail: {isOffline: false}});
assert.equal(noticeChildren.length, 0);
nativeOffline = true;
test.patchPOSOfflineNotice();
assert.equal(noticeChildren.length, 1);
nativeOffline = false;
test.patchPOSOfflineNotice();
assert.equal(noticeChildren.length, 0);
delete documentObject.createElement;
delete documentObject.querySelectorAll;

// Default zero is not evidence that a cashier counted a payment method.
const countInput = { value: "0", disabled: false };
assert.equal(test.reviewCountedActual(countInput, false), null);
assert.equal(test.reviewCountedActual(countInput, true), 0);
assert.equal(test.reviewCountedActual({value: "", disabled: false}, true), null);
assert.equal(test.reviewCountedActual({value: "-1", disabled: false}, true), null);
assert.equal(test.reviewCountedActual({value: "0", disabled: true}, false), null,
  "temporarily disabled inputs during submission do not confirm a count");
assert.equal(test.reviewCountedActual({value: "0", disabled: true}, false, true), 0,
  "only the native final report may display submitted values without entry events");
assert.equal(test.reviewCountedActual({value: "500", disabled: true}, true), 500,
  "a confirmed value remains confirmed while submission is pending");
assert.equal(test.reviewCountedActual({value: "0", disabled: false}, false, true), null,
  "the final-amount label alone does not establish a submitted count");
// Reconciliation display must reflect typed amounts before native blur/update.
const recoveryRows = [{mode: "Cash", expected: 47500}, {mode: "Moniepoint", expected: 100000}];
const recoveryAmounts = new Map([["Cash", "48000"], ["Moniepoint", "99500"]]);
const liveReview = test.summarizeClosingReview(recoveryRows, recoveryAmounts);
assert.equal(liveReview.totalActual, 147500);
assert.equal(liveReview.net, 0);
assert.equal(liveReview.absolute, 1000);
assert.equal(test.reviewPaymentVariance(47500, 48000), "Overage: 500.00");
assert.equal(test.reviewPaymentVariance(100000, 99500), "Shortage: 500.00");
assert.equal(test.reviewPaymentVariance(100000, 100000), "Balanced");
assert.equal(test.reviewPaymentVariance(100000, null), "");
assert.equal(test.reviewPaymentVariance(100000, ""), "");
assert.equal(test.reviewPaymentVariance(100000, -1), "");
assert.equal(test.summarizeClosingReview(recoveryRows, new Map([["Cash", "48000"]])), null);
recoveryAmounts.set("Cash", "47500");
assert.equal(test.summarizeClosingReview(recoveryRows, recoveryAmounts).totalActual, 147000);
assert.equal(test.summarizeClosingReview(recoveryRows, recoveryAmounts).net, -500);
const lines = test.closingReviewLines(variance);
assert.equal(lines.length, 5);
assert.match(lines[0], /Net variance: 0/);
assert.match(lines[1], /Overage: 500/);
assert.match(lines[2], /Shortage: 500/);
assert.match(lines[3], /Absolute variance: 1,000/);
assert.equal(lines[4], "Exceptions detected");
assert.equal(test.closingReviewLines(null, 1, 2)[0], "Counted: 1 of 2");
assert.equal(test.closingReviewLines(null, 0, 2)[1], "Enter actual amounts to review differences");



// POSNext v1.17.0 treats any startup user-resource failure as logged out. The
// ProcessEdge compatibility bridge mirrors current upstream behavior while
// preserving genuine AuthenticationError responses.
authMode = "success";
let authResponse = await windowObject.fetch("/api/method/frappe.auth.get_logged_user");
assert.equal(authResponse.status, 200);
assert.equal((await authResponse.json()).message, "browser-cashier@example.com");

authMode = "network-error";
authResponse = await windowObject.fetch("/api/method/frappe.auth.get_logged_user");
assert.equal(authResponse.status, 200);
assert.equal((await authResponse.json()).message, "browser-cashier@example.com");

authMode = "permission-error";
authResponse = await windowObject.fetch("/api/method/frappe.auth.get_logged_user");
assert.equal(authResponse.status, 200);
assert.equal((await authResponse.json()).message, "browser-cashier@example.com");

authMode = "authentication-error";
authResponse = await windowObject.fetch("/api/method/frappe.auth.get_logged_user");
assert.equal(authResponse.status, 401, "real authentication failures must never be masked");

authMode = "success";
test.state.settings = {
  edgesuite_receipt_printing_enabled: 1,
  edgesuite_printing_available: 1,
  edgesuite_auto_print_effective: 1,
  company: "RetailEdge Consulting",
  branch: "Ketu",
};

// POSNext 1.17 renders "No sales" when expenses/deposits reduce net till cash
// to opening cash. The ProcessEdge bridge must fix copy without changing any
// amount posted by the authoritative RetailEdge/POSNext closing workflow.
const cashHint = { textContent: "No sales", title: "" };
const bankHint = { textContent: "+2,000.00" };
const cashCard = {
  querySelectorAll: (selector) => selector === "label"
    ? [{ textContent: "Expected", parentElement: { querySelector: () => cashHint } }]
    : [],
};
const bankCard = {
  querySelectorAll: (selector) => selector === "label"
    ? [{ textContent: "Expected", parentElement: { querySelector: () => bankHint } }]
    : [],
};
const modal = {
  textContent: "Close POS Shift — Ketu POS Profile",
  querySelectorAll: (selector) => selector === "h4" ? [
    { textContent: "Cash", closest: () => cashCard },
    { textContent: "Bank Draft", closest: () => bankCard },
  ] : [],
};
documentObject.querySelectorAll = () => [modal];
const closingPayload = {
  pos_profile: "Ketu POS Profile",
  payment_reconciliation: [
    { mode_of_payment: "Cash", opening_amount: 10000, expected_amount: 10000 },
    { mode_of_payment: "Bank Draft", opening_amount: 0, expected_amount: 2000 },
  ],
  retailedge_cashier_expense_total: 1000,
  retailedge_cash_deposit_total: 2000,
};
const originalClosingJSON = JSON.stringify(closingPayload);
const cashPreview = test.extractAdjustedCashReceipts({ message: closingPayload });
assert.equal(cashPreview.received, 3000);
assert.equal(cashPreview.cashMode, "Cash");
assert.equal(JSON.stringify(closingPayload), originalClosingJSON, "accounting amounts must not be mutated");
assert.equal(test.extractAdjustedCashReceipts({ message: {
  ...closingPayload,
  retailedge_cashier_expense_total: 0,
  retailedge_cash_deposit_total: 0,
} }), null, "native POSNext preview must remain native when no till movements exist");
assert.equal(test.extractAdjustedCashReceipts({ message: {
  ...closingPayload,
  payment_reconciliation: [
    ...closingPayload.payment_reconciliation,
    { mode_of_payment: "Petty Cash", opening_amount: 0, expected_amount: 0 },
  ],
} }), null, "ambiguous cash methods must not be guessed");
test.patchFetch();
const closingResponse = await windowObject.fetch("/api/method/pos_next.api.shifts.get_closing_shift_data");
const nativeData = (await closingResponse.json()).message;
await new Promise((resolve) => setTimeout(resolve, 15));
assert.equal(nativeData.payment_reconciliation[0].expected_amount, 10000);
assert.equal(nativeData.payment_reconciliation[1].expected_amount, 2000);
assert.match(cashHint.textContent, /\+3,000\.00 cash received/);
assert.equal(bankHint.textContent, "+2,000.00", "bank draft hint must be unchanged");
test.patchClosingCashReceivedLabel();
assert.match(cashHint.textContent, /\+3,000\.00 cash received/, "repeated observation stays idempotent");

// The native EOD printer uses QZ Tray. A missing QZ installation must leave
// the submitted shift untouched and offer Frappe's existing /printview route.
assert.equal(test.submittedClosingShiftFromResponse({ message: {
  name: "POSA-CS-26-0000009", status: "success",
} }), "POSA-CS-26-0000009");
assert.equal(test.submittedClosingShiftFromResponse({ message: {
  name: "POSA-CS-26-0000009", status: "error",
} }), "");
const printViewUrl = test.eodBrowserPrintUrl("POSA-CS-26-0000009");
const printViewParams = new URLSearchParams(printViewUrl.split("?")[1]);
assert.equal(printViewParams.get("doctype"), "POS Closing Shift");
assert.equal(printViewParams.get("name"), "POSA-CS-26-0000009");
assert.equal(printViewParams.get("format"), "POS Next EOD Report");
assert.equal(printViewParams.get("trigger_print"), "1");
assert.equal(test.eodBrowserPrintUrl(""), "");

let injectedEodButton = null;
const nativeRetry = {
  textContent: "Print EOD Report",
  parentElement: {},
  insertAdjacentElement: (position, button) => {
    assert.equal(position, "afterend");
    injectedEodButton = button;
  },
};
const eodModal = {
  textContent: "Close POS Shift / Ketu POS Profile / EOD report pending print",
  querySelector: (selector) => selector === "[data-processedge-browser-eod-print]"
    ? injectedEodButton : null,
  querySelectorAll: (selector) => selector === "button" ? [nativeRetry] : [],
};
documentObject.createElement = () => {
  const handlers = {};
  return {
    type: "",
    setAttribute() {},
    addEventListener: (event, callback) => { handlers[event] = callback; },
    click: () => handlers.click?.(),
  };
};
documentObject.querySelectorAll = () => [eodModal];
const submitResponse = await windowObject.fetch("/api/method/pos_next.api.shifts.submit_closing_shift");
assert.equal((await submitResponse.json()).message.status, "success");
await new Promise((resolve) => setTimeout(resolve, 15));
assert.ok(injectedEodButton, "browser print action appears after failed QZ print");
assert.equal(injectedEodButton.textContent, "Print EOD in Browser");
test.injectEODBrowserPrintAction();
assert.equal(closingSubmitCalls, 1, "repeated observer must not resubmit the shift");
const browserPrintCount = openedBrowserReports.length;
injectedEodButton.click();
assert.equal(openedBrowserReports.length, browserPrintCount + 1);
assert.equal(openedBrowserReports.at(-1).target, "_blank");
assert.equal(openedBrowserReports.at(-1).url, printViewUrl);
assert.equal(closingSubmitCalls, 1, "browser print never resubmits shift");
documentObject.querySelectorAll = () => [modal];

// Integration regression: even if a native createResource response finished
// before the observer obtained its payload, the closing dialog must still
// replace the incorrect cash "No sales" from a scoped, read-only preview.
// The real POSNext check_opening_shift caches a nested opening-shift document.
windowObject.localStorage = {
  getItem(key) {
    assert.equal(key, "pos_shift_data");
    return JSON.stringify({ pos_opening_shift: { name: "POSA-OS-26-0000009" } });
  },
};
modal.textContent = "Close POS Shift — Ketu POS Profile — No sales";
modal.isConnected = true;
cashHint.textContent = "No sales";
documentObject.querySelectorAll = () => [modal];
test.state.closingPreview = null;
test.patchClosingCashReceivedLabel();
assert.equal(cashHint.textContent, "",
  "if the governed cash totals are not yet available, hide the unverified No sales claim");
assert.equal(bankHint.textContent, "+2,000.00",
  "unverified cash hint handling must not touch bank methods");
const previewRequestsBeforeFallback = closingPreviewCalls;
test.ensureClosingHintFallback();
test.ensureClosingHintFallback();
await new Promise((resolve) => setTimeout(resolve, 280));
assert.equal(closingPreviewCalls, previewRequestsBeforeFallback + 1,
  "one native read per dialog even if the mutation observer runs repeatedly");
assert.match(cashHint.textContent, /\+3,000\.00 cash received/,
  "the late-read fallback must repair the real cash label");
assert.equal(bankHint.textContent, "+2,000.00",
  "the fallback must not change a different payment method");
assert.equal(closingSubmitCalls, 1,
  "the fallback must never call the shift submission endpoint");
assert.equal(test.currentPOSOpeningShiftName(), "POSA-OS-26-0000009");

const parsedInvoice = test.submittedInvoiceFromResponse({
  message: {
    name: "ACC-SINV-2026-00001",
    doctype: "Sales Invoice",
    company: "RetailEdge Consulting",
    branch: "Ketu",
  },
});
assert.equal(parsedInvoice.name, "ACC-SINV-2026-00001");
assert.equal(parsedInvoice.doctype, "Sales Invoice");
assert.equal(parsedInvoice.company, "RetailEdge Consulting");
assert.equal(parsedInvoice.branch, "Ketu");

assert.equal(
  test.requestContainsOfflineInvoice({
    body: new URLSearchParams({
      invoice: JSON.stringify({ offline_id: "pos_offline_123" }),
    }),
  }),
  true,
);
assert.equal(
  test.requestContainsOfflineInvoice({
    body: new URLSearchParams({
      invoice: JSON.stringify({ customer: "Walk In" }),
    }),
  }),
  false,
);
assert.equal(
  test.requestContainsOfflineInvoice({
    body: new URLSearchParams({
      invoice: JSON.stringify({ offline_id: "", customer: "Walk In" }),
    }),
  }),
  false,
);
assert.equal(test.isLocalOnlyReceiptName("pos_offline_123"), true);
assert.equal(test.isLocalOnlyReceiptName("ACC-SINV-2026-00002"), false);

const [first, duplicate] = await Promise.all([
  test.printEdgeSuiteInvoice("ACC-SINV-2026-00002", { automatic: true }),
  test.printEdgeSuiteInvoice("ACC-SINV-2026-00002", { automatic: true }),
]);
assert.equal(first.printed, true);
assert.equal(duplicate.duplicate, true);
assert.equal(printCount, 1, "in-flight automatic requests must print exactly once");
assert.equal(printedDocuments[0].document.paper, 58);
assert.equal(
  printedDocuments[0].document.blocks[0].text,
  "58mm receipt",
  "receipt layout must use the server's profile-specific 58mm block variant",
);
assert.equal(typeof printedDocuments[0].options.encodeText, "function");

const response = jsonResponse({
  name: "ACC-SINV-2026-00003",
  doctype: "Sales Invoice",
  company: "RetailEdge Consulting",
  branch: "Ketu",
});
await test.observeSubmittedInvoiceResponse(
  "/api/method/pos_next.api.invoices.submit_invoice",
  response,
);
await new Promise((resolve) => setTimeout(resolve, 20));
assert.equal(printCount, 2, "successful online submission should auto-print once");

test.scheduleDialogEdgeSuiteAutoPrint("ACC-SINV-2026-00003");
test.scheduleDialogEdgeSuiteAutoPrint("pos_offline_999");
await new Promise((resolve) => setTimeout(resolve, 20));
assert.equal(
  printCount,
  2,
  "dialog fallback must deduplicate submitted invoices and ignore local-only receipts",
);

const setupUrl = test.edgeSuitePrinterSetupUrl();
assert.match(setupUrl, /purpose=Receipt/);
assert.match(setupUrl, /product_key=retailedge/);
assert.match(setupUrl, /company=RetailEdge\+Consulting/);
assert.match(setupUrl, /branch=Ketu/);

// A connected serial port must never be assumed to be the printer bound
// to the selected profile. Switch to the saved correct port before printing.
connectedProfile = "Other Branch Receipt";
const beforeSwitchPrints = printCount;
await test.printEdgeSuiteInvoice("ACC-SINV-2026-00004");
assert.equal(disconnectCount, 1, "wrong connected port must be disconnected");
assert.equal(boundConnectCount, 1, "the requested profile must be restored");
assert.equal(printCount, beforeSwitchPrints + 1, "receipt prints after correct binding is restored");

// Even when restoration reports a connected port, a mismatched binding must
// fail closed instead of sending a different merchant's receipt to that port.
connectedProfile = "Other Branch Receipt";
forceRestoredBindingMismatch = true;
await assert.rejects(
  test.printEdgeSuiteInvoice("ACC-SINV-2026-00005"),
  (error) => error?.code === "PROCESS_EDGE_PRINTER_SETUP_REQUIRED",
);
assert.equal(printCount, beforeSwitchPrints + 1, "no receipt sent to an unmatched port");
forceRestoredBindingMismatch = false;

// A busy printer in another tab must report a recoverable conflict rather
// than opening the setup page and starting another competing serial session.
connectedProfile = null;
failSerialOwnershipHandoff = true;
await assert.rejects(
  test.printEdgeSuiteInvoice("ACC-SINV-2026-00005"),
  (error) => error?.code === "PROCESS_EDGE_PRINTER_TAB_BUSY"
    && /another browser tab/.test(error.message)
    && error.cause?.code === "SERIAL_TAB_IN_USE",
);
assert.equal(printCount, beforeSwitchPrints + 1, "blocked handoff must not print");
failSerialOwnershipHandoff = false;

// The same shared backend must preserve the wider paper layout for 80mm
// profiles and must not collapse all receipts to the 58mm variant.
configuredPaperWidth = 80;
await test.printEdgeSuiteInvoice("ACC-SINV-2026-00006");
const wideJob = printedDocuments.at(-1);
assert.equal(wideJob.document.paper, 80);
assert.equal(wideJob.document.blocks[0].text, "80mm receipt");

console.log("Executable POS EdgeSuite printing and session compatibility checks passed.");
