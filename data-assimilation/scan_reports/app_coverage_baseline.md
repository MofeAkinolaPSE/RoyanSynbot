# App coverage

- app-referenced tables: 240  |  populated: 37  |  EMPTY: 203

| table | rows | app files | loaded by |
|---|---:|---:|---|
| royan_billing | 0 | 35 | accounting_ledger, billing, billing_archive, canonical_adapter |
| royan_encounters | 0 | 30 | admissions, db_loader, dedupe_legacy_encounters, enrichment_loader |
| royan_payments | 0 | 23 | accounting_ledger, db_loader, payments, seed_demo |
| royan_prescriptions | 0 | 18 | canonical_adapter, db_loader, dispensing, enrichment_loader |
| fin_journals | 0 | 17 | sage_import |
| royan_drug_formulary | 0 | 17 | backfill_dispensing_formulary, db_loader, dispensing, extract_pharmacy_pricing |
| royan_lab_orders | 0 | 17 | backfill_lab_test_names, canonical_adapter, db_loader, enrichment_loader |
| fin_sales_invoices | 0 | 15 | - |
| royan_dispensing | 0 | 15 | backfill_dispensing_formulary, db_loader, dispensing, gold_etl |
| royan_encounter_notes | 0 | 14 | db_loader, dedupe_legacy_encounters, hope_notes, load_notes |
| royan_inventory_batches | 0 | 14 | db_loader, hope_history, load_hope_department_stock, load_pharmacy_catalog |
| royan_insurance_claims | 0 | 12 | db_loader, enrichment_loader, insurance_claims |
| royan_lab_results | 0 | 12 | db_loader, gold_etl, lab_hl7_results, lab_results |
| royan_patient_insurance | 0 | 12 | db_loader, load_patient_insurance, pipeline |
| royan_bill_items | 0 | 11 | - |
| fin_products | 0 | 10 | - |
| fin_batches | 0 | 9 | - |
| fin_customer_receipts | 0 | 9 | - |
| fin_sage_invoices | 0 | 9 | hope_charges, sage_import |
| fin_supplier_bills | 0 | 9 | - |
| royan_radiology_orders | 0 | 9 | db_loader, dedupe_legacy_encounters, load_radiology_orders, load_radiology_results |
| fin_hope_charges | 0 | 8 | hope_charges, stage_fin_tables_from_hopefull |
| fin_journal_lines | 0 | 8 | sage_import |
| royan_appointments | 0 | 8 | appointments, db_loader, seed_demo |
| royan_tasks | 0 | 8 | - |
| royan_vitals | 0 | 8 | db_loader, load_vitals, vitals |
| fin_cost_layers | 0 | 7 | - |
| fin_credit_notes | 0 | 7 | - |
| fin_inventory_transactions | 0 | 7 | - |
| fin_sage_gl_lines | 0 | 7 | sage_import |
| royan_appointment_slots | 0 | 7 | appointments, db_loader, link_slot_doctors, seed_demo |
| royan_beds | 0 | 7 | admissions, db_loader, gold_etl, seed_demo |
| royan_timesheets | 0 | 7 | - |
| fin_hope_payers | 0 | 6 | hope_charges, stage_fin_tables_from_hopefull |
| royan_equipment_maintenance | 0 | 6 | - |
| royan_leave_requests | 0 | 6 | - |
| fin_audit_events | 0 | 5 | hope_charges, hope_history |
| fin_customer_refunds | 0 | 5 | - |
| fin_debit_notes | 0 | 5 | - |
| fin_hist_purchase_lines | 0 | 5 | hope_history |
| fin_sage_receipts | 0 | 5 | sage_import |
| fin_sage_reports | 0 | 5 | sage_import |
| fin_source_postings | 0 | 5 | - |
| fin_stock_loans | 0 | 5 | - |
| fin_supplier_payments | 0 | 5 | - |
| royan_department_stock | 0 | 5 | load_hope_department_stock |
| royan_facility_audits | 0 | 5 | - |
| royan_maintenance_tasks | 0 | 5 | - |
| royan_payroll_records | 0 | 5 | - |
| royan_radiology_catalog | 0 | 5 | catalogs_and_archive, db_loader, load_catalogs_and_archive |
| fin_ar_allocations | 0 | 4 | - |
| fin_cash_vouchers | 0 | 4 | - |
| fin_cleared_lines | 0 | 4 | - |
| fin_hope_payer_accounts | 0 | 4 | hope_charges |
| fin_sage_customers | 0 | 4 | hope_charges, sage_import |
| fin_sage_receipt_invoices | 0 | 4 | sage_import |
| fin_stock_adjustments | 0 | 4 | - |
| fin_validation_events | 0 | 4 | - |
| royan_calendar_events | 0 | 4 | - |
| royan_clinical_diagnoses | 0 | 4 | - |
| royan_clinical_event_log | 0 | 4 | - |
| royan_discharge_records | 0 | 4 | db_loader, discharge_records, enrichment_loader, load_discharge_records |
| royan_gl_snapshot | 0 | 4 | - |
| royan_patient_consent | 0 | 4 | - |
| royan_replenishment_requests | 0 | 4 | - |
| fin_hope_purchases | 0 | 3 | load_hope_purchases |
| fin_recalls | 0 | 3 | - |
| fin_reconciliations | 0 | 3 | - |
| fin_sage_recon_items | 0 | 3 | sage_import |
| fin_sales_invoice_lines | 0 | 3 | - |
| fin_stock_count_lines | 0 | 3 | - |
| fin_stock_counts | 0 | 3 | - |
| fin_supplier_bill_lines | 0 | 3 | - |
| royan_admission_requests | 0 | 3 | - |
| royan_coverage_authorizations | 0 | 3 | - |
| royan_drug_inventory | 0 | 3 | - |
| royan_icd10_codes | 0 | 3 | - |
| royan_immunisation | 0 | 3 | db_loader, immunisation, load_immunisation |
| royan_incident_reports | 0 | 3 | - |
| royan_inventory_events | 0 | 3 | - |
| royan_mar_entries | 0 | 3 | - |
| royan_medication_admin | 0 | 3 | gold_etl |
| royan_pharmacy_item_rates | 0 | 3 | load_pharmacy_item_rates, pharmacy_item_rates |
| royan_procurement_shipments | 0 | 3 | seed_demo |
| royan_projects | 0 | 3 | - |
| royan_radiology_report_templates | 0 | 3 | db_loader, radiology_report_templates |
| royan_report_templates | 0 | 3 | - |
| royan_rooms | 0 | 3 | - |
| royan_staff_registrations | 0 | 3 | - |
| royan_staff_shifts | 0 | 3 | - |
| royan_triage | 0 | 3 | - |
| royan_ward_stay_history | 0 | 3 | db_loader, load_ward_stay_history, ward_stay_history |
| royan_wards | 0 | 3 | admissions, db_loader, field_maps, master_data |
| fin_ap_allocations | 0 | 2 | - |
| fin_ar_alert_events | 0 | 2 | - |
| fin_budget_lines | 0 | 2 | - |
| fin_control_runs | 0 | 2 | - |
| fin_fixed_assets | 0 | 2 | - |
| fin_hope_purchase_items | 0 | 2 | load_hope_purchases |
| fin_migration_batches | 0 | 2 | sage_import |
| fin_recall_items | 0 | 2 | - |
| fin_stock_adjustment_lines | 0 | 2 | - |
| royan_agent_memory | 0 | 2 | - |
| royan_allergies | 0 | 2 | allergen_catalog |
| royan_bill_adjustments | 0 | 2 | - |
| royan_billing_transactions | 0 | 2 | billing_archive, db_loader, load_billing_archive, payments |
| royan_doctor_consultation_fees | 0 | 2 | - |
| royan_exam_template_findings | 0 | 2 | db_loader, exam_templates |
| royan_hefamaa_checklist | 0 | 2 | - |
| royan_hmo_plans | 0 | 2 | - |
| royan_hmo_service_reviews | 0 | 2 | - |
| royan_import_jobs | 0 | 2 | - |
| royan_incident_log | 0 | 2 | - |
| royan_infection_control | 0 | 2 | - |
| royan_inpatient_bill_lines | 0 | 2 | - |
| royan_lab_specimens | 0 | 2 | - |
| royan_lab_test_templates | 0 | 2 | - |
| royan_maintenance_assets | 0 | 2 | - |
| royan_mdm_audit | 0 | 2 | - |
| royan_mdm_change_requests | 0 | 2 | - |
| royan_newborn_assessment | 0 | 2 | - |
| royan_nursing_care_plans | 0 | 2 | - |
| royan_patient_postings | 0 | 2 | - |
| royan_payer_contacts | 0 | 2 | - |
| royan_payment_transactions | 0 | 2 | - |
| royan_procedure_catalog | 0 | 2 | master_loader |
| royan_radiology_report_template_texts | 0 | 2 | db_loader, radiology_report_templates |
| royan_room_assignments | 0 | 2 | - |
| royan_sales_returns | 0 | 2 | - |
| royan_service_releases | 0 | 2 | - |
| royan_theatre_cases | 0 | 2 | - |
| fin_accounting_events | 0 | 1 | - |
| fin_ar_alert_rules | 0 | 1 | - |
| fin_bank_statement_lines | 0 | 1 | - |
| fin_bank_statements | 0 | 1 | - |
| fin_budget_targets | 0 | 1 | - |
| fin_budgets | 0 | 1 | - |
| fin_cash_voucher_lines | 0 | 1 | - |
| fin_credit_note_lines | 0 | 1 | - |
| fin_data_issue_actions | 0 | 1 | - |
| fin_data_issues | 0 | 1 | - |
| fin_debit_note_lines | 0 | 1 | - |
| fin_depreciation_lines | 0 | 1 | - |
| fin_depreciation_runs | 0 | 1 | - |
| fin_layer_consumptions | 0 | 1 | - |
| fin_number_sequences | 0 | 1 | - |
| fin_sage_uploads | 0 | 1 | - |
| fin_stock_loan_returns | 0 | 1 | - |
| royan_account_receipts | 0 | 1 | accounting_ledger, load_phase_a3 |
| royan_allergen_catalog | 0 | 1 | allergen_catalog, db_loader |
| royan_anc_records | 0 | 1 | - |
| royan_anc_visits | 0 | 1 | - |
| royan_billing_summaries | 0 | 1 | billing_archive, db_loader, load_billing_archive |
| royan_capability_status_history | 0 | 1 | - |
| royan_chat_history | 0 | 1 | seed_demo |
| royan_clinic_templates | 0 | 1 | - |
| royan_clinical_reminders | 0 | 1 | - |
| royan_consent_records | 0 | 1 | - |
| royan_coverage_rules | 0 | 1 | - |
| royan_delivery_records | 0 | 1 | - |
| royan_department_stock_moves | 0 | 1 | - |
| royan_discount_requests | 0 | 1 | accounting_ledger, load_phase_a3 |
| royan_doctor_schedule_blocks | 0 | 1 | db_loader, load_phase_a3, ward_services_and_ops |
| royan_drug_interactions | 0 | 1 | - |
| royan_encounter_note_addenda | 0 | 1 | - |
| royan_exam_templates | 0 | 1 | db_loader, exam_templates |
| royan_executive_briefings | 0 | 1 | - |
| royan_fluid_balance | 0 | 1 | - |
| royan_hope_reference_archive | 0 | 1 | extract_remaining_valuable, load_catalogs_and_archive |
| royan_intents | 0 | 1 | - |
| royan_kiosk_checkins | 0 | 1 | - |
| royan_kpi_promotions | 0 | 1 | - |
| royan_lab_reference_ranges | 0 | 1 | - |
| royan_medication_administration | 0 | 1 | load_phase_a3, ward_services_and_ops |
| royan_note_template_texts | 0 | 1 | db_loader, note_templates |
| royan_note_templates | 0 | 1 | db_loader, note_templates |
| royan_notification_logs | 0 | 1 | - |
| royan_nursing_flowsheet | 0 | 1 | load_nursing_flowsheet, nursing_flowsheet |
| royan_order_set_items | 0 | 1 | db_loader, order_sets |
| royan_order_sets | 0 | 1 | db_loader, order_sets |
| royan_partograph | 0 | 1 | - |
| royan_patient_card_transactions | 0 | 1 | accounting_ledger, load_phase_a3 |
| royan_patient_documents | 0 | 1 | load_phase_a3, ward_services_and_ops |
| royan_payer_service_prices | 0 | 1 | db_loader |
| royan_problem_list | 0 | 1 | dedupe_legacy_encounters |
| royan_record_reports | 0 | 1 | - |
| royan_referrals | 0 | 1 | - |
| royan_remediation_actions | 0 | 1 | - |
| royan_settlement_billings | 0 | 1 | accounting_ledger, load_phase_a3 |
| royan_signatures | 0 | 1 | - |
| royan_smart_phrase_options | 0 | 1 | db_loader, smart_phrases |
| royan_smart_phrases | 0 | 1 | db_loader, smart_phrases |
| royan_sms_templates | 0 | 1 | - |
| royan_specialist_notes | 0 | 1 | - |
| royan_staff_signatures | 0 | 1 | - |
| royan_store_reorder_requests | 0 | 1 | - |
| royan_surgery_catalog | 0 | 1 | load_catalogs_and_archive |
| royan_tariff_catalog | 0 | 1 | db_loader, tariff_catalog |
| royan_telemedicine_sessions | 0 | 1 | - |
| royan_transition_audit | 0 | 1 | - |
| royan_voucher_entries | 0 | 1 | accounting_ledger, load_phase_a3 |
| royan_ward_consumption | 0 | 1 | load_phase_a3, ward_services_and_ops |
| royan_ward_service_charges | 0 | 1 | load_phase_a3, ward_services_and_ops |
| royan_patients | 67,338 | 34 | accounting_ledger, canonical_adapter, db_loader, enrichment_loader |
| royan_staff | 2 | 34 | db_loader, enrichment, enrichment_loader, extract_staff |
| fin_accounts | 88 | 22 | sage_import |
| royan_users | 2 | 20 | seed_demo |
| fin_settings | 1 | 19 | sage_import |
| royan_hmos | 7,193 | 14 | db_loader, enrichment, enrichment_loader, extract_hmo_corporate |
| fin_bank_accounts | 4 | 13 | sage_import |
| fin_legal_entities | 1 | 11 | - |
| fin_customers | 1 | 8 | hope_charges, sage_import |
| royan_lab_catalog | 20 | 8 | backfill_lab_test_names, db_loader, enrichment, enrichment_loader |
| fin_fiscal_years | 1 | 7 | sage_import |
| fin_periods | 12 | 7 | - |
| fin_account_mappings | 34 | 5 | sage_import |
| royan_audit_logs | 89 | 5 | - |
| royan_departments | 20 | 5 | enrichment, enrichment_loader, gold_etl, master_data |
| royan_diagnosis_catalog | 30 | 4 | db_loader, diagnosis_catalog, master_loader |
| royan_presence_sessions | 1 | 4 | - |
| fin_asset_categories | 6 | 3 | sage_import |
| fin_organizations | 1 | 3 | - |
| royan_alerts | 6 | 3 | seed_demo |
| royan_billing_settings | 2 | 3 | - |
| royan_capability_proposals | 5 | 3 | - |
| royan_capability_signals | 9 | 3 | - |
| royan_service_catalog | 5 | 3 | db_loader, gold_loader, load_excel |
| royan_twin_nodes | 8 | 3 | - |
| royan_consultation_tariffs | 22 | 2 | - |
| royan_note_titles | 5 | 2 | - |
| royan_twin_anomaly_events | 72 | 2 | - |
| fin_departments | 20 | 1 | - |
| royan_hope_sync_runs | 2 | 1 | db_loader |
| royan_refresh_tokens | 2 | 1 | - |
| royan_service_categories | 27 | 1 | - |
| royan_stores | 8 | 1 | - |
| royan_twin_dependency_edges | 6 | 1 | - |
| royan_twin_state_history | 144 | 1 | - |
| royan_vaccine_schedule | 76 | 1 | - |
| royan_workflow_transitions | 16 | 1 | - |