"""Read-only extension contract; use the real scoped RetailEdge provider."""
import importlib.util
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import Mock, patch

import pytest

SOURCE = Path(__file__).resolve().parents[1] / "overrides" / "closing_review.py"


def _load():
    frappe = ModuleType("frappe")
    frappe.whitelist = lambda *args, **kwargs: lambda fn: fn
    frappe._ = lambda text: text
    frappe.PermissionError = PermissionError
    frappe.session = SimpleNamespace(user="cashier")
    frappe.get_installed_apps = lambda: ["retailedge"]
    frappe.throw = Mock(side_effect=lambda text, exc: (_ for _ in ()).throw(exc(text)))
    shift = SimpleNamespace(user="cashier", docstatus=1, status="Open",
                            company="Company", pos_profile="Profile", check_permission=Mock())
    frappe.get_doc = Mock(return_value=shift)
    provider = Mock(return_value={
        "user": "cashier", "company": "Company", "currency": "NGN",
        "shift": {"open": True, "opening_shift": "OS-1", "pos_profile": "Profile",
                  "outstanding_total": 5000, "outstanding_count": 1},
        "recent_activity": [{"private": "not returned"}],
    })
    frappe.get_attr = Mock(return_value=provider)
    spec = importlib.util.spec_from_file_location("_closing_review_contract", SOURCE)
    module = importlib.util.module_from_spec(spec)
    with patch.dict(sys.modules, {"frappe": frappe}):
        spec.loader.exec_module(module)
    return module, frappe, shift, provider


def test_current_receivables_reuses_authorized_provider_and_returns_only_summary():
    module, frappe, shift, provider = _load()
    assert module.get_current_receivables("OS-1") == {
        "opening_shift": "OS-1", "pos_profile": "Profile",
        "currency": "NGN", "current_outstanding": 5000, "outstanding_count": 1,
    }
    shift.check_permission.assert_called_once_with("read")
    provider.assert_called_once_with()


@pytest.mark.parametrize("attribute,value", [("user", "other"), ("status", "Closed"), ("docstatus", 0)])
def test_wrong_shift_denied_before_provider(attribute, value):
    module, frappe, shift, provider = _load()
    setattr(shift, attribute, value)
    with pytest.raises(PermissionError):
        module.get_current_receivables("OS-1")
    provider.assert_not_called()


def test_native_permission_denial_is_preserved():
    module, frappe, shift, provider = _load()
    shift.check_permission.side_effect = PermissionError
    with pytest.raises(PermissionError):
        module.get_current_receivables("OS-1")
    provider.assert_not_called()


def test_provider_scope_mismatch_denied():
    module, frappe, shift, provider = _load()
    provider.return_value["shift"]["opening_shift"] = "OS-2"
    with pytest.raises(PermissionError):
        module.get_current_receivables("OS-1")


def test_unknown_and_zero_are_distinct():
    module, frappe, shift, provider = _load()
    provider.return_value["shift"]["outstanding_total"] = None
    assert module.get_current_receivables("OS-1")["current_outstanding"] is None
    provider.return_value["shift"]["outstanding_total"] = 0
    assert module.get_current_receivables("OS-1")["current_outstanding"] == 0
