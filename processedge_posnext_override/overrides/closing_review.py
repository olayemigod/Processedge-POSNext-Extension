"""Presentation-only closing receivables; RetailEdge remains the scope authority."""
from math import isfinite

import frappe


def _invoice_statuses(rows):
    """Return only validated display fields; missing or ambiguous data stays unknown."""
    if not isinstance(rows, list):
        return None
    result, seen = [], set()
    for row in rows:
        if not isinstance(row, dict):
            return None
        reference, status = row.get("reference"), row.get("status")
        amount = row.get("outstanding_amount")
        if (not isinstance(reference, str) or not reference.strip() or reference in seen
                or not isinstance(status, str) or not status.strip()
                or isinstance(amount, bool) or not isinstance(amount, (float, int))
                or not isfinite(amount)):
            return None
        seen.add(reference)
        result.append({"reference": reference, "status": status, "outstanding_amount": amount})
    return result


@frappe.whitelist()
def get_current_receivables(opening_shift, include_invoice_statuses=False):
    """Return an aggregate and optional settlement detail for the exact authorized shift.

    Do not call POSNext's closing-data builder, which may submit printed drafts.
    This endpoint performs no posting or shift transition and does not grant
    general Sales Invoice access. Both the native shift and RetailEdge's
    existing branch-aware My Work provider must authorize the same identity.
    """
    if not isinstance(opening_shift, str) or not opening_shift.strip():
        frappe.throw(frappe._("Select your open shift."), frappe.PermissionError)
    shift = frappe.get_doc("POS Opening Shift", opening_shift)
    shift.check_permission("read")
    if shift.user != frappe.session.user or shift.docstatus != 1 or shift.status != "Open":
        frappe.throw(frappe._("Only your own open shift can be reviewed."), frappe.PermissionError)

    include_details = include_invoice_statuses is True or include_invoice_statuses in ("1", "true", 1)
    if "retailedge" not in frappe.get_installed_apps():
        result = {"opening_shift": opening_shift, "pos_profile": shift.pos_profile,
                  "currency": "", "current_outstanding": None, "outstanding_count": None}
        if include_details:
            result["invoice_statuses"] = None
        return result
    provider = frappe.get_attr("retailedge.cashier_self_service.get_my_cashier_activity")
    activity = provider(include_shift_invoice_statuses=True) if include_details else provider()
    scoped = activity.get("shift") or {}
    if (activity.get("user") != frappe.session.user
            or activity.get("company") != shift.company
            or not scoped.get("open")
            or scoped.get("opening_shift") != opening_shift
            or scoped.get("pos_profile") != shift.pos_profile):
        frappe.throw(frappe._("The working company, branch and open shift do not match."), frappe.PermissionError)
    amount = scoped.get("outstanding_total")
    count = scoped.get("outstanding_count")
    if amount is not None and (not isfinite(float(amount)) or float(amount) < 0):
        amount, count = None, None
    result = {
        "opening_shift": opening_shift,
        "pos_profile": shift.pos_profile,
        "currency": activity.get("currency") or "",
        "current_outstanding": amount,
        "outstanding_count": count,
    }
    if include_details:
        result["invoice_statuses"] = _invoice_statuses(scoped.get("invoice_statuses"))
    return result
