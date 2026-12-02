# Reconciliation: dump -> staging -> database

- Hope tables with rows: 318
- staged in full: 269
- **MISSED: 0**   **TRUNCATED: 0**   skipped by policy: 49
- steps flagged REVIEW (low yield): 4   FAILED steps: 2

## D. Steps to review

- **pipeline_patient_insurance** (low yield): entity patient_insurance skipped (no_source_table) - loaded nothing; covered by load_patient_insurance (Hope new_insurances) and load_hmo
- **pipeline_theatre** (low yield): entity theatre skipped (no_source_table) - loaded nothing
- **pipeline_operations** (low yield): entity operations skipped (no_source_table) - loaded nothing
- **load_purchase_batches** (low yield): purchase_batches wrote 6 of 37 rows (16%)
- **run_enrichment**: FAILED
- **run_gold_etl**: FAILED

## C. Skipped by policy

| table | rows | reason |
|---|---:|---|
| inboxes | 2,248,665 | internal staff messages; bodies CryptoJS-AES encrypted (U2FsdGVkX1...) |
| snomed_masters | 1,000,561 | SNOMED terminology - user: skip |
| audits | 300,114 | Hope system change log |
| drug_dosageform_routes | 203,597 | US vendor drug database (not requested) |
| pharmacy_masters | 99,989 | US pharmacy directory (NCPDP) |
| snomed_mapping_masters | 91,780 | SNOMED cross-maps - user: skip |
| zips | 42,521 | US zip codes |
| hl7_messages | 19,407 | 5.7 GB of outbound HL7 interface copies (immunisation registry / lab VXU, ORU; first rows are NIST test messages); the data itself is staged from immunizations, laboratory_hl7_results and laboratory_results. Parsing it held 5.7 GB in memory. |
| outboxes | 6,543 | internal staff messages; bodies encrypted |
| aros_acos | 5,125 | Hope ACL |
| acos | 3,051 | Hope ACL |
| widgets | 2,094 | Hope UI config |
| linked_modules | 562 | Hope UI config |
| aros | 544 | Hope ACL |
| error_service_logs | 207 | Hope system error log |
| session_permissions | 204 | Hope ACL |
| hl7_203_identifier_types | 86 | US HL7 code set |
| snomed_sct_hl7 | 42 | SNOMED HL7 codes - user: skip |
| cqmreports | 33 | US CQM reporting |
| cqmlists | 31 | US CQM reporting |
| phvs_financial_classes | 31 | US PHVS code set |
| configurations | 25 | Hope app config |
| package_permissions | 25 | Hope ACL |
| phvs_observation_identifiers | 25 | US PHVS code set |
| opt_tables | 19 | Hope app config |
| hl7_0190_address_types | 13 | US HL7 code set |
| phvs_relationships | 13 | US PHVS code set |
| phvs_publicity_codes | 12 | US PHVS code set |
| hl7_0004_patient_classes | 9 | US HL7 code set |
| hl7_0201_phvs_telecommunications | 9 | US HL7 code set |
| hl7_0202_telecommunication_equipment_types | 9 | US HL7 code set |
| phvs_financial_class | 9 | US PHVS code set |
| hl7_admission_types | 7 | US HL7 code set |
| opts | 7 | Hope app config |
| phvs_immunization_registry_status | 6 | US PHVS code set |
| phvs_value_types | 5 | US PHVS code set |
| hl7_0322_completionstatuses | 4 | US HL7 code set |
| hl7_nip_002 | 4 | US HL7 code set |
| hl7_nips | 4 | US HL7 code set |
| phvs_visits | 4 | US PHVS code set |
| user_dashboard_charts | 4 | Hope UI config |
| phvs_modifierorqualifier_cdc | 3 | US PHVS code set |
| hope_master.login_attempts | 879 | Hope login log |
| hope_master.facility_user_mappings | 303 | Hope (master) login-to-facility mapping |
| hope_master.cake_sessions | 180 | Hope web sessions |
| hope_master.module_permissions | 115 | Hope ACL |
| hope_master.assigned_module_permissions | 111 | Hope ACL |
| hope_master.audit_trails | 9 | Hope (master) system log |
| hope_master.facility_database_mappings | 1 | Hope (master) database routing |

