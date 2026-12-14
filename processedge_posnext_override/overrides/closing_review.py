"""Presentation-only closing receivables; RetailEdge remains the scope authority."""
from math import isfinite

import frappe


@frappe.whitelist()
def get_current_receivables(opening_shift):
    """Return an aggregate for the current cashier's exact authorized open shift.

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

    if "retailedge" not in frappe.get_installed_apps():
        return {"opening_shift": opening_shift, "pos_profile": shift.pos_profile,
                "currency": "", "current_outstanding": None, "outstanding_count": None}
    provider = frappe.get_attr("retailedge.cashier_self_service.get_my_cashier_activity")
    activity = provider()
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
    return {
        "opening_shift": opening_shift,
        "pos_profile": shift.pos_profile,
        "currency": activity.get("currency") or "",
        "current_outstanding": amount,
        "outstanding_count": count,
    }
