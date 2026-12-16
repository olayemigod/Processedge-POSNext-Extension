app_name = "processedge_posnext_override"
app_title = "ProcessEdge POSNext Override"
app_publisher = "ProcessEdge Solutions"
app_description = "POSNext overrides for editable price and posting date control"
app_email = "processedgeng@gmail.com"
app_license = "MIT"
app_home = "/desk/posnext"
app_logo_url = "/assets/processedge_posnext_override/images/pos-next-app-icon.svg"

add_to_apps_screen = [
    {
        "name": app_name,
        "logo": app_logo_url,
        "title": "POS Next",
        "route": app_home,
        "sequence_id": 3,
    }
]

required_apps = ["erpnext", "pos_next"]

app_include_js = [
    "processedge_posnext_override.bundle.js",
]

web_include_js = [
    "processedge_posnext_override.bundle.js",
]

fixtures = []

after_install = "processedge_posnext_override.install.after_install"
after_migrate = "processedge_posnext_override.install.after_migrate"

after_request = ["processedge_posnext_override.request_hooks.inject_pos_page_script"]

doc_events = {
    "POS Settings": {
        "validate": "processedge_posnext_override.overrides.pos_settings.apply_app_settings_to_doc",
    },
    "Sales Invoice": {
        "validate": "processedge_posnext_override.overrides.sales_invoice.validate_pos_invoice_posting_date",
    },
    "POS Closing Shift": {
        "before_submit": "processedge_posnext_override.overrides.closing_draft_safety.prevent_unprinted_draft_deletion_on_close",
    },
}

override_whitelisted_methods = {
    "pos_next.api.pos_profile.get_sales_persons": "processedge_posnext_override.overrides.optional_sales_persons.get_sales_persons",
    "pos_next.pos_next.doctype.pos_settings.pos_settings.get_pos_settings": "processedge_posnext_override.overrides.pos_settings.get_pos_settings_override",
    "pos_next.api.shifts.get_closing_shift_data": "processedge_posnext_override.overrides.closing_shift.get_closing_shift_data",
}

pos_next_bootstrap_settings = [
    "processedge_posnext_override.overrides.pos_settings.extend_bootstrap_settings",
]