## E. Database (tables with rows)

| table | rows |
|---|---:|
| royan_hope_reference_archive | 1,193,127 |
| royan_encounters | 1,089,112 |
| royan_lab_results | 973,219 |
| royan_dispensing | 686,237 |
| royan_billing_transactions | 466,503 |
| royan_billing_summaries | 373,418 |
| royan_payments | 278,374 |
| royan_lab_orders | 234,380 |
| royan_voucher_entries | 81,273 |
| royan_account_receipts | 56,067 |
| royan_ward_service_charges | 33,254 |
| royan_patient_card_transactions | 31,775 |
| royan_inventory_batches | 17,964 |
| royan_ward_consumption | 11,112 |
| royan_patient_documents | 10,792 |
| royan_encounter_notes | 3,364 |
| royan_discount_requests | 2,207 |
| royan_doctor_schedule_blocks | 749 |
| royan_twin_state_history | 646 |
| royan_settlement_billings | 302 |
| royan_radiology_catalog | 211 |
| royan_surgery_catalog | 112 |
| royan_medication_administration | 109 |
| royan_audit_logs | 58 |
| royan_twin_anomaly_events | 57 |
| royan_hope_sync_runs | 25 |
| royan_presence_sessions | 16 |
| royan_twin_nodes | 8 |
| royan_gold_etl_runs | 5 |
| royan_refresh_tokens | 1 |
| royan_alerts | 1 |

### Reference archive by Hope table

