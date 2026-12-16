"""Preserve POSNext's native salesperson permission boundary.

The pinned POSNext preloader calls the picker even for Disabled profiles.
There are no picker records to return in that configuration.
"""
import frappe
from frappe import _
from pos_next.api.pos_profile import get_sales_persons as native_get_sales_persons


@frappe.whitelist()
def get_sales_persons(pos_profile=None):
    user = frappe.session.user
    if not pos_profile or not user or user == "Guest":
        frappe.throw(_("You don't have access to this POS Profile"), frappe.PermissionError)
    if not frappe.db.exists("POS Profile User", {"parent": pos_profile, "user": user}):
        frappe.throw(_("You don't have access to this POS Profile"), frappe.PermissionError)

    if frappe.db.has_column("POS Settings", "enable_sales_persons"):
        mode = frappe.db.get_value("POS Settings", {"pos_profile": pos_profile}, "enable_sales_persons")
        if mode == "Disabled":
            return []

    # Enabled or unknown configuration: retain native document permissions,
    # company filtering, and original picker response; never elevate access.
    return native_get_sales_persons(pos_profile=pos_profile)
