"""The ONE place a Hope table may be deliberately left out of the database.

scripts/reconcile.py checks every Hope table that has rows in the dump: it
must either be staged (and so loaded, or archived by load_catalogs_and_archive)
or be listed here with a reason. Anything else is reported as MISSED, so an
omission can no longer pass silently. Adding a table here is a decision -
write down why.
"""
from __future__ import annotations

# table (db_drmnigeria or hope_master) -> why it is not loaded
SKIPPED_TABLES: dict[str, str] = {
    # user decision 2026-12-01
    "snomed_masters": "SNOMED terminology - user: skip",
    "snomed_mapping_masters": "SNOMED cross-maps - user: skip",
    "snomed_sct_hl7": "SNOMED HL7 codes - user: skip",
    # not relevant to a Nigerian hospital
    "pharmacy_masters": "US pharmacy directory (NCPDP)",
    "zips": "US zip codes",
    "drug_dosageform_routes": "US vendor drug database (not requested)",
    # unreadable / not hospital data
    "insurance_companies": "DRM Hope's bundled US payer reference list (7,193: Medicare MACs, BCBS, "
                           "UnitedHealthcare...); none is a Royan payer. Royan's HMOs are tariff_standards "
                           "(load_hmo). 2026-12-02: pipeline 'hmo' loaded these into royan_hmos; removed.",
    "hl7_messages":"5.7 GB of outbound HL7 interface copies (immunisation registry / lab VXU, ORU; "
                    "first rows are NIST test messages); the data itself is staged from immunizations, "
                    "laboratory_hl7_results and laboratory_results. Parsing it held 5.7 GB in memory.",
    "inboxes":"internal staff messages; bodies CryptoJS-AES encrypted (U2FsdGVkX1...)",
    "outboxes": "internal staff messages; bodies encrypted",
    "audits": "Hope system change log",
    "error_service_logs": "Hope system error log",
    "login_attempts": "Hope login log",
    "cake_sessions": "Hope web sessions",
    "audit_trails": "Hope (master) system log",
    # Hope application internals (CakePHP ACL / UI config)
    "aros": "Hope ACL", "acos": "Hope ACL", "aros_acos": "Hope ACL",
    "session_permissions": "Hope ACL", "package_permissions": "Hope ACL",
    "module_permissions": "Hope ACL", "assigned_module_permissions": "Hope ACL",
    "linked_modules": "Hope UI config", "widgets": "Hope UI config",
    "user_dashboard_charts": "Hope UI config", "configurations": "Hope app config",
    "opts": "Hope app config", "opt_tables": "Hope app config",
    "facility_user_mappings": "Hope (master) login-to-facility mapping",
    "facility_database_mappings": "Hope (master) database routing",
    # US interoperability code sets with no use in Royan
    "cqmreports": "US CQM reporting", "cqmlists": "US CQM reporting",
    "hl7_203_identifier_types": "US HL7 code set", "hl7_0190_address_types": "US HL7 code set",
    "hl7_0004_patient_classes": "US HL7 code set", "hl7_0201_phvs_telecommunications": "US HL7 code set",
    "hl7_0202_telecommunication_equipment_types": "US HL7 code set", "hl7_admission_types": "US HL7 code set",
    "hl7_0322_completionstatuses": "US HL7 code set", "hl7_nip_002": "US HL7 code set", "hl7_nips": "US HL7 code set",
    "phvs_financial_classes": "US PHVS code set", "phvs_financial_class": "US PHVS code set",
    "phvs_observation_identifiers": "US PHVS code set", "phvs_relationships": "US PHVS code set",
    "phvs_publicity_codes": "US PHVS code set", "phvs_immunization_registry_status": "US PHVS code set",
    "phvs_value_types": "US PHVS code set", "phvs_visits": "US PHVS code set",
    "phvs_modifierorqualifier_cdc": "US PHVS code set",
}
