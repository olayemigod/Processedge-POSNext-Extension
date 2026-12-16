"""Disabled optional picker must not require a broad master permission."""
import importlib.util
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import Mock, patch

import pytest

SOURCE = Path(__file__).resolve().parents[1] / "overrides" / "optional_sales_persons.py"


def load():
    frappe = ModuleType("frappe")
    frappe.whitelist = lambda *a, **k: lambda fn: fn
    frappe._ = lambda message: message
    frappe.PermissionError = PermissionError
    frappe.session = SimpleNamespace(user="cashier")
    frappe.db = SimpleNamespace(exists=Mock(return_value=True),
                               has_column=Mock(return_value=True),
                               get_value=Mock(return_value="Disabled"))
    frappe.throw = Mock(side_effect=lambda message, exc: (_ for _ in ()).throw(exc(message)))
    native = Mock(return_value=[{"name": "Sales Person 1"}])
    upstream = ModuleType("pos_next.api.pos_profile")
    upstream.get_sales_persons = native
    spec = importlib.util.spec_from_file_location("_optional_sales_person_cache", SOURCE)
    module = importlib.util.module_from_spec(spec)
    with patch.dict(sys.modules, {"frappe": frappe, "pos_next.api.pos_profile": upstream}):
        spec.loader.exec_module(module)
    return module, frappe, native


def test_disabled_assigned_profile_returns_no_sales_person_data():
    module, frappe, native = load()
    assert module.get_sales_persons("Profile") == []
    frappe.db.exists.assert_called_once_with("POS Profile User", {"parent": "Profile", "user": "cashier"})
    native.assert_not_called()


@pytest.mark.parametrize("profile,user,assigned", [(None,"cashier",True), ("Profile","Guest",True), ("Other","cashier",False)])
def test_unauthorized_profile_is_rejected_before_settings_read(profile, user, assigned):
    module, frappe, native = load()
    frappe.session.user = user
    frappe.db.exists.return_value = assigned
    with pytest.raises(PermissionError):
        module.get_sales_persons(profile)
    frappe.db.get_value.assert_not_called()
    native.assert_not_called()


@pytest.mark.parametrize("mode", ["Single", "Multiple", None, "Unknown"])
def test_enabled_or_unknown_configuration_keeps_native_permission_checks(mode):
    module, frappe, native = load()
    frappe.db.get_value.return_value = mode
    assert module.get_sales_persons("Profile") == native.return_value
    native.assert_called_once_with(pos_profile="Profile")
    native.side_effect = PermissionError
    with pytest.raises(PermissionError):
        module.get_sales_persons("Profile")


def test_missing_field_delegates_without_assuming_disabled():
    module, frappe, native = load()
    frappe.db.has_column.return_value = False
    module.get_sales_persons("Profile")
    frappe.db.get_value.assert_not_called()
    native.assert_called_once_with(pos_profile="Profile")
