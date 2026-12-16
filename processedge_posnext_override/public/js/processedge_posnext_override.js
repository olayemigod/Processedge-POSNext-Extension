(function () {
  if (window.processedgePosnextOverrideInitialized) {
    return;
  }
  window.processedgePosnextOverrideInitialized = true;

  const STATE = {
    settings: null,
    postingDate: null,
    observer: null,
    closingPreview: null,
    closingReviewNative: null,
    closingReviewGeneration: 0,
    closingHintFallback: { dialog: null, shiftName: "", timer: null, pending: false },
    lastSubmittedClosingShift: null,
    cashierExpense: {
      bridge: null,
      selectedCategory: null,
      requestId: null,
      searchTimer: null,
    },
    printing: {
      lastSubmittedInvoice: null,
      autoPrintedInvoices: new Set(),
      autoPrintInFlightInvoices: new Set(),
      busy: false,
    },
  };

  function isPOSPage() {
    return window.location.pathname === "/pos" || window.location.pathname.startsWith("/pos/");
  }

  function getToday() {
    return new Date().toISOString().slice(0, 10);
  }

  const CSRF_TOKEN_ENDPOINT = "/api/method/pos_next.api.utilities.get_csrf_token";
  const WRITE_METHODS = new Set([
    "processedge_posnext_override.api.create_retailedge_cashier_expense",
    "pos_next.api.customers.create_customer",
  ]);
  const SUBMIT_INVOICE_ENDPOINT = "pos_next.api.invoices.submit_invoice";
  const CLOSING_DATA_ENDPOINT = "pos_next.api.shifts.get_closing_shift_data";
  const CLOSING_SUBMIT_ENDPOINT = "pos_next.api.shifts.submit_closing_shift";
  const EOD_PRINT_FORMAT = "POS Next EOD Report";
  const EDGE_RECEIPT_METHOD =
    "processedge_posnext_override.api.get_edgesuite_receipt_print_payload";

  function apiArgs(args) {
    const params = new URLSearchParams();
    Object.entries(args || {}).forEach(([key, value]) => {
      if (value === undefined || value === null) return;
      params.set(key, typeof value === "object" ? JSON.stringify(value) : String(value));
    });
    return params;
  }

  async function parseAPIResponse(response) {
    const contentType = response.headers.get("content-type") || "";
    let payload = null;
    if (contentType.includes("application/json")) {
      try {
        payload = await response.json();
      } catch (_error) {
        payload = null;
      }
    }

    if (!response.ok) {
      const message =
        (payload && (payload.exception || payload._error_message || payload.message)) ||
        `Request failed with status ${response.status}`;
      throw new Error(typeof message === "string" ? message : JSON.stringify(message));
    }

    return payload && Object.prototype.hasOwnProperty.call(payload, "message")
      ? payload.message
      : payload;
  }

  function validCSRFToken(token) {
    return typeof token === "string" && token && token !== "{{ csrf_token }}";
  }

  async function ensureCSRFToken() {
    if (validCSRFToken(window.csrf_token)) {
      return window.csrf_token;
    }

    const response = await window.fetch(CSRF_TOKEN_ENDPOINT, {
      method: "GET",
      credentials: "include",
      cache: "no-store",
      headers: {
        Accept: "application/json",
        "X-Frappe-Site-Name": window.location.hostname,
      },
    });
    const data = await parseAPIResponse(response);
    const token = data && data.csrf_token ? data.csrf_token : null;
    if (!validCSRFToken(token)) {
      throw new Error("Unable to obtain a CSRF token for the ProcessEdge POS bridge.");
    }
    window.csrf_token = token;
    return token;
  }

  async function callAPI(method, args) {
    const endpoint = `/api/method/${method}`;
    const params = apiArgs(args);

    if (!WRITE_METHODS.has(method)) {
      const query = params.toString();
      const response = await window.fetch(query ? `${endpoint}?${query}` : endpoint, {
        method: "GET",
        credentials: "include",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "X-Frappe-Site-Name": window.location.hostname,
        },
      });
      return parseAPIResponse(response);
    }

    const csrfToken = await ensureCSRFToken();
    const response = await window.fetch(endpoint, {
      method: "POST",
      credentials: "include",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "X-Frappe-CSRF-Token": csrfToken,
        "X-Frappe-Site-Name": window.location.hostname,
      },
      body: params.toString(),
    });
    return parseAPIResponse(response);
  }

  async function loadSettings() {
    try {
      const data = await callAPI("processedge_posnext_override.api.get_pos_override_settings");
      STATE.settings = data || {};
      STATE.postingDate = data && data.posting_date ? data.posting_date : getToday();
    } catch (error) {
      console.warn("ProcessEdge POSNext Override: failed to load settings", error);
      STATE.settings = {
        allow_editable_selling_price: 0,
        allow_editing_posting_date: 0,
        require_customer_phone: 1,
        native_customer_phone_policy: 0,
        edgesuite_receipt_printing_enabled: 0,
        edgesuite_auto_print_requested: 0,
        edgesuite_auto_print_effective: 0,
        edgesuite_printing_available: 0,
        edgesuite_printing_reason: "",
        posnext_native_auto_print: 0,
        posnext_silent_print: 0,
        company: "",
        branch: "",
      };
      STATE.postingDate = getToday();
    }
  }


  function sharedPrintAdapter() {
    return (
      window.EdgeSuitePrint ||
      window.EdgeSuiteUI?.print ||
      window.EdgeSuiteUI?.getAdapter?.("print") ||
      null
    );
  }

  function edgeSuitePrintingEnabled() {
    return Boolean(
      STATE.settings &&
        Number(STATE.settings.edgesuite_receipt_printing_enabled || 0) &&
        Number(STATE.settings.edgesuite_printing_available || 0)
    );
  }

  function edgeSuiteAutoPrintEnabled() {
    return Boolean(
      edgeSuitePrintingEnabled() &&
        Number(STATE.settings.edgesuite_auto_print_effective || 0)
    );
  }

  function edgeSuitePrinterSetupUrl(context = {}) {
    const params = new URLSearchParams({
      purpose: "Receipt",
      product_key: "retailedge",
    });
    const company = String(context.company || STATE.settings?.company || "").trim();
    const branch = String(context.branch || STATE.settings?.branch || "").trim();
    if (company) params.set("company", company);
    if (branch) params.set("branch", branch);
    return `/app/edge-printing?${params.toString()}`;
  }

  function openEdgeSuitePrinterSetup(context = {}) {
    const url = edgeSuitePrinterSetupUrl(context);
    const opened = window.open(url, "_blank", "noopener,noreferrer");
    if (!opened) {
      showPOSAlert("Open Devices & Printing in Business Setup.", "orange");
      return false;
    }
    return true;
  }

  function printError(code, message, cause) {
    const error = new Error(message);
    error.code = code;
    if (cause) error.cause = cause;
    return error;
  }

  async function ensureEdgeSuitePrinter(adapter, profile) {
    if (!adapter?.devices || !adapter?.profiles || typeof adapter.printReceipt !== "function") {
      throw printError(
        "PROCESS_EDGE_PRINT_RUNTIME_UNAVAILABLE",
        "The shared receipt printer is not available on this POS page."
      );
    }
    if (!profile || profile.transport !== "serial") {
      throw printError(
        "PROCESS_EDGE_SERIAL_PROFILE_REQUIRED",
        "Direct receipt printing requires a configured serial receipt printer."
      );
    }

    // The serial connection is shared across receipt profiles. A connected
    // port may belong to another terminal/branch printer; never print to it
    // solely because its connection state is "connected".
    const status = adapter.getStatus?.("serial");
    if (
      status?.connected &&
      adapter.devices.bindingMatchesStatus?.(profile.name, status)
    ) {
      return status;
    }

    try {
      if (status?.connected) {
        if (typeof adapter.disconnect !== "function") {
          throw new Error("The existing printer connection cannot be switched safely.");
        }
        await adapter.disconnect("serial");
      }

      const restored = await adapter.devices.connectBoundSerial(
        profile.name,
        adapter.profiles.connectionOptions(profile)
      );
      // Fail closed if the shared runtime cannot prove which saved printer
      // was restored. Never dispatch a customer's receipt to a different port.
      if (
        !restored?.status?.connected ||
        !adapter.devices.bindingMatchesStatus?.(profile.name, restored.status)
      ) {
        if (restored?.status?.connected && typeof adapter.disconnect === "function") {
          await adapter.disconnect("serial");
        }
        throw new Error("The connected printer does not match this receipt profile.");
      }
      return restored.status;
    } catch (error) {
      // The shared printing runtime can ask an idle browser tab to hand over
      // the serial port. If its current owner is printing, report the actual
      // tab conflict rather than opening another setup tab and competing again.
      if (
        error?.code === "SERIAL_TAB_IN_USE" ||
        error?.code === "SERIAL_TAB_COORDINATION_UNAVAILABLE"
      ) {
        throw printError(
          "PROCESS_EDGE_PRINTER_TAB_BUSY",
          error.message || "The receipt printer is busy in another browser tab. Disconnect it there and retry.",
          error
        );
      }
      throw printError(
        "PROCESS_EDGE_PRINTER_SETUP_REQUIRED",
        "Connect this device to the correct receipt printer in Devices & Printing.",
        error
      );
    }
  }

  function buildEdgeSuiteReceiptDocument(receipt, options, profile) {
    // RetailEdge supplies preformatted 58mm and 80mm layouts. The default
    // receipt.blocks is the 80mm variant and must not be sent to a 58mm printer.
    const paperWidth = String(Number(options.paper || 80));
    const paperBlocks = receipt?.blocks_by_paper?.[paperWidth];
    const sourceBlocks = Array.isArray(paperBlocks)
      ? paperBlocks
      : Array.isArray(receipt?.blocks)
        ? receipt.blocks
        : [];
    const blocks = sourceBlocks
      .filter((block) => options.printQr || block?.type !== "qr")
      .map((block) => ({ ...block }));

    if (Number(options.feedLines || 0) > 0) {
      blocks.push({ type: "feed", lines: Number(options.feedLines) });
    }
    if (options.autoCut) {
      blocks.push({ type: "cut", mode: options.cutMode || "partial" });
    }

    return {
      paper: options.paper,
      charactersPerLine: options.charactersPerLine,
      blocks,
      metadata: {
        ...(receipt?.metadata || {}),
        product: "retailedge",
        source: "posnext_extension",
        profile: profile.name,
        template: receipt?.template_variants?.[paperWidth] || receipt?.template_family || "",
        paper_width: options.paper,
      },
    };
  }

  async function printEdgeSuiteInvoice(invoiceName, { automatic = false } = {}) {
    const name = String(invoiceName || "").trim();
    if (!name) throw new TypeError("Submitted Sales Invoice name is required.");
    if (!edgeSuitePrintingEnabled()) {
      throw printError(
        "PROCESS_EDGE_PRINTING_DISABLED",
        STATE.settings?.edgesuite_printing_reason ||
          "Direct receipt printing is not enabled for this register."
      );
    }
    if (
      automatic &&
      (STATE.printing.autoPrintedInvoices.has(name) ||
        STATE.printing.autoPrintInFlightInvoices.has(name))
    ) {
      return { printed: false, duplicate: true, name };
    }

    const adapter = sharedPrintAdapter();
    if (!adapter) {
      throw printError(
        "PROCESS_EDGE_PRINT_RUNTIME_UNAVAILABLE",
        "The receipt printer connection is unavailable. Refresh this page and try again."
      );
    }

    STATE.printing.busy = true;
    if (automatic) STATE.printing.autoPrintInFlightInvoices.add(name);
    try {
      const payload = await callAPI(EDGE_RECEIPT_METHOD, { invoice_name: name });
      if (!payload?.available) {
        throw printError(
          "PROCESS_EDGE_PRINTING_UNAVAILABLE",
          payload?.reason || "Shared receipt printing is unavailable on this site."
        );
      }
      if (!payload?.profile) {
        throw printError(
          "PROCESS_EDGE_PRINTER_PROFILE_REQUIRED",
          payload?.reason || "No receipt printer profile matches this sale."
        );
      }
      if (!payload?.receipt) {
        throw printError(
          "PROCESS_EDGE_RECEIPT_UNAVAILABLE",
          "The receipt could not be prepared. Check the invoice and try again."
        );
      }

      const profile = adapter.profiles.normalize(payload.profile);
      await ensureEdgeSuitePrinter(adapter, profile);
      const options = adapter.profiles.receiptOptions(profile);
      const documentPayload = buildEdgeSuiteReceiptDocument(
        payload.receipt,
        options,
        profile
      );
      const copies = Math.max(1, Number(options.copies || 1));
      const results = [];
      const encodeText = adapter.profiles.textEncoder(profile);
      for (let copy = 0; copy < copies; copy += 1) {
        results.push(await adapter.printReceipt(documentPayload, { encodeText }));
      }

      if (automatic) STATE.printing.autoPrintedInvoices.add(name);
      showPOSAlert(
        `Receipt ${name} printed${copies > 1 ? ` (${copies} copies)` : ""}.`,
        "green"
      );
      return { printed: true, name, copies, results, profile };
    } finally {
      if (automatic) STATE.printing.autoPrintInFlightInvoices.delete(name);
      STATE.printing.busy = false;
    }
  }

  function submittedInvoiceFromResponse(payload) {
    const result =
      payload &&
      typeof payload === "object" &&
      Object.prototype.hasOwnProperty.call(payload, "message") &&
      payload.message &&
      typeof payload.message === "object"
        ? payload.message
        : payload && typeof payload === "object"
          ? payload
          : {};

    const name = String(result?.name || "").trim();
    if (!name) return null;
    return {
      name,
      doctype: String(result?.doctype || "Sales Invoice"),
      company: String(result?.company || ""),
      branch: String(result?.branch || ""),
    };
  }

  function structuredValueContainsOfflineId(value) {
    if (!value) return false;
    if (typeof value === "object") {
      if (
        Object.prototype.hasOwnProperty.call(value, "offline_id") &&
        String(value.offline_id || "").trim()
      ) {
        return true;
      }
      return Object.values(value).some((entry) =>
        structuredValueContainsOfflineId(entry)
      );
    }
    if (typeof value !== "string") return false;

    const text = value.trim();
    if (!text) return false;
    if (text.startsWith("{") || text.startsWith("[")) {
      try {
        return structuredValueContainsOfflineId(JSON.parse(text));
      } catch (_error) {
        return false;
      }
    }
    return false;
  }

  function requestContainsOfflineInvoice(init) {
    const body = init?.body;
    if (!body) return false;

    if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
      if (String(body.get("offline_id") || "").trim()) return true;
      return Array.from(body.values()).some((value) =>
        structuredValueContainsOfflineId(value)
      );
    }
    if (typeof FormData !== "undefined" && body instanceof FormData) {
      if (String(body.get("offline_id") || "").trim()) return true;
      let found = false;
      body.forEach((value) => {
        if (!found && structuredValueContainsOfflineId(value)) found = true;
      });
      return found;
    }
    if (typeof body === "string") {
      const text = body.trim();
      if (!text) return false;
      try {
        const params = new URLSearchParams(text);
        if (String(params.get("offline_id") || "").trim()) return true;
        if (
          Array.from(params.values()).some((value) =>
            structuredValueContainsOfflineId(value)
          )
        ) {
          return true;
        }
      } catch (_error) {
        // Fall through to raw JSON parsing.
      }
      return structuredValueContainsOfflineId(text);
    }
    return structuredValueContainsOfflineId(body);
  }

  async function observeSubmittedInvoiceResponse(url, response) {
    if (
      !edgeSuitePrintingEnabled() ||
      !url?.includes(SUBMIT_INVOICE_ENDPOINT) ||
      !response?.ok ||
      typeof response.clone !== "function"
    ) {
      return;
    }

    let payload = null;
    try {
      payload = await response.clone().json();
    } catch (_error) {
      return;
    }
    const invoice = submittedInvoiceFromResponse(payload);
    if (!invoice || invoice.doctype !== "Sales Invoice") return;

    STATE.printing.lastSubmittedInvoice = invoice;
    if (edgeSuiteAutoPrintEnabled()) {
      window.setTimeout(() => {
        printEdgeSuiteInvoice(invoice.name, { automatic: true }).catch((error) => {
          console.warn("ProcessEdge POS: EdgeSuite auto-print failed", error);
          showPOSAlert(
            "Sale completed, but the receipt did not print. Select Print Receipt to retry.",
            "orange"
          );
        });
      }, 0);
    }
  }

  function isLocalOnlyReceiptName(name) {
    return /^pos_offline_/i.test(String(name || "").trim());
  }

  function scheduleDialogEdgeSuiteAutoPrint(name) {
    const invoiceName = String(name || "").trim();
    if (
      !invoiceName ||
      isLocalOnlyReceiptName(invoiceName) ||
      !edgeSuiteAutoPrintEnabled() ||
      STATE.printing.autoPrintedInvoices.has(invoiceName) ||
      STATE.printing.autoPrintInFlightInvoices.has(invoiceName)
    ) {
      return;
    }

    window.setTimeout(() => {
      printEdgeSuiteInvoice(invoiceName, { automatic: true }).catch((error) => {
        console.warn("ProcessEdge POS: dialog-triggered EdgeSuite auto-print failed", error);
        showPOSAlert(
          "Sale completed, but the receipt did not print. Select Print Receipt to retry.",
          "orange"
        );
      });
    }, 0);
  }

  function successDialogInvoiceName(dialog) {
    const remembered = String(STATE.printing.lastSubmittedInvoice?.name || "").trim();
    if (remembered) return remembered;
    const text = String(dialog?.textContent || "");
    const match = text.match(/Invoice\s+([^\s]+)\s+created successfully/i);
    return match?.[1] || "";
  }

  function injectEdgeSuiteReceiptAction() {
    if (!edgeSuitePrintingEnabled()) return;

    const rememberedName = String(STATE.printing.lastSubmittedInvoice?.name || "").trim();
    const dialogs = Array.from(
      document.querySelectorAll("[role='dialog'], .dialog-content, .frappe-dialog, .z-dialog-content")
    ).filter((dialog) => {
      const text = String(dialog.textContent || "");
      return rememberedName
        ? text.includes(rememberedName)
        : /Invoice\s+.+\s+created successfully/i.test(text);
    });

    dialogs.forEach((dialog) => {
      const dialogInvoiceName = successDialogInvoiceName(dialog);
      scheduleDialogEdgeSuiteAutoPrint(dialogInvoiceName);

      if (dialog.querySelector("[data-processedge-edgesuite-print-receipt]")) return;

      const dialogButtons = Array.from(dialog.querySelectorAll("button"));
      let nativePrint = dialogButtons.find((button) =>
        /Print Invoice/i.test(String(button.textContent || ""))
      );
      if (!nativePrint && rememberedName) {
        const actionGroups = Array.from(dialog.querySelectorAll("div")).filter(
          (node) =>
            node.classList?.contains("flex") &&
            node.classList?.contains("gap-2") &&
            node.querySelectorAll("button").length >= 2
        );
        nativePrint = Array.from(actionGroups.at(-1)?.querySelectorAll("button") || []).at(-1) || null;
      }

      const actions = nativePrint?.parentElement;
      if (!actions) return;

      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("data-processedge-edgesuite-print-receipt", "1");
      button.textContent = "Print Receipt";
      button.className = nativePrint.className || "";
      button.style.cssText =
        "min-height:36px;border-radius:8px;padding:8px 14px;font-weight:700;cursor:pointer;";
      button.addEventListener("click", async () => {
        const name = successDialogInvoiceName(dialog);
        if (!name || STATE.printing.busy) return;
        button.disabled = true;
        const previous = button.textContent;
        button.textContent = "Printing...";
        try {
          await printEdgeSuiteInvoice(name);
        } catch (error) {
          console.warn("ProcessEdge POS: EdgeSuite receipt print failed", error);
          const setupRequired = [
            "PROCESS_EDGE_PRINT_RUNTIME_UNAVAILABLE",
            "PROCESS_EDGE_SERIAL_PROFILE_REQUIRED",
            "PROCESS_EDGE_PRINTER_SETUP_REQUIRED",
            "PROCESS_EDGE_PRINTER_PROFILE_REQUIRED",
          ].includes(error?.code);
          showPOSAlert(error?.message || "Unable to print receipt.", "orange");
          if (setupRequired && window.confirm("Open Devices & Printing now?")) {
            openEdgeSuitePrinterSetup();
          }
        } finally {
          button.disabled = false;
          button.textContent = previous;
        }
      });

      actions.insertBefore(button, nativePrint);
    });
  }

  function removeEdgeSuitePrinterActions() {
    document
      .querySelectorAll("[data-processedge-printer-action]")
      .forEach((node) => node.remove());
  }

  function edgeSuitePrinterConnected() {
    try {
      return Boolean(sharedPrintAdapter()?.getStatus?.("serial")?.connected);
    } catch (_error) {
      return false;
    }
  }

  function createPrinterActionButton(mode = "header") {
    const connected = edgeSuitePrinterConnected();
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("data-processedge-printer-action", mode);
    button.setAttribute("aria-label", connected ? "Receipt Printer Connected" : "Receipt Printer Setup");
    button.title = connected ? "Receipt Printer — Connected" : "Receipt Printer — Setup";
    button.style.cssText = [
      "display:inline-flex",
      "align-items:center",
      "justify-content:center",
      "width:40px",
      "height:40px",
      "min-width:40px",
      "border:1px solid " + (connected ? "#86efac" : "#bfdbfe"),
      "border-radius:10px",
      "background:" + (connected ? "#f0fdf4" : "#eff6ff"),
      "color:" + (connected ? "#15803d" : "#1d4ed8"),
      "cursor:pointer",
      "flex-shrink:0",
    ].join(";");
    button.innerHTML = [
      '<svg width="19" height="19" fill="none" stroke="currentColor" viewBox="0 0 24 24">',
      '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 9V4h12v5M6 18h12v2H6v-2z"></path>',
      '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 16H4a2 2 0 01-2-2v-3a2 2 0 012-2h16a2 2 0 012 2v3a2 2 0 01-2 2h-2M8 13h8v5H8v-5z"></path>',
      "</svg>",
    ].join("");
    button.addEventListener("click", () => {
      openEdgeSuitePrinterSetup({
        company: STATE.settings?.company || "",
        branch: STATE.settings?.branch || "",
      });
    });
    return button;
  }

  function injectEdgeSuitePrinterAction() {
    if (!edgeSuitePrintingEnabled()) {
      removeEdgeSuitePrinterActions();
      return;
    }

    const connected = edgeSuitePrinterConnected();
    document.querySelectorAll("[data-processedge-printer-action]").forEach((button) => {
      const isConnectedLabel = button.title === "Receipt Printer — Connected";
      if (isConnectedLabel !== connected) button.remove();
    });

    const sidebar = Array.from(document.querySelectorAll("div")).find((node) => {
      if (!node.classList || !node.classList.contains("w-16")) return false;
      if (!node.classList.contains("lg:flex")) return false;
      return node.querySelectorAll("button").length >= 4;
    });

    if (sidebar && !sidebar.querySelector("[data-processedge-printer-action='sidebar']")) {
      const button = createPrinterActionButton("sidebar");
      button.className =
        "w-12 h-12 rounded-lg flex items-center justify-center transition-all relative group";
      const settingsButton = Array.from(sidebar.querySelectorAll("button")).find((item) =>
        String(item.getAttribute("title") || "").toLowerCase().includes("setting")
      );
      if (settingsButton) sidebar.insertBefore(button, settingsButton);
      else sidebar.appendChild(button);
    }

    const posButton = document.querySelector(
      "button[title='POS Next'], button[aria-label='POS Next']"
    );
    const header = posButton?.closest(".sticky");
    if (
      (!sidebar || window.innerWidth < 1024) &&
      header &&
      !header.querySelector("[data-processedge-printer-action='header']")
    ) {
      const mainRow = Array.from(header.querySelectorAll("div")).find((node) => {
        const classes = node.classList;
        return classes && classes.contains("flex-1") && classes.contains("justify-between");
      });
      const rightControls = mainRow?.children?.[1];
      if (rightControls) {
        rightControls.insertBefore(createPrinterActionButton("header"), rightControls.firstChild || null);
      }
    }
  }

  async function loadCashierExpenseBridge() {
    try {
      const bridge = await callAPI(
        "processedge_posnext_override.api.get_cashier_expense_bridge_context",
        { pos_profile: STATE.settings && STATE.settings.pos_profile ? STATE.settings.pos_profile : null }
      );
      STATE.cashierExpense.bridge = bridge || { available: 0, enabled: 0, show_action: 0, ready: 0 };
    } catch (error) {
      console.warn("ProcessEdge POSNext Override: failed to load Cashier Expense bridge", error);
      STATE.cashierExpense.bridge = { available: 0, enabled: 0, show_action: 0, ready: 0 };
    }
  }

  function makeRequestId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return "retailedge-pos-" + Date.now() + "-" + Math.random().toString(36).slice(2, 12);
  }

  function normalizeError(error) {
    if (!error) return "Unable to record Cashier Expense.";
    if (typeof error === "string") return error;
    if (error.message) return error.message;
    if (error.exc) return String(error.exc);
    return "Unable to record Cashier Expense.";
  }

  function removeCashierExpenseActions() {
    document.querySelectorAll("[data-processedge-cashier-expense-action]").forEach((node) => node.remove());
  }

  function createCashierExpenseSidebarButton(sidebar) {
    if (!sidebar || sidebar.querySelector("[data-processedge-cashier-expense-action]")) {
      return;
    }

    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("data-processedge-cashier-expense-action", "sidebar");
    button.title = "Cashier Expense";
    button.setAttribute("aria-label", "Cashier Expense");
    button.className =
      "w-12 h-12 rounded-lg flex items-center justify-center transition-all relative group text-emerald-700 hover:bg-emerald-50 hover:text-emerald-800";
    button.innerHTML = [
      '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">',
      '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 3h10a2 2 0 012 2v16l-3-2-4 2-4-2-3 2V5a2 2 0 012-2z"></path>',
      '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 8h6M9 12h6M9 16h3"></path>',
      "</svg>",
      '<div class="absolute start-full ms-2 px-2 py-1 bg-gray-900 text-white text-xs rounded opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none whitespace-nowrap z-50">Cashier Expense</div>',
    ].join("");
    button.addEventListener("click", openCashierExpenseDialog);

    const settingsButton = Array.from(sidebar.querySelectorAll("button")).find(
      (item) => (item.getAttribute("title") || "").toLowerCase().includes("setting")
    );
    if (settingsButton) {
      sidebar.insertBefore(button, settingsButton);
    } else {
      sidebar.appendChild(button);
    }
  }

  function clampFloatingButton(button) {
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const margin = 8;
    const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin);
    const maxTop = Math.max(margin, window.innerHeight - rect.height - margin);
    const left = Math.min(Math.max(rect.left, margin), maxLeft);
    const top = Math.min(Math.max(rect.top, margin), maxTop);
    button.style.left = left + "px";
    button.style.top = top + "px";
    button.style.right = "auto";
    button.style.bottom = "auto";
  }

  function restoreCashierExpenseFloatingPosition(button) {
    try {
      const raw = window.localStorage.getItem("processedge.cashierExpenseFloatingPosition.v2");
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (!Number.isFinite(saved.left) || !Number.isFinite(saved.top)) return;
      button.style.left = saved.left + "px";
      button.style.top = saved.top + "px";
      button.style.right = "auto";
      button.style.bottom = "auto";
      requestAnimationFrame(() => clampFloatingButton(button));
    } catch (_error) {
      // Position persistence is optional.
    }
  }

  function persistCashierExpenseFloatingPosition(button) {
    try {
      const rect = button.getBoundingClientRect();
      window.localStorage.setItem(
        "processedge.cashierExpenseFloatingPosition.v2",
        JSON.stringify({ left: rect.left, top: rect.top })
      );
    } catch (_error) {
      // Position persistence is optional.
    }
  }

  function makeCashierExpenseFloatingDraggable(button) {
    let pointerId = null;
    let startX = 0;
    let startY = 0;
    let startLeft = 0;
    let startTop = 0;
    let dragged = false;
    let suppressClick = false;

    button.addEventListener("pointerdown", (event) => {
      if (event.button !== undefined && event.button !== 0) return;
      const rect = button.getBoundingClientRect();
      pointerId = event.pointerId;
      startX = event.clientX;
      startY = event.clientY;
      startLeft = rect.left;
      startTop = rect.top;
      dragged = false;
      button.setPointerCapture?.(pointerId);
    });

    button.addEventListener("pointermove", (event) => {
      if (pointerId === null || event.pointerId !== pointerId) return;
      const dx = event.clientX - startX;
      const dy = event.clientY - startY;
      if (!dragged && Math.hypot(dx, dy) < 6) return;
      dragged = true;
      event.preventDefault();
      button.style.left = startLeft + dx + "px";
      button.style.top = startTop + dy + "px";
      button.style.right = "auto";
      button.style.bottom = "auto";
      clampFloatingButton(button);
    });

    const finish = (event) => {
      if (pointerId === null || (event.pointerId !== undefined && event.pointerId !== pointerId)) {
        return;
      }
      button.releasePointerCapture?.(pointerId);
      pointerId = null;
      if (dragged) {
        suppressClick = true;
        clampFloatingButton(button);
        persistCashierExpenseFloatingPosition(button);
        window.setTimeout(() => {
          suppressClick = false;
        }, 0);
      }
    };

    button.addEventListener("pointerup", finish);
    button.addEventListener("pointercancel", finish);
    button.addEventListener("click", (event) => {
      if (suppressClick || dragged) {
        event.preventDefault();
        event.stopPropagation();
        dragged = false;
        return;
      }
      openCashierExpenseDialog();
    });
  }

  function createCashierExpenseFloatingButton() {
    if (document.querySelector("[data-processedge-cashier-expense-action='floating']")) {
      return;
    }

    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("data-processedge-cashier-expense-action", "floating");
    button.setAttribute("aria-label", "Cashier Expense");
    button.title = "Cashier Expense — drag to reposition";
    const compact = window.innerWidth < 1024;
    button.style.cssText = [
      "position:fixed",
      "right:" + (compact ? "14px" : "20px"),
      "bottom:" + (compact ? "18px" : "24px"),
      "z-index:9000",
      "display:flex",
      "align-items:center",
      "justify-content:center",
      "gap:6px",
      "width:" + (compact ? "48px" : "auto"),
      "height:" + (compact ? "48px" : "48px"),
      "padding:" + (compact ? "0" : "0 14px"),
      "border:1px solid #a7f3d0",
      "border-radius:" + (compact ? "14px" : "14px"),
      "background:#ecfdf5",
      "color:#047857",
      "font-weight:700",
      "font-size:12px",
      "box-shadow:0 8px 24px rgba(15,23,42,.16)",
      "cursor:grab",
      "touch-action:none",
      "user-select:none",
    ].join(";");
    button.innerHTML = [
      '<svg width="' + (compact ? "21" : "20") + '" height="' + (compact ? "21" : "20") + '" fill="none" stroke="currentColor" viewBox="0 0 24 24">',
      '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 3h10a2 2 0 012 2v16l-3-2-4 2-4-2-3 2V5a2 2 0 012-2z"></path>',
      '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 8h6M9 12h6M9 16h3"></path>',
      "</svg>",
      compact ? "" : "<span>Cashier Expense</span>",
    ].join("");

    document.body.appendChild(button);
    restoreCashierExpenseFloatingPosition(button);
    makeCashierExpenseFloatingDraggable(button);
  }

  function injectCashierExpenseAction() {
    const bridge = STATE.cashierExpense.bridge;
    if (!bridge || !bridge.available || !bridge.enabled || !bridge.show_action) {
      removeCashierExpenseActions();
      return;
    }

    const sidebar = Array.from(document.querySelectorAll("div")).find((node) => {
      if (!node.classList || !node.classList.contains("w-16")) return false;
      if (!node.classList.contains("lg:flex")) return false;
      return node.querySelectorAll("button").length >= 4;
    });

    if (sidebar) {
      createCashierExpenseSidebarButton(sidebar);
      const floating = document.querySelector("[data-processedge-cashier-expense-action='floating']");
      if (floating && window.innerWidth >= 1024) floating.remove();
    }

    if (!sidebar || window.innerWidth < 1024) {
      createCashierExpenseFloatingButton();
    }
  }

  async function searchCashierExpenseCategories(term) {
    const bridge = STATE.cashierExpense.bridge || {};
    const company =
      bridge.guided && bridge.guided.context ? bridge.guided.context.company || null : null;
    try {
      const rows = await callAPI(
        "processedge_posnext_override.api.search_cashier_expense_categories",
        { txt: term || "", company, limit: 20 }
      );
      return Array.isArray(rows) ? rows : [];
    } catch (error) {
      console.warn("ProcessEdge POSNext Override: category search failed", error);
      return [];
    }
  }

  function showPOSAlert(message, indicator) {
    if (window.frappe && typeof window.frappe.show_alert === "function") {
      window.frappe.show_alert({ message, indicator: indicator || "green" }, 5);
      return;
    }
    console.info(message);
  }

  function closeCashierExpenseDialog() {
    const overlay = document.querySelector("[data-processedge-cashier-expense-dialog]");
    if (overlay) overlay.remove();
    STATE.cashierExpense.selectedCategory = null;
    STATE.cashierExpense.requestId = null;
    if (STATE.cashierExpense.searchTimer) {
      clearTimeout(STATE.cashierExpense.searchTimer);
      STATE.cashierExpense.searchTimer = null;
    }
  }

  function renderCategoryResults(container, rows, input) {
    container.innerHTML = "";
    if (!rows || !rows.length) {
      const empty = document.createElement("div");
      empty.textContent = "No matching expense categories";
      empty.style.cssText = "padding:10px 12px;color:var(--pos-ink-muted,#64748b);font-size:12px;";
      container.appendChild(empty);
      container.style.display = "block";
      return;
    }

    rows.forEach((row) => {
      const item = document.createElement("button");
      item.type = "button";
      item.style.cssText =
        "display:block;width:100%;text-align:left;padding:9px 12px;border:0;background:var(--pos-surface,#fff);cursor:pointer;";
      const label = document.createElement("div");
      label.textContent = row.label || row.value;
      label.style.cssText = "font-size:13px;font-weight:600;color:var(--pos-ink,#0f172a);";
      item.appendChild(label);
      if (row.description) {
        const description = document.createElement("div");
        description.textContent = row.description;
        description.style.cssText = "font-size:11px;color:var(--pos-ink-muted,#64748b);margin-top:2px;";
        item.appendChild(description);
      }
      item.addEventListener("mouseenter", () => {
        item.style.background = "var(--pos-panel,#f8fafc)";
      });
      item.addEventListener("mouseleave", () => {
        item.style.background = "var(--pos-surface,#fff)";
      });
      item.addEventListener("click", () => {
        STATE.cashierExpense.selectedCategory = row.value;
        input.value = row.label || row.value;
        container.style.display = "none";
      });
      container.appendChild(item);
    });
    container.style.display = "block";
  }

  async function openCashierExpenseDialog() {
    await loadCashierExpenseBridge();
    const bridge = STATE.cashierExpense.bridge || {};
    if (!bridge.ready) {
      const reason =
        bridge.reason ||
        (bridge.guided && bridge.guided.blocking_reasons && bridge.guided.blocking_reasons[0]) ||
        "Open a valid POS shift before recording a Cashier Expense.";
      if (window.frappe && typeof window.frappe.msgprint === "function") {
        window.frappe.msgprint(reason);
      } else {
        showPOSAlert(reason, "orange");
      }
      return;
    }

    closeCashierExpenseDialog();
    STATE.cashierExpense.requestId = makeRequestId();

    const guided = bridge.guided || {};
    const context = guided.context || {};
    const capabilities = guided.capabilities || {};
    const overlay = document.createElement("div");
    overlay.setAttribute("data-processedge-cashier-expense-dialog", "1");
    overlay.style.cssText =
      "position:fixed;inset:0;z-index:12000;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;padding:16px;";

    const card = document.createElement("div");
    card.style.cssText =
      "width:min(480px,100%);max-height:92vh;overflow:auto;background:var(--pos-surface,#fff);border-radius:18px;box-shadow:0 24px 80px rgba(15,23,42,.30);";
    overlay.appendChild(card);

    const header = document.createElement("div");
    header.style.cssText =
      "display:flex;align-items:flex-start;justify-content:space-between;padding:18px 20px 14px;border-bottom:1px solid var(--pos-line,#e2e8f0);";
    const headingWrap = document.createElement("div");
    const heading = document.createElement("div");
    heading.textContent = "Cashier Expense";
    heading.style.cssText = "font-size:18px;font-weight:800;color:var(--pos-ink,#0f172a);";
    const subtitle = document.createElement("div");
    subtitle.textContent = "Record cash already leaving the active POS till.";
    subtitle.style.cssText = "font-size:12px;color:var(--pos-ink-muted,#64748b);margin-top:3px;";
    headingWrap.appendChild(heading);
    headingWrap.appendChild(subtitle);
    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.textContent = "×";
    closeButton.setAttribute("aria-label", "Close");
    closeButton.style.cssText =
      "border:0;background:transparent;font-size:28px;line-height:24px;color:var(--pos-ink-muted,#64748b);cursor:pointer;padding:0 4px;";
    closeButton.addEventListener("click", closeCashierExpenseDialog);
    header.appendChild(headingWrap);
    header.appendChild(closeButton);
    card.appendChild(header);

    const body = document.createElement("div");
    body.style.cssText = "padding:16px 20px 20px;";
    card.appendChild(body);

    const summary = document.createElement("div");
    summary.style.cssText =
      "display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-bottom:16px;";
    [
      ["Branch", context.branch || "—"],
      ["Available Till Cash", context.available_cash !== undefined ? String(context.available_cash) : "—"],
      ["POS Profile", context.pos_profile || "—"],
      ["Posting Mode", capabilities.posting_mode || bridge.posting_mode || "Controlled Posting"],
    ].forEach(([labelText, valueText]) => {
      const box = document.createElement("div");
      box.style.cssText = "padding:9px 10px;border:1px solid var(--pos-line,#e2e8f0);border-radius:10px;background:var(--pos-panel,#f8fafc);";
      const label = document.createElement("div");
      label.textContent = labelText;
      label.style.cssText = "font-size:10px;text-transform:uppercase;letter-spacing:.04em;color:var(--pos-ink-muted,#64748b);";
      const value = document.createElement("div");
      value.textContent = valueText;
      value.style.cssText = "font-size:12px;font-weight:700;color:var(--pos-ink,#0f172a);margin-top:2px;overflow-wrap:anywhere;";
      box.appendChild(label);
      box.appendChild(value);
      summary.appendChild(box);
    });
    body.appendChild(summary);

    const makeField = (labelText) => {
      const field = document.createElement("div");
      field.style.cssText = "margin-bottom:13px;";
      const label = document.createElement("label");
      label.textContent = labelText;
      label.style.cssText = "display:block;font-size:12px;font-weight:700;color:var(--pos-ink,#334155);margin-bottom:5px;";
      field.appendChild(label);
      body.appendChild(field);
      return field;
    };

    const categoryField = makeField("Expense Category");
    categoryField.style.position = "relative";
    const categoryInput = document.createElement("input");
    categoryInput.type = "text";
    categoryInput.autocomplete = "off";
    categoryInput.placeholder = "Search expense category";
    categoryInput.style.cssText =
      "width:100%;height:40px;border:1px solid var(--pos-line,#cbd5e1);border-radius:10px;padding:0 11px;font-size:13px;outline:none;box-sizing:border-box;";
    const categoryResults = document.createElement("div");
    categoryResults.style.cssText =
      "display:none;position:absolute;left:0;right:0;top:66px;z-index:4;max-height:190px;overflow:auto;border:1px solid var(--pos-line,#cbd5e1);border-radius:10px;background:var(--pos-surface,#fff);box-shadow:0 12px 30px rgba(15,23,42,.14);";
    categoryField.appendChild(categoryInput);
    categoryField.appendChild(categoryResults);

    const initialCategories = Array.isArray(bridge.categories) ? bridge.categories : [];
    categoryInput.addEventListener("focus", () => {
      renderCategoryResults(categoryResults, initialCategories, categoryInput);
    });
    categoryInput.addEventListener("input", () => {
      STATE.cashierExpense.selectedCategory = null;
      if (STATE.cashierExpense.searchTimer) clearTimeout(STATE.cashierExpense.searchTimer);
      STATE.cashierExpense.searchTimer = setTimeout(async () => {
        const rows = await searchCashierExpenseCategories(categoryInput.value.trim());
        renderCategoryResults(categoryResults, rows, categoryInput);
      }, 250);
    });

    const amountField = makeField("Amount");
    const amountInput = document.createElement("input");
    amountInput.type = "number";
    amountInput.min = "0.01";
    amountInput.step = "0.01";
    amountInput.placeholder = "0.00";
    amountInput.style.cssText =
      "width:100%;height:40px;border:1px solid var(--pos-line,#cbd5e1);border-radius:10px;padding:0 11px;font-size:14px;outline:none;box-sizing:border-box;";
    amountField.appendChild(amountInput);

    const descriptionField = makeField("Description");
    const descriptionInput = document.createElement("textarea");
    descriptionInput.rows = 3;
    descriptionInput.placeholder = "What was this expense for?";
    descriptionInput.style.cssText =
      "width:100%;border:1px solid var(--pos-line,#cbd5e1);border-radius:10px;padding:9px 11px;font-size:13px;outline:none;resize:vertical;box-sizing:border-box;";
    descriptionField.appendChild(descriptionInput);

    let dateInput = null;
    if (capabilities.allow_expense_date_edit) {
      const dateField = makeField("Expense Date");
      dateInput = document.createElement("input");
      dateInput.type = "date";
      dateInput.value = (guided.defaults && guided.defaults.expense_date) || getToday();
      dateInput.style.cssText =
        "width:100%;height:40px;border:1px solid var(--pos-line,#cbd5e1);border-radius:10px;padding:0 11px;font-size:13px;outline:none;box-sizing:border-box;";
      dateField.appendChild(dateInput);
    }

    const errorBox = document.createElement("div");
    errorBox.style.cssText =
      "display:none;margin:4px 0 12px;padding:9px 10px;border:1px solid var(--pos-danger,#fecaca);border-radius:9px;background:color-mix(in srgb,var(--pos-danger,#b91c1c) 12%,var(--pos-surface,#fff));color:var(--pos-danger,#b91c1c);font-size:12px;";
    body.appendChild(errorBox);

    const footer = document.createElement("div");
    footer.style.cssText = "display:flex;justify-content:flex-end;gap:9px;margin-top:4px;";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Cancel";
    cancel.style.cssText =
      "height:40px;padding:0 14px;border:1px solid var(--pos-line,#cbd5e1);border-radius:10px;background:var(--pos-surface,#fff);color:var(--pos-ink,#334155);font-weight:700;cursor:pointer;";
    cancel.addEventListener("click", closeCashierExpenseDialog);
    const submit = document.createElement("button");
    submit.type = "button";
    submit.textContent = "Record Expense";
    submit.style.cssText =
      "height:40px;padding:0 16px;border:0;border-radius:10px;background:#047857;color:#fff;font-weight:800;cursor:pointer;";
    footer.appendChild(cancel);
    footer.appendChild(submit);
    body.appendChild(footer);

    submit.addEventListener("click", async () => {
      errorBox.style.display = "none";
      const category = STATE.cashierExpense.selectedCategory;
      const amount = Number.parseFloat(amountInput.value || "0");
      if (!category) {
        errorBox.textContent = "Select a valid Expense Category.";
        errorBox.style.display = "block";
        return;
      }
      if (!Number.isFinite(amount) || amount <= 0) {
        errorBox.textContent = "Enter an amount greater than zero.";
        errorBox.style.display = "block";
        return;
      }

      submit.disabled = true;
      cancel.disabled = true;
      submit.textContent = "Recording…";
      try {
        const values = {
          expense_category: category,
          amount,
          description: descriptionInput.value.trim(),
          client_request_id: STATE.cashierExpense.requestId,
          pos_profile: context.pos_profile || null,
          opening_shift: context.opening_shift || null,
        };
        if (dateInput && dateInput.value) values.expense_date = dateInput.value;

        const result = await callAPI(
          "processedge_posnext_override.api.create_retailedge_cashier_expense",
          { values: JSON.stringify(values) }
        );
        closeCashierExpenseDialog();
        const expenseName = result && result.name ? " " + result.name : "";
        const needsAttention = result && result.ledger_status === "Failed";
        const resultMessage =
          "Cashier Expense" +
          expenseName +
          " recorded." +
          (result && result.user_message ? " " + result.user_message : "");
        showPOSAlert(resultMessage, needsAttention ? "orange" : "green");
        await loadCashierExpenseBridge();
        injectCashierExpenseAction();
      } catch (error) {
        errorBox.textContent = normalizeError(error);
        errorBox.style.display = "block";
        submit.disabled = false;
        cancel.disabled = false;
        submit.textContent = "Record Expense";
      }
    });

    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closeCashierExpenseDialog();
    });
    document.body.appendChild(overlay);
  }

  const INVOICE_PATCH_FIELDS = [
    ["pos_next.api.invoices.update_invoice", "data"],
    ["pos_next.api.invoices.submit_invoice", "invoice"],
    ["pos_next.api.invoices.apply_offers", "invoice_data"],
  ];

  function invoicePatchField(url) {
    const match = INVOICE_PATCH_FIELDS.find(([endpoint]) => url.includes(endpoint));
    return match ? match[1] : null;
  }

  function getHeaderValue(headers, name) {
    if (!headers) return "";
    if (typeof Headers !== "undefined" && headers instanceof Headers) {
      return headers.get(name) || "";
    }
    const target = name.toLowerCase();
    const key = Object.keys(headers).find((item) => item.toLowerCase() === target);
    return key ? String(headers[key] || "") : "";
  }

  function writeInvoiceDateFields(payload) {
    if (
      !payload ||
      typeof payload !== "object" ||
      Array.isArray(payload) ||
      !STATE.settings ||
      !STATE.settings.allow_editing_posting_date ||
      !STATE.postingDate
    ) {
      return payload;
    }

    payload.posting_date = STATE.postingDate;
    payload.transaction_date = STATE.postingDate;
    if (!payload.doctype || payload.doctype === "Sales Invoice") {
      payload.set_posting_time = 1;
    }
    return payload;
  }

  function patchContainerField(container, field) {
    if (!container || !Object.prototype.hasOwnProperty.call(container, field)) {
      return false;
    }

    const raw = container[field];
    if (raw === undefined || raw === null || raw === "") {
      return false;
    }

    let payload = raw;
    let serialized = false;
    if (typeof raw === "string") {
      try {
        payload = JSON.parse(raw);
        serialized = true;
      } catch (_error) {
        return false;
      }
    }

    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return false;
    }

    writeInvoiceDateFields(payload);
    container[field] = serialized ? JSON.stringify(payload) : payload;
    return true;
  }

  function patchRequestPayload(url, init) {
    const field = invoicePatchField(url || "");
    if (!field || !init || !init.body) {
      return init;
    }

    const body = init.body;

    if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
      const params = new URLSearchParams(body.toString());
      const raw = params.get(field);
      if (!raw) return init;
      const holder = { [field]: raw };
      if (!patchContainerField(holder, field)) return init;
      params.set(field, holder[field]);
      return Object.assign({}, init, { body: params });
    }

    if (typeof FormData !== "undefined" && body instanceof FormData) {
      const form = new FormData();
      body.forEach((value, key) => form.append(key, value));
      const raw = form.get(field);
      if (typeof raw !== "string" || !raw) return init;
      const holder = { [field]: raw };
      if (!patchContainerField(holder, field)) return init;
      form.set(field, holder[field]);
      return Object.assign({}, init, { body: form });
    }

    if (typeof body !== "string") {
      return init;
    }

    const contentType = getHeaderValue(init.headers, "Content-Type").toLowerCase();
    const trimmed = body.trim();
    if (contentType.includes("application/json") || trimmed.startsWith("{")) {
      let jsonBody;
      try {
        jsonBody = JSON.parse(body);
      } catch (_error) {
        return init;
      }
      if (!jsonBody || typeof jsonBody !== "object" || Array.isArray(jsonBody)) {
        return init;
      }
      if (!patchContainerField(jsonBody, field)) {
        return init;
      }
      return Object.assign({}, init, { body: JSON.stringify(jsonBody) });
    }

    const params = new URLSearchParams(body);
    const raw = params.get(field);
    if (!raw) {
      return init;
    }
    const holder = { [field]: raw };
    if (!patchContainerField(holder, field)) {
      return init;
    }
    params.set(field, holder[field]);

    const nextInit = Object.assign({}, init, { body: params.toString() });
    nextInit.headers = Object.assign({}, init.headers || {});
    if (!getHeaderValue(nextInit.headers, "Content-Type")) {
      nextInit.headers["Content-Type"] = "application/x-www-form-urlencoded; charset=UTF-8";
    }
    return nextInit;
  }



  // POSNext v1.17.0 prints the EOD format through QZ Tray only. An unavailable
  // QZ runtime must not force the cashier to submit a second closing shift.
  // Offer Frappe's existing permission-governed browser print route for the
  // exact already-submitted POS Closing Shift instead.
  function submittedClosingShiftFromResponse(payload) {
    const result = payload && typeof payload.message === "object" && payload.message
      ? payload.message : payload;
    if (!result || typeof result !== "object" ||
        (result.status && result.status !== "success")) return "";
    return String(result.name || "").trim();
  }

  function eodBrowserPrintUrl(closingShiftName) {
    const name = String(closingShiftName || "").trim();
    if (!name) return "";
    const params = new URLSearchParams({
      doctype: "POS Closing Shift",
      name,
      format: EOD_PRINT_FORMAT,
      trigger_print: "1",
    });
    return `/printview?${params.toString()}`;
  }

  function injectEODBrowserPrintAction() {
    const closingShiftName = STATE.lastSubmittedClosingShift;
    if (!closingShiftName || !isPOSPage()) return;
    document.querySelectorAll(
      '[role="dialog"], .z-dialog-content, .dialog-content, .frappe-dialog'
    ).forEach((dialog) => {
      const content = String(dialog.textContent || "");
      if (!content.includes("Close POS Shift") ||
          !content.includes("EOD report pending print") ||
          dialog.querySelector("[data-processedge-browser-eod-print]")) return;

      const retry = Array.from(dialog.querySelectorAll("button")).find(
        (button) => String(button.textContent || "").trim() === "Print EOD Report"
      );
      if (!retry || !retry.parentElement) return;

      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("data-processedge-browser-eod-print", "1");
      button.textContent = "Print EOD in Browser";
      button.title = "Print the submitted closing report using your browser printer";
      button.className = "rounded-md border border-gray-300 bg-white px-3 py-2 text-sm font-semibold text-gray-900 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2";
      button.addEventListener("click", () => {
        // Never call POSNext's submit endpoint from the print fallback.
        const url = eodBrowserPrintUrl(closingShiftName);
        if (!url) return;
        const printTab = window.open(url, "_blank");
        if (!printTab) {
          showPOSAlert("Allow pop-ups for this site to print the end-of-day report.", "orange");
        }
      });
      retry.insertAdjacentElement("afterend", button);
    });
  }

  async function observeSubmittedClosingShiftResponse(response) {
    if (!response?.ok || typeof response.clone !== "function") return;
    let payload;
    try {
      payload = await response.clone().json();
    } catch (_error) {
      return;
    }
    STATE.lastSubmittedClosingShift = submittedClosingShiftFromResponse(payload) || null;
    injectEODBrowserPrintAction();
  }

  // POSNext v1.17.0 labels (expected - opening) as sales. RetailEdge's
  // governed expense/deposit adjustments change expected cash, so that
  // difference is net movement, not cash received. Presentation-only bridge:
  // never change the native opening, expected, actual or submission payload.
  function extractAdjustedCashReceipts(payload) {
    const data = payload && typeof payload.message === "object" && payload.message
      ? payload.message
      : payload;
    if (!data || !Array.isArray(data.payment_reconciliation)) return null;

    const expenses = Number(data.retailedge_cashier_expense_total || 0);
    const deposits = Number(data.retailedge_cash_deposit_total || 0);
    if (!Number.isFinite(expenses) || !Number.isFinite(deposits) ||
        expenses < 0 || deposits < 0 || expenses + deposits <= 0) return null;

    // Do not guess the mode for ambiguous or custom-labelled tenders.
    // All other payment modes (for example Bank Draft) remain untouched.
    const cashRows = data.payment_reconciliation.filter(
      (row) => /\bcash\b/i.test(String(row?.mode_of_payment || ""))
    );
    if (cashRows.length !== 1) return null;
    const cash = cashRows[0];
    const expected = Number(cash.expected_amount);
    const opening = Number(cash.opening_amount);
    if (!Number.isFinite(expected) || !Number.isFinite(opening)) return null;

    // Reverse ONLY the deductions applied by the modern RetailEdge adapter.
    // POSNext's underlying tender can include customer receipts/returns, so
    // 'cash received' is more accurate than claiming all are new sales.
    const received = expected - opening + expenses + deposits;
    if (!Number.isFinite(received)) return null;
    return {
      posProfile: String(data.pos_profile || ""),
      cashMode: String(cash.mode_of_payment),
      received,
    };
  }

  function patchClosingCashReceivedLabel() {
    const snapshot = STATE.closingPreview;
    if (!isPOSPage()) return;
    const dialogs = document.querySelectorAll(
      '[role="dialog"], .z-dialog-content, .dialog-content, .frappe-dialog'
    );
    dialogs.forEach((dialog) => {
      const content = dialog.textContent || "";
      if (!content.includes("Close POS Shift") ||
          (snapshot?.posProfile && !content.includes(snapshot.posProfile))) return;
      const headings = dialog.querySelectorAll("h4");
      headings.forEach((heading) => {
        const tender = String(heading.textContent || "").trim();
        if (snapshot ? tender !== snapshot.cashMode : !/\bcash\b/i.test(tender)) return;
        const card = heading.closest("div.border.rounded-lg");
        if (!card) return;
        const expectedLabel = Array.from(card.querySelectorAll("label")).find(
          (label) => label.textContent?.trim().toLowerCase() === "expected"
        );
        const subtitle = expectedLabel?.parentElement?.querySelector(
          "div.text-xs span"
        );
        if (!subtitle) return;
        if (!snapshot) {
          // Frappe's 'No sales' is derived from net drawer movement, not
          // submitted sales. Hide an unverified claim rather than mislead.
          // When the governed preview is available, show the actual amount.
          if (String(subtitle.textContent || "").trim() === "No sales") {
            subtitle.textContent = "";
            subtitle.title = "";
          }
          return;
        }

        const amount = Math.abs(snapshot.received).toLocaleString(undefined, {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        });
        const sign = snapshot.received > 0 ? "+" : snapshot.received < 0 ? "-" : "";
        const message = `${sign}${amount} cash received`;
        if (subtitle.textContent !== message) subtitle.textContent = message;
        subtitle.title = "Cash received before till expenses and deposits";
      });
    });
  }

  async function observeClosingShiftResponse(response, generation = STATE.closingReviewGeneration) {
    if (!response?.ok || typeof response.clone !== "function") return;
    let payload;
    try {
      payload = await response.clone().json();
    } catch (_error) {
      return;
    }
    if (generation !== STATE.closingReviewGeneration) return;
    STATE.closingPreview = extractAdjustedCashReceipts(payload);
    STATE.closingReviewNative = extractClosingReviewNative(payload, currentPOSOpeningShiftName());
    patchClosingCashReceivedLabel();
    patchClosingReview();
  }



  // Version-scoped presentation adapter for BrainWise's existing closing
  // dialog. Do not alter native Vue state, payment amounts or submit controls.
  const closingReviewStates = new WeakMap();
  const closingCountEvents = new WeakMap();

  function reviewAmount(value) {
    if ((typeof value !== "number" && typeof value !== "string") ||
        String(value).trim() === "" || !Number.isFinite(Number(value))) return null;
    return Number(value);
  }

  function extractClosingReviewNative(payload, shiftName) {
    const data = payload?.message || payload;
    if (!shiftName || data?.pos_opening_shift !== shiftName ||
        !data.pos_profile || !Array.isArray(data.payment_reconciliation)) return null;
    const rows = data.payment_reconciliation.map(row => ({
      mode: String(row.mode_of_payment || ""),
      expected: reviewAmount(row.expected_amount),
    }));
    if (!rows.length || rows.some(row => !row.mode || row.expected === null) ||
        new Set(rows.map(row => row.mode)).size !== rows.length) return null;
    // The native invoice amounts are historical tender figures. Keep them
    // immutable, and use exact Sales Invoice references for the separate
    // current-settlement display. POS Invoice and return rows stay native.
    const invoices = [];
    const seen = new Set();
    for (const invoice of Array.isArray(data.pos_transactions) ? data.pos_transactions : []) {
      const reference = invoice.sales_invoice;
      if (typeof reference !== "string" || !reference || invoice.pos_invoice ||
          Number(invoice.is_return || 0) || invoice.return_against) continue;
      const untendered = reviewAmount(invoice.outstanding_amount);
      const collected = reviewAmount(invoice.collected_amount);
      if (seen.has(reference) || untendered === null || collected === null) {
        return { shiftName, posProfile: data.pos_profile, rows, invoices: [] };
      }
      seen.add(reference);
      invoices.push({ reference, untendered, collected });
    }
    return { shiftName, posProfile: data.pos_profile, rows, invoices };
  }

  function closingInvoiceSettlements(snapshot, result) {
    const output = new Map();
    if (!snapshot) return output;
    const authorized = result?.opening_shift === snapshot.shiftName &&
      result?.pos_profile === snapshot.posProfile &&
      typeof result.currency === "string" && Boolean(result.currency.trim());
    const currency = authorized ? result.currency + " " : "";
    const details = new Map();
    const ambiguous = new Set();
    if (authorized && Array.isArray(result.invoice_statuses)) {
      for (const row of result.invoice_statuses) {
        if (!row || typeof row.reference !== "string") continue;
        if (details.has(row.reference) || ambiguous.has(row.reference)) {
          ambiguous.add(row.reference);
          details.delete(row.reference);
          continue;
        }
        const outstanding = reviewAmount(row.outstanding_amount);
        if (typeof row.status !== "string" || !row.status.trim() ||
            outstanding === null || typeof row.outstanding_amount !== "number") {
          ambiguous.add(row.reference);
          continue;
        }
        details.set(row.reference, { status: row.status, outstanding });
      }
    }
    for (const invoice of snapshot.invoices || []) {
      const detail = details.get(invoice.reference);
      // Never derive current status from original tender or guess a status
      // for invoices absent from the authorized current-shift response.
      const status = detail?.status === "Partly Paid" ? "Partially Paid" : detail?.status;
      output.set(invoice.reference, {
        current: detail
          ? "Current payment: " + status + " — " + currency +
            reviewNumber(detail.outstanding) + " outstanding"
          : "Current payment: unavailable",
        historical: invoice.untendered > 0
          ? (invoice.collected > 0 ? "Partially paid at sale" : "On account at sale") +
            " — Untendered at sale: " + currency + reviewNumber(invoice.untendered)
          : "",
      });
    }
    return output;
  }

  function patchClosingInvoiceSettlements(dialog, settlements) {
    const marker = "[data-processedge-invoice-settlement]";
    const hidden = "[data-processedge-invoice-historical-hidden]";
    const keep = new Set();
    const keepHidden = new Set();
    const heading = reviewLabel(dialog, "Invoice Details", "h3");
    const section = heading?.closest("button")?.parentElement;
    function hideHistorical(node) {
      if (!node) return;
      keepHidden.add(node);
      if (!node.hasAttribute("data-processedge-invoice-historical-hidden")) {
        node.setAttribute("data-processedge-invoice-historical-hidden", node.style.display);
        node.style.display = "none";
      }
    }
    function patchRow(referenceNode, target, row) {
      const reference = String(referenceNode?.textContent || "").trim();
      const entry = settlements?.get(reference);
      if (!entry || !target) return;
      let note = target.querySelector(marker);
      if (!note) {
        note = document.createElement("div");
        note.setAttribute("data-processedge-invoice-settlement", "");
        note.className = "text-xs font-medium";
        note.style.whiteSpace = "pre-line";
        note.style.overflowWrap = "anywhere";
        target.appendChild(note);
      }
      keep.add(note);
      reviewText(note, [entry.current, entry.historical].filter(Boolean).join("\n"));
      // Native badges and unpaid figures reflect the sale, not settlement.
      // Hide only recognized historical copy when the replacement is present.
      if (entry.historical) {
        for (const badge of (referenceNode.parentElement === target ? target :
          (target === row ? referenceNode.parentElement : target)).querySelectorAll("span")) {
          if (["Partially Paid", "On Account"].includes(String(badge.textContent || "").trim())) {
            hideHistorical(badge);
          }
        }
        for (const amount of row.querySelectorAll("div.text-amber-700")) {
          if (String(amount.textContent || "").trim().startsWith("Unpaid:")) {
            hideHistorical(amount);
          }
        }
      }
    }
    if (section && settlements?.size) {
      for (const row of section.querySelectorAll("tbody > tr")) {
        const cells = row.querySelectorAll("td");
        if (cells.length !== 5) continue;
        patchRow(cells[0].querySelector("span"), cells[1], row);
      }
      for (const row of section.querySelectorAll('[class~="md:hidden"] > div')) {
        const identity = row.querySelector("div.flex.items-center.gap-2");
        // Mobile header is flex; put the multiline note below it, not inside
        // the compact invoice/amount header.
        if (!identity) continue;
        const reference = String(identity.querySelector("span")?.textContent || "").trim();
        if (!settlements.has(reference)) continue;
        patchRow(identity.querySelector("span"), row, row);
      }
    }
    for (const node of dialog.querySelectorAll(marker)) {
      if (!keep.has(node)) node.remove();
    }
    for (const node of dialog.querySelectorAll(hidden)) {
      if (keepHidden.has(node)) continue;
      node.style.display = node.getAttribute("data-processedge-invoice-historical-hidden") || "";
      node.removeAttribute("data-processedge-invoice-historical-hidden");
    }
  }

  function summarizeClosingReview(rows, actualByMode) {
    // The inspected BrainWise dialog formats amounts to two decimal places.
    // This is a display summary, not a replacement for ERPNext posting precision.
    if (!rows.length || actualByMode.size !== rows.length) return null;
    let over = 0;
    let short = 0;
    let totalActual = 0;
    for (const row of rows) {
      const actual = reviewAmount(actualByMode.get(row.mode));
      if (actual === null || actual < 0) return null;
      const expected = reviewAmount(row.expected);
      if (expected === null) return null;
      const cents = Math.round(actual * 100);
      const diff = cents - Math.round(expected * 100);
      if (!Number.isSafeInteger(cents) || !Number.isSafeInteger(diff)) return null;
      totalActual += cents;
      if (diff > 0) over += diff;
      else short -= diff;
    }
    if (!Number.isSafeInteger(over + short) || !Number.isSafeInteger(totalActual)) return null;
    return { net: (over - short) / 100, over: over / 100,
      short: short / 100, absolute: (over + short) / 100, totalActual: totalActual / 100 };
  }

  function reviewText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  function reviewLabel(dialog, text, selector) {
    return Array.from(dialog.querySelectorAll(selector)).find(
      node => String(node.textContent || "").trim() === text
    );
  }

  function reviewNumber(amount) {
    return Number(amount).toLocaleString(undefined, {
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    });
  }


  function reviewCountedActual(input, explicitlyCounted, finalAmount = false) {
    if (!input || (!explicitlyCounted && !(input.disabled && finalAmount))) return null;
    const amount = reviewAmount(input.value);
    return amount !== null && amount >= 0 ? amount : null;
  }

  function closingReviewLines(summary, counted = 0, total = 0) {
    if (!summary) return [
      "Counted: " + counted + " of " + total,
      "Enter actual amounts to review differences",
    ];
    return [
      "Net variance: " + reviewNumber(summary.net),
      "Overage: " + reviewNumber(summary.over),
      "Shortage: " + reviewNumber(summary.short),
      "Absolute variance: " + reviewNumber(summary.absolute),
      summary.absolute > 0 ? "Exceptions detected" : "All payment methods match",
    ];
  }

  function reviewHide(node, hide) {
    if (!node) return;
    const marker = "data-processedge-review-hidden";
    if (hide && !node.hasAttribute(marker)) {
      node.setAttribute(marker, node.style.display);
      node.style.display = "none";
    } else if (!hide && node.hasAttribute(marker)) {
      node.style.display = node.getAttribute(marker) || "";
      node.removeAttribute(marker);
    }
  }

  function reviewPaymentCards(dialog, snapshot) {
    const cards = [];
    for (const heading of dialog.querySelectorAll("h4")) {
      const mode = String(heading.textContent || "").trim();
      const card = heading.closest("div.border.rounded-lg");
      const input = card?.querySelector('input[type="number"]');
      if (!input || input.getAttribute("aria-label") !== "Enter actual amount for " + mode) continue;
      if (snapshot && !snapshot.rows.some(row => row.mode === mode)) continue;
      if (cards.some(row => row.mode === mode)) return [];
      cards.push({ mode, card, heading, input });
    }
    return cards;
  }

  function reviewPaymentVariance(expectedValue, actualValue) {
    const expected = reviewAmount(expectedValue);
    const actual = reviewAmount(actualValue);
    if (expected === null || actual === null || actual < 0) return "";
    const difference = Math.round(actual * 100) - Math.round(expected * 100);
    if (!Number.isSafeInteger(difference)) return "";
    if (difference === 0) return "Balanced";
    return (difference > 0 ? "Overage: " : "Shortage: ") +
      reviewNumber(Math.abs(difference) / 100);
  }

  function patchReviewPaymentCard(row, counted, liveVariance = "") {
    const { card, heading } = row;
    // Leave Vue's original classes, data and submit logic untouched. Neutral
    // paint is reversible and applied only to an explicitly identified card.
    const marker = "data-processedge-count-pending";
    if (!counted && !card.hasAttribute(marker)) {
      card.setAttribute(marker, JSON.stringify([card.style.backgroundColor, card.style.borderColor]));
      card.style.backgroundColor = "transparent";
      card.style.borderColor = "color-mix(in srgb, currentColor 20%, transparent)";
    } else if (counted && card.hasAttribute(marker)) {
      const [background, border] = JSON.parse(card.getAttribute(marker));
      card.style.backgroundColor = background;
      card.style.borderColor = border;
      card.removeAttribute(marker);
    }
    let pending = card.querySelector("[data-processedge-count-status]");
    if (!counted && !pending) {
      pending = document.createElement("p");
      pending.setAttribute("data-processedge-count-status", "");
      pending.className = "text-xs font-medium";
      pending.textContent = "Not Counted";
      heading.insertAdjacentElement("afterend", pending);
    }
    if (counted && pending) pending.remove();

    // Native Input may update Vue's model only on change/blur. While editing,
    // use a separate entered-value preview; never set the native model or input.
    let live = card.querySelector("[data-processedge-live-payment-variance]");
    if (liveVariance && !live) {
      live = document.createElement("p");
      live.setAttribute("data-processedge-live-payment-variance", "");
      live.className = "text-sm font-medium";
      heading.insertAdjacentElement("afterend", live);
    }
    if (liveVariance) reviewText(live, "Entered variance — " + liveVariance);
    else if (live) live.remove();

    for (const badge of card.querySelectorAll("div.flex-shrink-0 > span")) {
      if (/^(✓\s*Balanced|Over\s|Short\s)/.test(String(badge.textContent || "").trim())) {
        reviewHide(badge.parentElement, !counted || Boolean(liveVariance));
      }
    }
    for (const label of card.querySelectorAll("p")) {
      const text = String(label.textContent || "").trim();
      if (!["Cash Over", "Cash Short", "Overage", "Shortage"].includes(text)) continue;
      // The same native discrepancy text is used for every payment method.
      // Generic labels work for cash and noncash without guessing from names.
      reviewText(label, text === "Cash Over" || text === "Overage" ? "Overage" : "Shortage");
      reviewHide(label.closest("div.mt-2.rounded-lg"), !counted || Boolean(liveVariance));
    }
  }

  function patchClosingReview(event) {
    if (!isPOSPage() || typeof document.createElement !== "function") return;
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"], .z-dialog-content, .dialog-content, .frappe-dialog'));
    // Require exactly one innermost recognized closing dialog; blind entry
    // has no native Net Variance summary and must remain untouched.
    const matches = dialogs.filter(dialog =>
      String(dialog.textContent || "").includes("Close POS Shift") &&
      reviewLabel(dialog, "Payment Reconciliation", "h3") &&
      reviewLabel(dialog, "Net Variance", "p"));
    const leaves = matches.filter(dialog => !matches.some(other => other !== dialog && dialog.contains(other)));
    if (leaves.length !== 1) return;
    const dialog = leaves[0];
    const netLabel = reviewLabel(dialog, "Net Variance", "p");
    const nativeValue = netLabel.nextElementSibling;
    if (!nativeValue || nativeValue.tagName !== "P") return;
    const shiftName = currentPOSOpeningShiftName();
    const snapshot = STATE.closingReviewNative;
    // Never announce a green balance based on a net amount, including when
    // the native preview response was missed. Keep native numeric state intact.
    let panel = netLabel.parentElement.querySelector("[data-processedge-variance-review]");
    if (!panel) {
      panel = document.createElement("p");
      panel.setAttribute("data-processedge-variance-review", "");
      panel.setAttribute("aria-live", "polite");
      panel.className = "text-sm font-medium";
      nativeValue.insertAdjacentElement("afterend", panel);
    }
    if (nativeValue.style.display !== "none") nativeValue.style.display = "none";
    const matchingSnapshot = snapshot && snapshot.shiftName === shiftName &&
      String(dialog.textContent || "").includes(snapshot.posProfile) ? snapshot : null;
    const cards = reviewPaymentCards(dialog, matchingSnapshot);
    // Count confirmation belongs to the input element and this preview only.
    // Never infer it from initial zero or from a previous dialog/shift.
    const generationNow = STATE.closingReviewGeneration;
    if (event && (event.type === "input" || event.type === "change")) {
      const row = cards.find(item => item.input === event.target);
      if (row && !row.input.disabled) closingCountEvents.set(row.input, generationNow);
    }
    const actual = new Map();
    for (const row of cards) {
      // POSNext also disables inputs while a submission is in flight.
      // Only its native final-report wording confirms an immutable count.
      const finalAmount = Boolean(reviewLabel(row.card, "Final Amount", "div"));
      const amount = reviewCountedActual(row.input,
        closingCountEvents.get(row.input) === generationNow, finalAmount);
      const expected = matchingSnapshot?.rows.find(item => item.mode === row.mode)?.expected;
      const liveVariance = finalAmount || amount === null ? "" : reviewPaymentVariance(expected, amount);
      patchReviewPaymentCard(row, amount !== null, liveVariance);
      if (amount !== null) actual.set(row.mode, amount);
    }

    // The upstream header is based on signed net, and it drops the minus
    // sign. The complete footer replaces that duplicate, misleading value.
    const header = reviewLabel(dialog, "Total Variance", "div");
    if (header) reviewHide(header.parentElement, true);

    const summary = matchingSnapshot ? summarizeClosingReview(matchingSnapshot.rows, actual) : null;
    const total = matchingSnapshot?.rows.length || cards.length;
    if (panel.style.whiteSpace !== "pre-line") panel.style.whiteSpace = "pre-line";
    if (summary || actual.size < total) {
      reviewText(panel, closingReviewLines(summary, actual.size, total).join("\n"));
    } else {
      reviewText(panel, "Review each payment method — full variance unavailable");
    }
    // Native Total Actual is initialized with zero even before counting.
    // Preserve its value but do not imply a completed count in the review.
    const totalActualLabel = reviewLabel(dialog, "Total Actual", "p");
    const totalActual = totalActualLabel?.nextElementSibling;
    if (totalActual?.tagName === "P") {
      let countHint = totalActualLabel.parentElement.querySelector("[data-processedge-total-count-status]");
      const incomplete = total > 0 && actual.size < total;
      const editing = cards.some(row => !row.input.disabled);
      const liveTotal = editing && summary ? summary.totalActual : null;
      const showHint = incomplete || liveTotal !== null;
      reviewHide(totalActual, showHint);
      if (showHint && !countHint) {
        countHint = document.createElement("p");
        countHint.setAttribute("data-processedge-total-count-status", "");
        countHint.className = "text-sm font-medium";
        totalActual.insertAdjacentElement("afterend", countHint);
      }
      if (incomplete) reviewText(countHint, "Counting pending");
      else if (liveTotal !== null) reviewText(countHint, reviewNumber(liveTotal) + " — Entered");
      else if (countHint) countHint.remove();
    }

    // Current receivables are a separate read-only summary. The original
    // native tender and untendered values must never become posting data.
    const gross = reviewLabel(dialog, "Gross Sales", "div");
    const profile = snapshot?.posProfile;
    if (!gross || !shiftName || !snapshot || snapshot.shiftName !== shiftName ||
        !profile || !String(dialog.textContent || "").includes(profile)) {
      patchClosingInvoiceSettlements(dialog, null);
      return;
    }
    const grossCard = gross.parentElement;
    if (!grossCard?.parentElement?.classList.contains("grid")) {
      patchClosingInvoiceSettlements(dialog, null);
      return;
    }
    for (const [oldLabel, newLabel] of [["Collected", "Original invoice tender"],
      ["Money taken", "Net tender on invoices"], ["On Account", "Untendered at sale"],
      ["Not collected", "Invoiced less original tender"]]) {
      const label = reviewLabel(grossCard.parentElement, oldLabel, "div");
      if (label) reviewText(label, newLabel);
    }
    let due = grossCard.parentElement.querySelector("[data-processedge-current-receivable]");
    if (!due) {
      due = document.createElement("div");
      due.setAttribute("data-processedge-current-receivable", "");
      due.setAttribute("aria-live", "polite");
      due.className = "border rounded-lg p-3 text-sm font-medium";
      grossCard.parentElement.appendChild(due);
    }
    let state = closingReviewStates.get(dialog);
    const generation = STATE.closingReviewGeneration;
    if (state?.shiftName === shiftName && state.generation === generation) {
      reviewText(due, state.message);
      patchClosingInvoiceSettlements(dialog, state.settlements);
      return;
    }
    state = { shiftName, generation, message: "Current outstanding: loading…",
      settlements: closingInvoiceSettlements(snapshot, null) };
    closingReviewStates.set(dialog, state);
    reviewText(due, state.message);
    patchClosingInvoiceSettlements(dialog, state.settlements);
    callAPI("processedge_posnext_override.overrides.closing_review.get_current_receivables",
      { opening_shift: shiftName, include_invoice_statuses: "1" }).then(result => {
      if (closingReviewStates.get(dialog) !== state || !dialog.isConnected ||
          STATE.closingReviewGeneration !== generation ||
          currentPOSOpeningShiftName() !== shiftName) return;
      const balance = reviewAmount(result?.current_outstanding);
      state.message = result?.opening_shift === shiftName && result?.pos_profile === profile &&
        balance !== null && balance >= 0 && result.currency
        ? "Current outstanding: " + result.currency + " " + reviewNumber(balance) + " — Amount still owed"
        : "Current outstanding: unavailable";
      state.settlements = closingInvoiceSettlements(snapshot, result);
      patchClosingReview();
    }).catch(() => {
      if (closingReviewStates.get(dialog) !== state || !dialog.isConnected ||
          STATE.closingReviewGeneration !== generation) return;
      state.message = "Current outstanding: unavailable";
      patchClosingReview();
    });
  }

  function currentPOSOpeningShiftName() {
    // POSNext stores a nested opening-shift document, not always a plain ID.
    try {
      const value = JSON.parse(window.localStorage?.getItem("pos_shift_data") || "null");
      const opening = value?.pos_opening_shift;
      return String(
        typeof opening === "string" ? opening : opening?.name || ""
      ).trim();
    } catch (_error) {
      return "";
    }
  }

  function closingDialogNeedsCashHint(dialog) {
    if (!dialog || !isPOSPage()) return false;
    const content = String(dialog.textContent || "");
    if (!content.includes("Close POS Shift")) return false;
    return Array.from(dialog.querySelectorAll("h4")).some(
      (heading) => /\bcash\b/i.test(String(heading.textContent || "")) &&
        !!heading.closest("div.border.rounded-lg")
    );
  }

  function ensureClosingHintFallback() {
    // frappe-ui createResource may finish rendering before the asynchronous
    // response clone observer has parsed. Schedule just one scoped read of the
    // same already-authorized POSNext closing preview if that observer missed.
    if (STATE.closingPreview || !isPOSPage()) return;
    const candidates = document.querySelectorAll(
      '[role="dialog"], .z-dialog-content, .dialog-content, .frappe-dialog'
    );
    const dialog = Array.from(candidates).find(closingDialogNeedsCashHint);
    if (!dialog) return;

    const shiftName = currentPOSOpeningShiftName();
    if (!shiftName) return;
    const fallback = STATE.closingHintFallback;
    if (fallback.dialog === dialog && fallback.shiftName === shiftName) return;
    if (fallback.timer) window.clearTimeout(fallback.timer);
    fallback.dialog = dialog;
    fallback.shiftName = shiftName;
    fallback.timer = window.setTimeout(async () => {
      fallback.timer = null;
      if (STATE.closingPreview || fallback.pending ||
          !dialog.isConnected || !closingDialogNeedsCashHint(dialog)) return;
      fallback.pending = true;
      try {
        const query = new URLSearchParams({ opening_shift: shiftName });
        // The backend has the same shift-based permission checks as the
        // native POSNext preview; never calculate a cashier scope client-side.
        const response = await window.fetch(
          `/api/method/${CLOSING_DATA_ENDPOINT}?${query.toString()}`,
          { method: "GET", credentials: "include", cache: "no-store",
            headers: { Accept: "application/json" } }
        );
        if (!response.ok) return;
        const payload = await response.json();
        if (fallback.dialog !== dialog || fallback.shiftName !== shiftName ||
            !dialog.isConnected) return;
        const data = payload?.message || payload;
        const responseShift = String(data?.pos_opening_shift || "").trim();
        if (responseShift && responseShift !== shiftName) return;
        STATE.closingPreview = extractAdjustedCashReceipts(payload);
        patchClosingCashReceivedLabel();
      } catch (error) {
        console.warn("ProcessEdge POS: closing hint unavailable", error);
      } finally {
        fallback.pending = false;
      }
    }, 180);
  }

  function patchFetch() {
    if (!window.fetch || window.fetch.__processedgePosnextPatched || !STATE.settings) {
      return;
    }

    const shouldPatchPostingDate = Boolean(STATE.settings.allow_editing_posting_date);
    const shouldObservePrinting = Boolean(
      STATE.settings.edgesuite_receipt_printing_enabled
    );
    // Closing presentation must be observed even when receipt printing and
    // posting-date editing are both disabled.
    const originalFetch = window.fetch.bind(window);
    const patched = async function (input, init) {
      const url = typeof input === "string" ? input : input && input.url;
      let nextInit = init;

      if (
        shouldPatchPostingDate &&
        url &&
        isPOSPage() &&
        invoicePatchField(url)
      ) {
        nextInit = patchRequestPayload(url, init);
      }

      const isClosingPreview = Boolean(url && isPOSPage() && url.includes(CLOSING_DATA_ENDPOINT));
      const isClosingSubmit = Boolean(url && isPOSPage() && url.includes(CLOSING_SUBMIT_ENDPOINT));
      if (isClosingPreview) {
        STATE.closingPreview = null;
        STATE.closingReviewNative = null;
        STATE.closingReviewGeneration += 1;
      }
      const reviewGeneration = STATE.closingReviewGeneration;
      if (isClosingSubmit) STATE.lastSubmittedClosingShift = null;
      const response = await originalFetch(input, nextInit);
      if (isClosingPreview) {
        observeClosingShiftResponse(response, reviewGeneration).catch((error) => {
          console.warn("ProcessEdge POS: closing display observation failed", error);
        });
      }
      if (isClosingSubmit) {
        observeSubmittedClosingShiftResponse(response).catch((error) => {
          console.warn("ProcessEdge POS: closing print handoff failed", error);
        });
      }
      if (
        shouldObservePrinting &&
        url &&
        isPOSPage() &&
        url.includes(SUBMIT_INVOICE_ENDPOINT) &&
        !requestContainsOfflineInvoice(nextInit)
      ) {
        observeSubmittedInvoiceResponse(url, response).catch((error) => {
          console.warn("ProcessEdge POS: submit print observation failed", error);
        });
      }
      return response;
    };

    patched.__processedgePosnextPatched = true;
    patched.__processedgePosnextOriginal = originalFetch;
    window.fetch = patched;
  }

  function findPaymentDialogLeftColumn(dialogBody) {
    if (!dialogBody) return null;

    return (
      Array.from(dialogBody.querySelectorAll("div")).find((node) => {
        const classes = node.classList;
        return (
          classes &&
          classes.contains("lg:col-span-2") &&
          classes.contains("flex") &&
          classes.contains("flex-col")
        );
      }) || null
    );
  }

  function createPostingDateField(dialogBody) {
    if (!dialogBody || dialogBody.querySelector("[data-processedge-posting-date]")) {
      return;
    }

    // PaymentDialog owns a five-column root grid with exactly two structural
    // children: left column (2/5) and payment column (3/5). The posting-date
    // control must live INSIDE the left column. Adding another direct grid child
    // changes the native column allocation and can make Sales Person selection
    // and the partial-payment surface unusable.
    const leftColumn = findPaymentDialogLeftColumn(dialogBody);
    if (!leftColumn) {
      return;
    }

    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-processedge-posting-date", "1");
    wrapper.setAttribute("data-processedge-posting-date-placement", "payment-left-column");
    wrapper.className =
      "bg-blue-50 border border-blue-200 rounded-lg p-2 flex-shrink-0";
    wrapper.innerHTML = [
      '<div class="flex items-center gap-2">',
      '<svg class="w-4 h-4 text-blue-600 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">',
      '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"></path>',
      "</svg>",
      '<label class="text-xs font-medium text-blue-700 flex-shrink-0">Posting Date</label>',
      `<input type="date" value="${STATE.postingDate || getToday()}" class="flex-1 h-8 border border-blue-300 rounded-lg px-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent bg-white" />`,
      "</div>",
      "</div>",
    ].join("");

    const input = wrapper.querySelector("input");
    if (input) {
      input.addEventListener("change", function (event) {
        syncPostingDateInputs(event.target.value, event.target);
        schedulePaymentBridgeRefresh();
      });
    }

    leftColumn.insertBefore(wrapper, leftColumn.firstChild || null);
  }

  function syncPostingDateInputs(value, source) {
    STATE.postingDate = value || getToday();
    document
      .querySelectorAll("[data-processedge-posting-date-global] input[type='date'], [data-processedge-posting-date] input[type='date']")
      .forEach((input) => {
        if (input !== source && input.value !== STATE.postingDate) {
          input.value = STATE.postingDate;
        }
      });
  }

  function createPostingDateHeaderField(header) {
    if (!header || document.querySelector("[data-processedge-posting-date-global]")) {
      return;
    }

    const mainRow = Array.from(header.querySelectorAll("div")).find((node) => {
      const classes = node.classList;
      return classes && classes.contains("flex-1") && classes.contains("justify-between");
    });
    if (!mainRow || mainRow.children.length < 2) {
      return;
    }

    const rightControls = mainRow.children[1];
    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-processedge-posting-date-global", "header");
    wrapper.title = "Posting Date";
    wrapper.style.cssText = [
      "display:flex",
      "align-items:center",
      "gap:5px",
      "height:34px",
      "padding:0 7px",
      "border:1px solid #bfdbfe",
      "border-radius:10px",
      "background:#eff6ff",
      "color:#1d4ed8",
      "flex-shrink:0",
      "box-sizing:border-box",
    ].join(";");

    const icon = document.createElement("span");
    icon.innerHTML = [
      '<svg width="15" height="15" fill="none" stroke="currentColor" viewBox="0 0 24 24">',
      '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"></path>',
      "</svg>",
    ].join("");
    icon.style.cssText = "display:flex;align-items:center;flex:0 0 auto;";

    const label = document.createElement("span");
    label.textContent = "Posting Date";
    label.style.cssText = "font-size:11px;font-weight:700;white-space:nowrap;";

    const input = document.createElement("input");
    input.type = "date";
    input.value = STATE.postingDate || getToday();
    input.setAttribute("aria-label", "Posting Date");
    input.style.cssText = [
      "height:26px",
      "width:132px",
      "border:0",
      "outline:0",
      "background:transparent",
      "color:#1e3a8a",
      "font-size:12px",
      "font-weight:600",
      "padding:0",
    ].join(";");
    input.addEventListener("change", (event) => {
      syncPostingDateInputs(event.target.value, event.target);
    });

    wrapper.appendChild(icon);
    wrapper.appendChild(label);
    wrapper.appendChild(input);

    const applyResponsive = () => {
      const mobile = window.innerWidth < 768;
      label.style.display = mobile ? "none" : "inline";
      input.style.width = mobile ? "112px" : "132px";
      wrapper.style.padding = mobile ? "0 5px" : "0 7px";
    };
    applyResponsive();
    window.addEventListener("resize", applyResponsive, { passive: true });

    rightControls.insertBefore(wrapper, rightControls.firstChild || null);
  }

  function createFloatingPostingDateField() {
    if (document.querySelector("[data-processedge-posting-date-global]")) {
      return;
    }

    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-processedge-posting-date-global", "floating");
    wrapper.style.cssText = [
      "position:fixed",
      "right:12px",
      "top:76px",
      "z-index:8500",
      "display:flex",
      "align-items:center",
      "gap:5px",
      "height:34px",
      "padding:0 7px",
      "border:1px solid #bfdbfe",
      "border-radius:10px",
      "background:#eff6ff",
      "box-shadow:0 8px 24px rgba(15,23,42,.12)",
      "color:#1d4ed8",
    ].join(";");

    wrapper.innerHTML = [
      '<svg width="15" height="15" fill="none" stroke="currentColor" viewBox="0 0 24 24">',
      '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"></path>',
      "</svg>",
      '<input type="date" aria-label="Posting Date" value="' +
        (STATE.postingDate || getToday()) +
        '" style="height:26px;width:116px;border:0;outline:0;background:transparent;color:#1e3a8a;font-size:12px;font-weight:600;padding:0;" />',
    ].join("");

    const input = wrapper.querySelector("input");
    input.addEventListener("change", (event) => {
      syncPostingDateInputs(event.target.value, event.target);
    });

    document.body.appendChild(wrapper);
  }

  function injectPostingDateIntoPage() {
    if (!STATE.settings || !STATE.settings.allow_editing_posting_date) {
      document.querySelectorAll("[data-processedge-posting-date-global]").forEach((node) => node.remove());
      return;
    }

    const posButton = document.querySelector("button[title='POS Next'], button[aria-label='POS Next']");
    const header =
      (posButton && posButton.closest(".sticky")) ||
      Array.from(document.querySelectorAll("div.sticky")).find((node) => node.classList.contains("top-0"));

    if (header) {
      createPostingDateHeaderField(header);
      const floating = document.querySelector("[data-processedge-posting-date-global='floating']");
      if (floating) floating.remove();
      return;
    }

    createFloatingPostingDateField();
  }

  function unlockRateInputs() {
    if (!STATE.settings || !STATE.settings.allow_editable_selling_price) {
      return;
    }

    const dialogs = Array.from(document.querySelectorAll("[role='dialog'], .dialog-content, .frappe-dialog, .z-dialog-content"));
    dialogs.forEach((dialog) => {
      const text = dialog.textContent || "";
      if (!text.includes("Edit Item Details")) {
        return;
      }

      const rateLabels = Array.from(dialog.querySelectorAll("label")).filter((label) =>
        (label.textContent || "").trim() === "Rate"
      );

      rateLabels.forEach((label) => {
        const section = label.parentElement;
        if (!section) {
          return;
        }

        const input = section.querySelector("input[type='number']");
        if (!input) {
          return;
        }

        input.readOnly = false;
        input.removeAttribute("readonly");
        input.disabled = false;
        input.removeAttribute("disabled");
        input.classList.remove("cursor-not-allowed", "bg-gray-50");
        input.classList.add("bg-white");
        input.title = "Rate can be edited";

        const warning = section.querySelector("p");
        if (warning && /locked|disabled/i.test(warning.textContent || "")) {
          warning.style.display = "none";
        }
      });
    });
  }

  function normalizedLabelText(value) {
    return String(value || "").replace(/\*/g, "").trim();
  }

  function findDialogField(dialog, labelText) {
    if (!dialog) return null;
    const label = Array.from(dialog.querySelectorAll("label")).find(
      (item) => normalizedLabelText(item.textContent) === labelText
    );
    if (!label) return null;

    const forId = label.getAttribute("for");
    if (forId) {
      const escaped = window.CSS && typeof window.CSS.escape === "function" ? window.CSS.escape(forId) : forId;
      const byId = dialog.querySelector("#" + escaped);
      if (byId) return byId;
    }

    const container = label.parentElement;
    return container ? container.querySelector("input:not([type='hidden']), select, textarea") : null;
  }

  function fieldValue(dialog, labelText) {
    const control = findDialogField(dialog, labelText);
    return control && typeof control.value === "string" ? control.value.trim() : "";
  }

  function findVueComponentInstance(element, componentName) {
    let node = element;
    while (node) {
      let instance = node.__vueParentComponent || null;
      while (instance) {
        const type = instance.type || {};
        const name = type.__name || type.name || "";
        if (name === componentName) {
          return instance;
        }
        instance = instance.parent || null;
      }
      node = node.parentElement;
    }
    return null;
  }

  function isBlankCustomerPhone(dialog) {
    const phone = findDialogField(dialog, "Mobile Number");
    return !phone || !String(phone.value || "").trim();
  }

  async function createCustomerWithoutPhone(dialog, button) {
    if (!customerActionAllowed("create") || !dialog || !button || button.dataset.processedgeSubmitting === "1") {
      return;
    }

    const firstName = fieldValue(dialog, "First Name");
    const lastName = fieldValue(dialog, "Last Name");
    const customerName =
      fieldValue(dialog, "Customer Name") || [firstName, lastName].filter(Boolean).join(" ");

    if (!customerName) {
      showPOSAlert("Customer Name is required.", "orange");
      return;
    }

    button.dataset.processedgeSubmitting = "1";
    button.disabled = true;
    const previousText = button.textContent;
    button.textContent = "Creating...";

    try {
      const customer = await callAPI("pos_next.api.customers.create_customer", {
        customer_name: customerName,
        mobile_no: "",
        email_id: fieldValue(dialog, "Email"),
        customer_group: fieldValue(dialog, "Customer Group"),
        territory: fieldValue(dialog, "Territory"),
        custom_governorate: fieldValue(dialog, "Governorate"),
        custom_district: fieldValue(dialog, "District"),
        custom_first_name: firstName,
        custom_last_name: lastName,
        custom_is_publish: 1,
        pos_profile: STATE.settings && STATE.settings.pos_profile ? STATE.settings.pos_profile : "",
      });

      const component = findVueComponentInstance(dialog, "CreateCustomerDialog");
      if (component && typeof component.emit === "function") {
        component.emit("customer-created", customer);
        component.emit("update:modelValue", false);
      } else {
        const cancelButton = Array.from(dialog.querySelectorAll("button")).find(
          (item) => (item.textContent || "").trim() === "Cancel"
        );
        if (cancelButton) cancelButton.click();
      }

      showPOSAlert("Customer created without phone number.", "green");
    } catch (error) {
      const message =
        error && error.message ? error.message : "Unable to create customer without phone number.";
      showPOSAlert(message, "orange");
    } finally {
      button.dataset.processedgeSubmitting = "0";
      button.disabled = false;
      button.textContent = previousText || "Create Customer";
    }
  }

  function customerIdentityIsReady(dialog) {
    const firstNameField = findDialogField(dialog, "First Name");
    const lastNameField = findDialogField(dialog, "Last Name");

    if (firstNameField || lastNameField) {
      return Boolean(
        firstNameField &&
          lastNameField &&
          String(firstNameField.value || "").trim() &&
          String(lastNameField.value || "").trim()
      );
    }

    return Boolean(fieldValue(dialog, "Customer Name"));
  }

  function markPhoneOptional(dialog) {
    const phoneLabel = Array.from(dialog.querySelectorAll("label")).find(
      (item) => normalizedLabelText(item.textContent) === "Mobile Number"
    );
    if (!phoneLabel) return;

    const requiredMarker = Array.from(phoneLabel.querySelectorAll("span")).find(
      (item) => String(item.textContent || "").trim() === "*"
    );
    if (requiredMarker) {
      requiredMarker.style.display = "none";
      requiredMarker.setAttribute("data-processedge-phone-required-marker", "hidden");
    }

    if (!phoneLabel.querySelector("[data-processedge-phone-optional-label]")) {
      const optional = document.createElement("span");
      optional.setAttribute("data-processedge-phone-optional-label", "1");
      optional.className = "text-xs text-gray-400 ms-1";
      optional.textContent = "(optional)";
      phoneLabel.appendChild(optional);
    }
  }

  function findNativeCreateCustomerButton(dialog) {
    if (!dialog) return null;
    return Array.from(dialog.querySelectorAll("button")).find(
      (item) =>
        !item.hasAttribute("data-processedge-create-customer-without-phone") &&
        (item.textContent || "").trim() === "Create Customer"
    ) || null;
  }

  function removeOptionalPhoneFallback(dialog, nativeCreateButton) {
    if (!dialog) return;

    dialog
      .querySelectorAll("[data-processedge-create-customer-without-phone]")
      .forEach((node) => node.remove());

    const nativeButton = nativeCreateButton || findNativeCreateCustomerButton(dialog);
    if (nativeButton && nativeButton.dataset.processedgeHiddenForPhoneFallback === "1") {
      nativeButton.style.display = "";
      nativeButton.removeAttribute("data-processedge-hidden-for-phone-fallback");
    }
  }

  function ensureOptionalPhoneFallback(dialog) {
    if (!dialog) return;

    const nativeCreateButton = findNativeCreateCustomerButton(dialog);
    if (!nativeCreateButton) return;

    const permissionBlocked = (dialog.textContent || "").includes("Permission Required");
    const canCreateWithoutPhone =
      !permissionBlocked && customerIdentityIsReady(dialog) && isBlankCustomerPhone(dialog);

    // Current POSNext builds handle optional phone natively. Stand down whenever
    // Vue has already enabled its own Create Customer action.
    if (!canCreateWithoutPhone || !nativeCreateButton.disabled) {
      removeOptionalPhoneFallback(dialog, nativeCreateButton);
      return;
    }

    // Older POSNext 2.0 frontends can keep the native button disabled even when
    // the server/profile policy allows a blank phone. Do not fight Vue over the
    // disabled attribute: render one extension-owned action that delegates to
    // the same POSNext customer API.
    let fallback = dialog.querySelector(
      "[data-processedge-create-customer-without-phone]"
    );

    if (!fallback) {
      fallback = document.createElement("button");
      fallback.type = "button";
      fallback.setAttribute("data-processedge-create-customer-without-phone", "1");
      fallback.textContent = "Create Customer";
      fallback.className =
        "inline-flex items-center justify-center rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 active:bg-blue-800 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50 disabled:cursor-not-allowed";
      fallback.style.cssText =
        "min-height:36px;border:0;border-radius:8px;padding:8px 16px;background:#2563eb;color:#fff;font-weight:700;cursor:pointer;";

      fallback.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        createCustomerWithoutPhone(dialog, fallback);
      });

      nativeCreateButton.parentElement.insertBefore(fallback, nativeCreateButton);
    }

    if (nativeCreateButton.dataset.processedgeHiddenForPhoneFallback !== "1") {
      nativeCreateButton.style.display = "none";
      nativeCreateButton.setAttribute(
        "data-processedge-hidden-for-phone-fallback",
        "1"
      );
    }
  }

  function bindLegacyOptionalPhoneInputs(dialog) {
    ["Customer Name", "First Name", "Last Name", "Mobile Number"].forEach((labelText) => {
      const input = findDialogField(dialog, labelText);
      if (!input || input.dataset.processedgeOptionalPhoneInputBound) return;

      input.dataset.processedgeOptionalPhoneInputBound = "1";
      const refresh = () => {
        window.requestAnimationFrame(() => ensureOptionalPhoneFallback(dialog));
      };
      input.addEventListener("input", refresh);
      input.addEventListener("change", refresh);
    });
  }

  // Presentation only: native create/update APIs still enforce permissions.
  const customerActionDisplays = new WeakMap();

  function customerActionAllowed(action) {
    if (action !== "create" && action !== "write") return false;
    const value = STATE.settings?.["customer_" + action + "_allowed"];
    return value === 1 || value === true || value === "1";
  }

  function customerActionKind(button) {
    const title = String(button.getAttribute("title") || "").trim().toLowerCase();
    const aria = String(button.getAttribute("aria-label") || "").trim().toLowerCase();
    if (title === "create new customer" || aria === "create new customer") return "create";
    if (title === "edit customer details" || aria === "edit customer details") return "write";
    // The pinned native search dropdown has a separate paragraph label.
    const label = String(button.querySelector("p")?.textContent || "").trim();
    if (label === "Create New Customer") return "create";
    return null;
  }

  function patchCustomerActionPermissions() {
    for (const button of document.querySelectorAll("button")) {
      const action = customerActionKind(button);
      if (action && !customerActionAllowed(action)) {
        if (!customerActionDisplays.has(button)) {
          customerActionDisplays.set(button, [
            button.style.getPropertyValue("display"),
            button.style.getPropertyPriority("display"),
          ]);
        }
        if (button.style.getPropertyValue("display") !== "none" ||
            button.style.getPropertyPriority("display") !== "important") {
          button.style.setProperty("display", "none", "important");
        }
      } else if (customerActionDisplays.has(button)) {
        const [display, priority] = customerActionDisplays.get(button);
        if (display) button.style.setProperty("display", display, priority);
        else button.style.removeProperty("display");
        customerActionDisplays.delete(button);
      }
    }
  }

  function injectOptionalCustomerPhoneAction() {
    const requirePhone =
      !STATE.settings || STATE.settings.require_customer_phone === undefined
        ? true
        : Boolean(Number(STATE.settings.require_customer_phone));

    const dialogs = Array.from(
      document.querySelectorAll("[role='dialog'], .dialog-content, .frappe-dialog, .z-dialog-content")
    ).filter((dialog) => (dialog.textContent || "").includes("Create New Customer"));

    if (requirePhone) {
      dialogs.forEach((dialog) => removeOptionalPhoneFallback(dialog));
      return;
    }
    if (!customerActionAllowed("create")) {
      dialogs.forEach((dialog) => removeOptionalPhoneFallback(dialog));
      return;
    }

    dialogs.forEach((dialog) => {
      markPhoneOptional(dialog);
      bindLegacyOptionalPhoneInputs(dialog);
      ensureOptionalPhoneFallback(dialog);
    });
  }

  const MOBILE_PARTIAL_PAYMENT_ATTR = "data-processedge-mobile-partial-payment";

  function normalizedButtonText(button) {
    return String((button && button.textContent) || "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function isNativeCompletionButton(button) {
    const text = normalizedButtonText(button);
    return (
      text === "Complete Payment" ||
      text === "Partial Payment" ||
      text === "Processing..."
    );
  }

  function findDesktopCompletionButton(dialog) {
    if (!dialog) return null;

    const desktopRows = Array.from(
      dialog.querySelectorAll("div.hidden.lg\\:flex.items-center.gap-2")
    );

    for (const row of desktopRows) {
      const buttons = Array.from(row.querySelectorAll("button"));
      if (!buttons.length) continue;

      // POSNext renders the completion action last in the desktop action row.
      // Prefer the semantic label when available, but fall back to the final
      // button so translations do not break the compatibility bridge.
      const semantic = buttons.find(isNativeCompletionButton);
      if (semantic) return semantic;

      return buttons[buttons.length - 1] || null;
    }

    return null;
  }

  function findMobilePaymentSection(dialog) {
    if (!dialog) return null;

    const explicit = dialog.querySelector("div.lg\\:hidden.flex.flex-col");
    if (explicit) return explicit;

    // Fallback for minor upstream class changes: find the mobile-only section
    // containing the remaining-balance Pay action.
    return Array.from(dialog.querySelectorAll("div")).find((node) => {
      if (!node.classList || !node.classList.contains("lg:hidden")) return false;
      return Array.from(node.querySelectorAll("button")).some((button) =>
        /^Pay\s+/i.test(normalizedButtonText(button))
      );
    }) || null;
  }

  function removeMobilePartialPaymentBridge(scope) {
    if (!scope) return;
    scope
      .querySelectorAll(`[${MOBILE_PARTIAL_PAYMENT_ATTR}]`)
      .forEach((node) => node.remove());
  }

  function findPaymentColumnForMobileSection(mobileSection) {
    if (!mobileSection) return null;

    let node = mobileSection.parentElement;
    while (node && node !== document.body) {
      if (
        node.classList &&
        node.classList.contains("lg:col-span-3") &&
        node.classList.contains("flex") &&
        node.classList.contains("flex-col")
      ) {
        return node;
      }
      node = node.parentElement;
    }

    return mobileSection.parentElement || null;
  }

  function injectMobilePartialPaymentAction() {
    const mobileSections = Array.from(
      document.querySelectorAll("div.lg\\:hidden.flex.flex-col")
    );

    mobileSections.forEach((mobileSection) => {
      const paymentColumn = findPaymentColumnForMobileSection(mobileSection);
      if (!paymentColumn) return;

      const existingBridge = mobileSection.querySelector(
        `[${MOBILE_PARTIAL_PAYMENT_ATTR}]`
      );

      // If BrainWise has shipped the native mobile completion/partial action,
      // the extension must immediately stand down to avoid duplicate controls.
      const nativeMobileCompletionButton = Array.from(
        mobileSection.querySelectorAll("button")
      ).find(
        (button) =>
          !button.hasAttribute(MOBILE_PARTIAL_PAYMENT_ATTR) &&
          isNativeCompletionButton(button)
      );

      if (nativeMobileCompletionButton) {
        removeMobilePartialPaymentBridge(mobileSection);
        return;
      }

      const desktopCompletionButton = findDesktopCompletionButton(paymentColumn);

      // POSNext already computes canComplete correctly for partial payments.
      // When the hidden desktop completion action is enabled while the mobile
      // completion action is absent, expose that same action on mobile.
      if (!desktopCompletionButton || desktopCompletionButton.disabled) {
        if (existingBridge) existingBridge.remove();
        return;
      }

      const hasOutstandingPayAction = Array.from(
        mobileSection.querySelectorAll("button")
      ).some(
        (button) =>
          !button.hasAttribute(MOBILE_PARTIAL_PAYMENT_ATTR) &&
          /^Pay\s+/i.test(normalizedButtonText(button))
      );

      if (!hasOutstandingPayAction) {
        if (existingBridge) existingBridge.remove();
        return;
      }

      let mobileButton = existingBridge;
      if (!mobileButton) {
        mobileButton = document.createElement("button");
        mobileButton.type = "button";
        mobileButton.setAttribute(MOBILE_PARTIAL_PAYMENT_ATTR, "1");
        mobileButton.textContent = "Partial Payment";
        mobileButton.className =
          "w-full inline-flex items-center justify-center gap-2 text-sm font-semibold px-5 rounded-lg bg-blue-600 text-white active:bg-blue-800 focus:outline-none";
        mobileButton.style.cssText =
          "width:100%;min-height:40px;border:0;border-radius:8px;padding:8px 16px;font-weight:700;cursor:pointer;";

        mobileButton.addEventListener("click", function () {
          const currentPaymentColumn =
            findPaymentColumnForMobileSection(mobileSection);
          const currentDesktopButton =
            findDesktopCompletionButton(currentPaymentColumn);
          if (!currentDesktopButton || currentDesktopButton.disabled) return;
          currentDesktopButton.click();
        });

        mobileSection.appendChild(mobileButton);
      }
    });
  }

  // Present the pinned POSNext connectivity state without duplicating its
  // server monitor, offline queue, checkout guards or reconnection logic.
  let lastPOSOfflineState = null;

  function posOfflineNotice(state) {
    if (state?.isOffline !== true) return "";
    const reason = state.manualOffline === true ? "Manual offline mode is enabled. " :
      state.serverOnline === false ? "Server connection unavailable. " :
      state.browserOnline === false ? "Your browser reports no connection. " : "";
    return "Offline mode active — " + reason +
      "Sales saved offline are pending sync. Server-dependent actions may be unavailable.";
  }

  function patchPOSOfflineNotice(event) {
    if (!isPOSPage() || typeof document.createElement !== "function") return;
    const detail = event?.detail;
    if (typeof detail?.isOffline === "boolean") lastPOSOfflineState = detail;

    // Use the existing accessible header control as the version-scoped
    // mount contract. No independent decision about whether to accept sales.
    const controls = Array.from(document.querySelectorAll(
      'button[aria-label="Offline mode active"], button[aria-label="Online mode active"]'
    ));
    if (controls.length !== 1) return;
    const control = controls[0];
    const header = control.closest("div.sticky.top-0");
    if (!header) return;
    const nativeOffline = control.getAttribute("aria-label") === "Offline mode active";
    const state = typeof detail?.isOffline === "boolean" ? detail :
      lastPOSOfflineState?.isOffline === nativeOffline ? lastPOSOfflineState :
      { isOffline: nativeOffline };
    const message = posOfflineNotice(state);
    let notice = header.querySelector("[data-processedge-offline-notice]");
    if (!message) {
      notice?.remove();
      return;
    }
    if (!notice) {
      notice = document.createElement("div");
      notice.setAttribute("data-processedge-offline-notice", "");
      notice.setAttribute("role", "status");
      notice.setAttribute("aria-live", "polite");
      notice.className = "px-3 py-2 text-sm font-semibold text-pos-ink";
      notice.style.borderBlockStart = "1px solid currentColor";
      notice.style.overflowWrap = "anywhere";
      header.appendChild(notice);
    }
    reviewText(notice, message);
  }

  function patchUI() {
    patchPOSOfflineNotice();
    patchClosingCashReceivedLabel();
    patchClosingReview();
    ensureClosingHintFallback();
    injectEODBrowserPrintAction();
    patchCustomerActionPermissions();
    injectOptionalCustomerPhoneAction();
    unlockRateInputs();
    injectCashierExpenseAction();
    injectMobilePartialPaymentAction();
    injectEdgeSuiteReceiptAction();
    injectEdgeSuitePrinterAction();

    if (!STATE.settings || !STATE.settings.allow_editing_posting_date) {
      return;
    }

    injectPostingDateIntoPage();

    const dialogTitles = Array.from(document.querySelectorAll("[role='dialog'], .dialog-content, .frappe-dialog, .z-dialog-content"));
    dialogTitles.forEach((dialog) => {
      if (!dialog || dialog.querySelector("[data-processedge-posting-date]")) {
        return;
      }

      const text = dialog.textContent || "";
      if (
        text.includes("Complete Payment") ||
        text.includes("Complete Sales Order") ||
        text.includes("Payment") ||
        text.includes("Amount Paid")
      ) {
        createPostingDateField(dialog);
      }
    });
  }

  let paymentBridgeRefreshScheduled = false;

  function schedulePaymentBridgeRefresh() {
    if (paymentBridgeRefreshScheduled || !isPOSPage()) {
      return;
    }

    paymentBridgeRefreshScheduled = true;
    window.setTimeout(function () {
      window.requestAnimationFrame(function () {
        paymentBridgeRefreshScheduled = false;
        injectMobilePartialPaymentAction();
      });
    }, 0);
  }

  function isNativePOSExpenseButton(target) {
    const button = target && target.closest ? target.closest("button") : null;
    if (!button) return null;

    const title = String(button.getAttribute("title") || "").trim();
    const text = normalizedButtonText(button);
    if (
      title === "Record POS expense" ||
      text === "POS Expense" ||
      text.includes("POS Expense")
    ) {
      return button;
    }
    return null;
  }

  function bindNativePOSExpenseRouting() {
    if (document.documentElement.hasAttribute("data-processedge-pos-expense-routing")) {
      return;
    }

    document.documentElement.setAttribute("data-processedge-pos-expense-routing", "1");
    document.addEventListener(
      "click",
      (event) => {
        const button = isNativePOSExpenseButton(event.target);
        if (!button) return;

        const bridge = STATE.cashierExpense.bridge || {};
        if (!bridge.available || !bridge.enabled || !bridge.show_action) {
          return;
        }

        // Stop POSNext from opening its own ExpenseDialog. On legacy Neotex
        // profiles that endpoint can be disabled even while RetailEdge Cashier
        // Expense is the correct operational workflow.
        event.preventDefault();
        event.stopPropagation();
        if (typeof event.stopImmediatePropagation === "function") {
          event.stopImmediatePropagation();
        }
        openCashierExpenseDialog();
      },
      true
    );
  }

  function bindPaymentBridgeRefreshEvents() {
    if (document.documentElement.hasAttribute("data-processedge-partial-payment-events")) {
      return;
    }

    document.documentElement.setAttribute("data-processedge-partial-payment-events", "1");

    ["click", "input", "change"].forEach((eventName) => {
      document.addEventListener(eventName, schedulePaymentBridgeRefresh, true);
    });
  }


  let cashierBridgeRefreshInFlight = false;
  let cashierBridgeRefreshTimer = null;

  async function refreshCashierExpenseBridge() {
    if (!isPOSPage() || cashierBridgeRefreshInFlight) return;
    cashierBridgeRefreshInFlight = true;
    try {
      await loadCashierExpenseBridge();
      injectCashierExpenseAction();
    } finally {
      cashierBridgeRefreshInFlight = false;
    }
  }

  function scheduleCashierExpenseBridgeRefresh(delay = 750) {
    if (!isPOSPage()) return;
    if (cashierBridgeRefreshTimer) window.clearTimeout(cashierBridgeRefreshTimer);
    cashierBridgeRefreshTimer = window.setTimeout(() => {
      cashierBridgeRefreshTimer = null;
      void refreshCashierExpenseBridge();
    }, delay);
  }

  function bindCashierExpenseBridgeRefreshEvents() {
    // POSNext's Vite route remains mounted while the user opens a shift.
    // Capability state loaded during boot may therefore become stale.
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) scheduleCashierExpenseBridgeRefresh(200);
    });
    window.addEventListener("focus", () => scheduleCashierExpenseBridgeRefresh(200));
    document.addEventListener("click", (event) => {
      const button = event.target?.closest?.("button");
      if (!button) return;
      const label = [button.textContent || "", button.getAttribute("title") || "", button.getAttribute("aria-label") || ""].join(" ").trim().toLowerCase();
      if (!/(open|start|close|end).*shift|shift.*(open|start|close|end)/.test(label)) return;
      // Allow the POSNext shift API to finish before fetching fresh capabilities.
      window.setTimeout(() => scheduleCashierExpenseBridgeRefresh(0), 1200);
      window.setTimeout(() => scheduleCashierExpenseBridgeRefresh(0), 4000);
    }, true);
  }

  function startObserver() {
    if (STATE.observer) {
      STATE.observer.disconnect();
    }

    STATE.observer = new MutationObserver(function () {
      patchUI();
    });

    STATE.observer.observe(document.body, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  }

  async function boot() {
    if (!isPOSPage()) {
      return;
    }

    window.addEventListener("offlineStateChange", patchPOSOfflineNotice);
    patchPOSOfflineNotice();
    await loadSettings();
    await loadCashierExpenseBridge();
    patchFetch();
    document.addEventListener("input", patchClosingReview, true);
    document.addEventListener("change", patchClosingReview, true);
    patchUI();
    bindNativePOSExpenseRouting();
    bindPaymentBridgeRefreshEvents();
    bindCashierExpenseBridgeRefreshEvents();
    startObserver();
  }

  if (
    window.__PROCESS_EDGE_POSNEXT_TEST_MODE__ &&
    window.location.hostname === "processedge-test.invalid"
  ) {
    window.__ProcessEdgePOSNextPrintingTest = Object.freeze({
      state: STATE,
      submittedInvoiceFromResponse,
      requestContainsOfflineInvoice,
      printEdgeSuiteInvoice,
      observeSubmittedInvoiceResponse,
      scheduleDialogEdgeSuiteAutoPrint,
      edgeSuitePrinterSetupUrl,
      isLocalOnlyReceiptName,
      extractAdjustedCashReceipts,
      extractClosingReviewNative,
      closingInvoiceSettlements,
      patchClosingInvoiceSettlements,
      posOfflineNotice,
      patchPOSOfflineNotice,
      customerActionAllowed,
      patchCustomerActionPermissions,
      summarizeClosingReview,
      reviewCountedActual,
      reviewPaymentVariance,
      closingReviewLines,
      patchClosingReview,
      patchClosingCashReceivedLabel,
      ensureClosingHintFallback,
      currentPOSOpeningShiftName,
      patchFetch,
      submittedClosingShiftFromResponse,
      eodBrowserPrintUrl,
      injectEODBrowserPrintAction,
    });
    return;
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