| table | rows |
|---|---:|
| new_crop_prescription | 543,034 |
| ndc_masters | 102,327 |
| pharmacy_item_details | 92,005 |
| pharmacy_tariff_amounts | 91,638 |
| accounts | 74,571 |
| loinc_masters | 72,625 |
| voucher_logs | 67,643 |
| orderset_other_categories | 43,074 |
| store_requisition_particulars | 23,843 |
| ambulatory_result_outboxes | 19,378 |
| patient_orders | 9,063 |
| elderly_medications | 8,940 |
| inventory_pharmacy_sales_returns_details | 7,950 |
| tariff_amount_logs | 7,929 |
| inventory_pharmacy_sales_returns | 5,283 |
| consultants | 2,456 |
| loinc_maps | 2,449 |
| pharmacy_item_rates | 2,060 |
| multiple_order_containts | 1,993 |
| panel_mappings | 1,779 |
| cities | 1,100 |
| pharmacy_items | 1,013 |
| suggested_drugs | 968 |
| new_crop_allergies | 896 |
| stock_maintenance_details | 836 |
| vaccine_drugs | 711 |
| districts | 633 |
| loinc_ln_hl7 | 594 |
| product_rates | 551 |
| inventory_trackings | 549 |
| specimen_collection_options | 463 |
| physician_speciality_codes | 426 |
| users | 393 |
| tariff_amount_types | 317 |
| hl7_v3_observation_method | 281 |
| designations | 276 |
| immunizations | 256 |
| patient_audits | 254 |
| master_currencies | 244 |
| other_treatments | 243 |
| products | 214 |
| licensure_types | 200 |
| treatment_medications | 172 |
| phvs_measureofunit | 151 |
| laboratory_aoe_codes | 147 |
| accounting_groups | 145 |
| inventory_suppliers | 130 |
| treatment_medication_details | 130 |
| states | 121 |
| review_date_time_slots | 106 |
| visit_types | 94 |
| master_states | 88 |
| religions | 83 |
| ucums | 78 |
| service_sub_categories | 71 |
| phvs_vaccines_mvxs | 63 |
| phvs_icd9cms | 59 |
| roles | 58 |
| specimen_addictives | 57 |
| phvs_adminsroutes | 47 |
| settlement_billing_options | 47 |
| sign_symptoms | 42 |
| patient_document_types | 42 |
| hr_details | 38 |
| voucher_references | 38 |
| specimen_types | 35 |
| opt_appointment_details | 33 |
| manufacturer_companies | 32 |
| observation_interpretation_0078 | 31 |
| service_categories | 28 |
| preferencecard_instrumentitems | 25 |
| screenings | 23 |
| procedure_masters | 21 |
| order_data_masters | 21 |
| test_groups | 20 |
| patient_smokings | 18 |
| patient_past_histories | 18 |
| hl7_laboratory_coded_observation | 18 |
| preferencecards | 17 |
| chambers | 17 |
| review_category_customizations | 16 |
| nosocomial_infections | 15 |
| patient_personal_histories | 15 |
| past_medical_records | 14 |
| order_sentences | 14 |
| preferencecard_spditems | 14 |
| specimen_reject_reason_0490 | 14 |
| specimen_rejections | 14 |
| opt_appointments | 13 |
| hl7_units | 13 |
| time_slots | 12 |
| name_types | 12 |
| phvs_adminsites | 12 |
| store_locations | 12 |
| preferencecard_oritems | 11 |
| master_cities | 11 |
| specimen_role | 11 |
| observation_result_status_0085 | 11 |
| phvs_immunizationinformationsource | 11 |
| nosocomial_infection_parents | 10 |
| result_status_0123s | 9 |
| specimen_conditions | 9 |
| specimen_condition_0493 | 9 |
| procedure_performs | 9 |
| past_medical_records_28jan | 8 |
| smoking_status_oncs | 8 |
| medical_items | 8 |
| micro_organisms | 6 |
| stock_maintenances | 6 |
| service_providers | 6 |
| refferer_doctors | 5 |
| ot_item_categories | 5 |
| purchase_returns | 5 |
| speciality_cats | 5 |
| interventions | 5 |
| staff_plans | 5 |
| initials | 5 |
| incident_types | 5 |
| tracheostomy_consents | 5 |
| uti_records | 5 |
| insurance_authorizations | 4 |
| ot_items | 4 |
| preferencecard_procedures | 4 |
| races | 4 |
| languages | 4 |
| specimen_action_code_0065 | 4 |
| specimen_actions | 4 |
| vap_records | 3 |
| infection_counts | 3 |
| master_countries | 3 |
| fumigations | 3 |
| multiple_lab_masters | 3 |
| companies | 3 |
| advance_types | 3 |
| countries | 3 |
| ventilator_check_lists | 3 |
| ssi_records | 3 |
| fumigation_reports | 2 |
| riskcategoryassesment_masters | 2 |
| schedule_blocks | 2 |
| marketing_teams | 2 |
| ot_item_quantities | 2 |
| ot_pharmacy_item_rates | 2 |
| ot_pharmacy_items | 2 |
| patient_ivfs | 2 |
| bsi_records | 2 |
| surgical_site_infections | 2 |
| incidents | 2 |
| master_hospital_rates | 2 |
| credit_types | 2 |
| master_roles | 2 |
| master_initials | 2 |
| master_facilities | 1 |
| ot_replaces | 1 |
| inventory_purchase_returns | 1 |
| patient_blood_transfusion_form | 1 |
| air_sampling_reports | 1 |
| procedure_histories | 1 |
| family_histories | 1 |
| pregnancy_counts | 1 |
| medical_requisitions | 1 |
| past_medical_histories | 1 |
| vat_classes | 1 |
| intrinsic_risk_factors | 1 |
| ventilator_nurse_check_lists | 1 |
| ot_replace_details | 1 |
| medical_requisition_details | 1 |
| inventory_purchase_return_items | 1 |
| master_users | 1 |
| send_referrals | 1 |

## Staged in full

| table | dump rows | staged |
|---|---:|---:|
| laboratory_hl7_results | 1,248,444 | 1,248,444 |
| pharmacy_sales_bill_details | 693,558 | 693,558 |
| new_crop_prescription | 543,034 | 543,034 |
| billings | 466,510 | 466,510 |
| patients | 379,428 | 379,428 |
| final_billings | 373,418 | 373,418 |
| pharmacy_sales_bills | 291,527 | 291,527 |
| diagnoses | 290,755 | 290,755 |
| appointments | 286,827 | 286,827 |
| service_bills | 285,469 | 285,469 |
| service_cash_payments | 278,758 | 278,758 |
| notes | 275,099 | 275,099 |
| note_diagnosis | 234,944 | 234,944 |
| laboratory_test_orders | 234,383 | 234,383 |
| bmi_bp_results | 228,271 | 228,271 |
| bmi_results | 228,270 | 228,270 |
| laboratory_results | 204,843 | 204,843 |
| new_insurances | 185,163 | 185,163 |
| ndc_masters | 102,327 | 102,327 |
| pharmacy_item_details | 92,005 | 92,005 |
| pharmacy_tariff_amounts | 91,638 | 91,638 |
| voucher_entries | 86,286 | 86,286 |
| accounts | 74,571 | 74,571 |
| shift_notes | 73,718 | 73,717 |
| loinc_masters | 72,628 | 72,625 |
| voucher_logs | 67,643 | 67,643 |
| persons | 67,378 | 67,378 |
| radiology_test_orders | 64,685 | 64,685 |
| radiology_reports | 61,506 | 61,506 |
| tariff_amounts | 56,811 | 56,811 |
| account_receipts | 55,510 | 55,510 |
| review_patient_details | 48,832 | 48,832 |
| template_sub_categories | 45,665 | 45,665 |
| radiology_results | 44,315 | 44,315 |
| orderset_other_categories | 43,074 | 43,074 |
| ward_patient_services | 37,589 | 37,589 |
| patient_cards | 31,776 | 31,776 |
| store_requisition_particulars | 23,843 | 23,843 |
| imunizations | 19,380 | 19,380 |
| ambulatory_result_outboxes | 19,378 | 19,378 |
| allergy_masters | 18,926 | 18,926 |
| guarantors | 18,058 | 18,058 |
| guardians | 17,985 | 17,985 |
| purchase_order_items | 17,838 | 17,838 |
| order_subcategories | 13,697 | 13,697 |
| ward_patients | 12,462 | 12,462 |
| direct_consumptions | 11,114 | 11,114 |
| patient_profiles | 11,093 | 11,093 |
| patient_documents | 10,843 | 10,843 |
| discharge_details | 10,424 | 10,424 |
| insurance_companies | 9,097 | 9,097 |
| patient_orders | 9,063 | 9,063 |
| elderly_medications | 8,940 | 8,940 |
| note_template_texts | 8,094 | 8,094 |
| purchase_orders | 8,063 | 8,063 |
| inventory_pharmacy_sales_returns_details | 7,950 | 7,950 |
| tariff_amount_logs | 7,929 | 7,929 |
| store_requisition_details | 7,860 | 7,860 |
| progresstbls | 6,462 | 6,462 |
| inventory_pharmacy_sales_returns | 5,283 | 5,283 |
| laboratory_parameters | 3,166 | 3,166 |
| template_type_contents | 2,679 | 2,679 |
| consultants | 2,456 | 2,456 |
| loinc_maps | 2,449 | 2,449 |
| discount_requests | 2,207 | 2,207 |
| pharmacy_item_rates | 2,060 | 2,060 |
| multiple_order_containts | 1,993 | 1,993 |
| laboratory_categories | 1,932 | 1,932 |
| stock_adjustments | 1,799 | 1,799 |
| panel_mappings | 1,779 | 1,779 |
| nurse_notes | 1,574 | 1,574 |
| smart_phrases | 1,303 | 1,303 |
| cities | 1,100 | 1,100 |
| smart_phrase_multiple | 1,088 | 1,088 |
| pharmacy_items | 1,013 | 1,013 |
| suggested_drugs | 968 | 968 |
| doctor_template_texts | 954 | 954 |
| new_crop_allergies | 896 | 896 |
| stock_maintenance_details | 836 | 836 |
| corporate_patient_details | 815 | 815 |
| lmp_records | 770 | 770 |
| doctor_chambers | 768 | 768 |
| vaccine_drugs | 711 | 711 |
| corporate_lab_rates | 690 | 690 |
| districts | 633 | 633 |
| loinc_ln_hl7 | 594 | 594 |
| voucher_payments | 557 | 557 |
| product_rates | 551 | 551 |
| inventory_trackings | 549 | 549 |
| departments | 513 | 513 |
| specimen_collection_options | 463 | 463 |
| tariff_lists | 455 | 455 |
| note_templates | 435 | 435 |
| physician_speciality_codes | 426 | 426 |
| users | 393 | 393 |
| review_sub_categories_options | 317 | 317 |
| tariff_amount_types | 317 | 317 |
| settlement_billings | 302 | 302 |
| hl7_v3_observation_method | 281 | 281 |
| laboratories | 277 | 277 |
| designations | 276 | 276 |
| immunizations | 256 | 256 |
| patient_audits | 254 | 254 |
| other_treatments | 243 | 243 |
| products | 214 | 214 |
| radiologies | 211 | 211 |
| licensure_types | 200 | 200 |
| radiology_template_texts | 191 | 191 |
| doctor_templates | 190 | 190 |
| beds | 186 | 186 |
| diagnosis_masters | 184 | 184 |
| radiology_templates | 184 | 184 |
| treatment_medications | 172 | 172 |
| tariff_standards | 171 | 171 |
| phvs_measureofunit | 151 | 151 |
| templates | 151 | 151 |
| laboratory_aoe_codes | 147 | 147 |
| accounting_groups | 145 | 145 |
| doctors | 130 | 130 |
| inventory_suppliers | 130 | 130 |
| treatment_medication_details | 130 | 130 |
| orderset_category_mappings | 126 | 126 |
| states | 121 | 121 |
| surgeries | 112 | 112 |
| medication_administering_records | 109 | 109 |
| review_date_time_slots | 106 | 106 |
| visit_types | 94 | 94 |
| religions | 83 | 83 |
| ucums | 78 | 78 |
| service_sub_categories | 71 | 71 |
| phvs_vaccines_mvxs | 63 | 63 |
| sub_claims | 61 | 61 |
| review_sub_categories | 60 | 60 |
| phvs_icd9cms | 59 | 59 |
| roles | 58 | 58 |
| specimen_addictives | 57 | 57 |
| phvs_adminsroutes | 47 | 47 |
| settlement_billing_options | 47 | 47 |
| orderset_masters | 44 | 44 |
| patient_document_types | 42 | 42 |
| sign_symptoms | 42 | 42 |
| stock_issue_details | 40 | 40 |
| hr_details | 38 | 38 |
| voucher_references | 38 | 38 |
| inventory_purchase_item_details | 37 | 37 |
| specimen_types | 35 | 35 |
| opt_appointment_details | 33 | 33 |
| manufacturer_companies | 32 | 32 |
| observation_interpretation_0078 | 31 | 31 |
| inventory_purchase_details | 29 | 29 |
| service_categories | 28 | 28 |
| corporate_super_bills | 27 | 27 |
| preferencecard_instrumentitems | 25 | 25 |
| screenings | 23 | 23 |
| order_data_masters | 21 | 21 |
| procedure_masters | 21 | 21 |
| test_groups | 20 | 20 |
| hl7_laboratory_coded_observation | 18 | 18 |
| patient_past_histories | 18 | 18 |
| patient_smokings | 18 | 18 |
| chambers | 17 | 17 |
| preferencecards | 17 | 17 |
| rooms | 17 | 17 |
| review_category_customizations | 16 | 16 |
| nosocomial_infections | 15 | 15 |
| patient_personal_histories | 15 | 15 |
| corporate_sublocations | 14 | 14 |
| order_categories | 14 | 14 |
| order_sentences | 14 | 14 |
| past_medical_records | 14 | 14 |
| preferencecard_spditems | 14 | 14 |
| specimen_reject_reason_0490 | 14 | 14 |
| specimen_rejections | 14 | 14 |
| surgery_subcategories | 14 | 14 |
| hl7_units | 13 | 13 |
| insurance_types | 13 | 13 |
| opt_appointments | 13 | 13 |
| name_types | 12 | 12 |
| phvs_adminsites | 12 | 12 |
| store_locations | 12 | 12 |
| time_slots | 12 | 12 |
| corporate_locations | 11 | 11 |
| observation_charts | 11 | 11 |
| observation_result_status_0085 | 11 | 11 |
| phvs_immunizationinformationsource | 11 | 11 |
| preferencecard_oritems | 11 | 11 |
| specimen_role | 11 | 11 |
| nosocomial_infection_parents | 10 | 10 |
| procedure_performs | 9 | 9 |
| result_status_0123s | 9 | 9 |
| specimen_condition_0493 | 9 | 9 |
| specimen_conditions | 9 | 9 |
| surgery_categories | 9 | 9 |
| medical_items | 8 | 8 |
| past_medical_records_28jan | 8 | 8 |
| smoking_status_oncs | 8 | 8 |
| micro_organisms | 6 | 6 |
| service_providers | 6 | 6 |
| stock_maintenances | 6 | 6 |
| incident_types | 5 | 5 |
| initials | 5 | 5 |
| interventions | 5 | 5 |
| ot_item_categories | 5 | 5 |
| purchase_returns | 5 | 5 |
| refferer_doctors | 5 | 5 |
| review_categories | 5 | 5 |
| speciality_cats | 5 | 5 |
| staff_plans | 5 | 5 |
| tracheostomy_consents | 5 | 5 |
| uti_records | 5 | 5 |
| wards | 5 | 5 |
| insurance_authorizations | 4 | 4 |
| languages | 4 | 4 |
| ot_items | 4 | 4 |
| preferencecard_procedures | 4 | 4 |
| races | 4 | 4 |
| specimen_action_code_0065 | 4 | 4 |
| specimen_actions | 4 | 4 |
| advance_types | 3 | 3 |
| companies | 3 | 3 |
| corporates | 3 | 3 |
| countries | 3 | 3 |
| fumigations | 3 | 3 |
| infection_counts | 3 | 3 |
| locations | 3 | 3 |
| multiple_lab_masters | 3 | 3 |
| ssi_records | 3 | 3 |
| template_categories | 3 | 3 |
| vap_records | 3 | 3 |
| ventilator_check_lists | 3 | 3 |
| bsi_records | 2 | 2 |
| credit_types | 2 | 2 |
| fumigation_reports | 2 | 2 |
| incidents | 2 | 2 |
| marketing_teams | 2 | 2 |
| ot_item_quantities | 2 | 2 |
| ot_pharmacy_item_rates | 2 | 2 |
| ot_pharmacy_items | 2 | 2 |
| patient_ivfs | 2 | 2 |
| riskcategoryassesment_masters | 2 | 2 |
| schedule_blocks | 2 | 2 |
| surgical_site_infections | 2 | 2 |
| air_sampling_reports | 1 | 1 |
| corporate_super_bill_lists | 1 | 1 |
| family_histories | 1 | 1 |
| intrinsic_risk_factors | 1 | 1 |
| inventory_purchase_return_items | 1 | 1 |
| inventory_purchase_returns | 1 | 1 |
| medical_requisition_details | 1 | 1 |
| medical_requisitions | 1 | 1 |
| ot_replace_details | 1 | 1 |
| ot_replaces | 1 | 1 |
| past_medical_histories | 1 | 1 |
| patient_blood_transfusion_form | 1 | 1 |
| pregnancy_counts | 1 | 1 |
| procedure_histories | 1 | 1 |
| send_referrals | 1 | 1 |
| vat_classes | 1 | 1 |
| ventilator_nurse_check_lists | 1 | 1 |
| hope_master.icds | 8,620 | 8,620 |
| hope_master.currencies | 244 | 244 |
| hope_master.states | 88 | 88 |
| hope_master.cities | 11 | 11 |
| hope_master.countries | 3 | 3 |
| hope_master.hospital_rates | 2 | 2 |
| hope_master.initials | 2 | 2 |
| hope_master.roles | 2 | 2 |
| hope_master.facilities | 1 | 1 |
| hope_master.users | 1 | 1 |