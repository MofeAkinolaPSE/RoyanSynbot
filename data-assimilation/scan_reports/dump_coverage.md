# db_drmnigeria-2026-12-01.sql.gz

- tables: 506  |  with data: 301  |  empty: 205
- with data AND extracted: 206 (7,608,506 rows)
- with data, NOT extracted: 95 (4,696,958 rows)

## Not extracted (largest first)

| table | rows |
|---|---:|
| inboxes | 2,248,665 |
| snomed_masters | 1,000,561 |
| new_crop_prescription | 543,034 |
| audits | 300,114 |
| drug_dosageform_routes | 203,597 |
| pharmacy_masters | 99,989 |
| snomed_mapping_masters | 91,780 |
| loinc_masters | 72,628 |
| orderset_other_categories | 43,074 |
| zips | 42,521 |
| inventory_pharmacy_sales_returns_details | 7,950 |
| tariff_amount_logs | 7,929 |
| outboxes | 6,543 |
| inventory_pharmacy_sales_returns | 5,283 |
| aros_acos | 5,125 |
| acos | 3,051 |
| loinc_maps | 2,449 |
| widgets | 2,094 |
| multiple_order_containts | 1,993 |
| panel_mappings | 1,779 |
| cities | 1,100 |
| districts | 633 |
| loinc_ln_hl7 | 594 |
| linked_modules | 562 |
| aros | 544 |
| specimen_collection_options | 463 |
| tariff_amount_types | 317 |
| hl7_v3_observation_method | 281 |
| patient_audits | 254 |
| other_treatments | 243 |
| error_service_logs | 207 |
| session_permissions | 204 |
| phvs_measureofunit | 151 |
| states | 121 |
| hl7_203_identifier_types | 86 |
| religions | 83 |
| ucums | 78 |
| phvs_vaccines_mvxs | 63 |
| phvs_icd9cms | 59 |
| specimen_addictives | 57 |
| phvs_adminsroutes | 47 |
| settlement_billing_options | 47 |
| snomed_sct_hl7 | 42 |
| hr_details | 38 |
| cqmreports | 33 |
| cqmlists | 31 |
| observation_interpretation_0078 | 31 |
| phvs_financial_classes | 31 |
| configurations | 25 |
| package_permissions | 25 |
| phvs_observation_identifiers | 25 |
| opt_tables | 19 |
| hl7_laboratory_coded_observation | 18 |
| specimen_reject_reason_0490 | 14 |
| specimen_rejections | 14 |
| hl7_0190_address_types | 13 |
| hl7_units | 13 |
| phvs_relationships | 13 |
| phvs_adminsites | 12 |
| phvs_publicity_codes | 12 |
| observation_result_status_0085 | 11 |
| phvs_immunizationinformationsource | 11 |
| specimen_role | 11 |
| hl7_0004_patient_classes | 9 |
| hl7_0201_phvs_telecommunications | 9 |
| hl7_0202_telecommunication_equipment_types | 9 |
| phvs_financial_class | 9 |
| result_status_0123s | 9 |
| specimen_condition_0493 | 9 |
| specimen_conditions | 9 |
| past_medical_records_28jan | 8 |
| smoking_status_oncs | 8 |
| hl7_admission_types | 7 |
| opts | 7 |
| phvs_immunization_registry_status | 6 |
| phvs_value_types | 5 |
| purchase_returns | 5 |
| staff_plans | 5 |
| hl7_0322_completionstatuses | 4 |
| hl7_nip_002 | 4 |
| hl7_nips | 4 |
| languages | 4 |
| phvs_visits | 4 |
| races | 4 |
| specimen_action_code_0065 | 4 |
| specimen_actions | 4 |
| user_dashboard_charts | 4 |
| countries | 3 |
| phvs_modifierorqualifier_cdc | 3 |
| riskcategoryassesment_masters | 2 |
| inventory_purchase_return_items | 1 |
| inventory_purchase_returns | 1 |
| ot_replace_details | 1 |
| ot_replaces | 1 |
| pregnancy_counts | 1 |

## Extracted

| table | rows | by |
|---|---:|---|
| laboratory_hl7_results | 1,248,444 | extract_lab_hl7_results |
| pharmacy_sales_bill_details | 693,558 | extract_missing_entities |
| billings | 466,510 | extract_phase_a2_audit_findings |
| patients | 379,428 | pipeline:patients |
| final_billings | 373,418 | extract_phase_a2_audit_findings |
| pharmacy_sales_bills | 291,527 | extract_phase_a3_audit_findings, pipeline:pharmacy, stage_fin_tables_from_hopefull |
| diagnoses | 290,755 | extract_phase_a_reference_data, pipeline:admissions |
| appointments | 286,827 | pipeline:appointments |
| service_bills | 285,469 | pipeline:billing |
| service_cash_payments | 278,758 | extract_missing_entities |
| notes | 275,099 | extract_notes |
| note_diagnosis | 234,944 | extract_notes |
| laboratory_test_orders | 234,383 | pipeline:lab |
| bmi_bp_results | 228,271 | extract_phase_a3_audit_findings |
| bmi_results | 228,270 | extract_phase_a3_audit_findings |
| laboratory_results | 204,843 | extract_missing_entities |
| new_insurances | 185,163 | extract_hmo_corporate, extract_phase_d_pricing_identity |
| ndc_masters | 102,327 | extract_final_sweep |
| pharmacy_item_details | 92,005 | extract_phase_a3_audit_findings |
| pharmacy_tariff_amounts | 91,638 | extract_phase_a3_audit_findings |
| voucher_entries | 86,286 | extract_phase_a2_audit_findings |
| accounts | 74,571 | extract_final_sweep |
| shift_notes | 73,718 | extract_shift_notes |
| voucher_logs | 67,643 | extract_final_sweep |
| persons | 67,378 | extract_phase_a2_audit_findings, pipeline:patients |
| radiology_test_orders | 64,685 | extract_final_sweep, pipeline:radiology, stage_fin_tables_from_hopefull |
| radiology_reports | 61,506 | extract_phase_a_reference_data |
| tariff_amounts | 56,811 | extract_phase_a3_audit_findings, extract_phase_d_pricing_identity |
| account_receipts | 55,510 | extract_phase_a2_audit_findings |
| review_patient_details | 48,832 | extract_phase_a2_audit_findings |
| template_sub_categories | 45,665 | extract_phase_a_reference_data |
| radiology_results | 44,315 | extract_phase_a_reference_data |
| ward_patient_services | 37,589 | extract_phase_a3_audit_findings, stage_fin_tables_from_hopefull |
| patient_cards | 31,776 | extract_phase_a2_audit_findings |
| store_requisition_particulars | 23,843 | extract_final_sweep |
| hl7_messages | 19,407 | extract_final_sweep |
| imunizations | 19,380 | extract_phase_a3_audit_findings |
| ambulatory_result_outboxes | 19,378 | extract_final_sweep |
| allergy_masters | 18,926 | extract_phase_a_reference_data |
| guarantors | 18,058 | extract_phase_a2_audit_findings |
| guardians | 17,985 | extract_phase_a2_audit_findings |
| purchase_order_items | 17,838 | extract_phase_a2_audit_findings |
| order_subcategories | 13,697 | extract_phase_a_reference_data |
| ward_patients | 12,462 | extract_phase_a2_audit_findings |
| direct_consumptions | 11,114 | extract_phase_a3_audit_findings |
| patient_profiles | 11,093 | extract_phase_a2_audit_findings |
| patient_documents | 10,843 | extract_phase_a2_audit_findings |
| discharge_details | 10,424 | extract_phase_a_reference_data |
| insurance_companies | 9,097 | extract_hmo_corporate, extract_phase_d_pricing_identity, pipeline:hmo |
| patient_orders | 9,063 | extract_final_sweep |
| elderly_medications | 8,940 | extract_final_sweep |
| note_template_texts | 8,094 | extract_phase_a_reference_data |
| purchase_orders | 8,063 | extract_phase_a2_audit_findings |
| store_requisition_details | 7,860 | extract_inventory_remainder |
| progresstbls | 6,462 | extract_phase_a2_audit_findings |
| laboratory_parameters | 3,166 | extract_lab_hl7_results |
| template_type_contents | 2,679 | extract_phase_a_reference_data |
| consultants | 2,456 | extract_phase_d_pricing_identity, pipeline:staff |
| discount_requests | 2,207 | extract_phase_a2_audit_findings |
| pharmacy_item_rates | 2,060 | extract_pharmacy_pricing, extract_phase_d_pricing_identity |
| laboratory_categories | 1,932 | extract_phase_a3_audit_findings, extract_phase_d_pricing_identity |
| stock_adjustments | 1,799 | extract_inventory_remainder |
| nurse_notes | 1,574 | extract_phase_a_reference_data |
| smart_phrases | 1,303 | extract_phase_a2_audit_findings |
| smart_phrase_multiple | 1,088 | extract_phase_a2_audit_findings |
| pharmacy_items | 1,013 | extract_missing_entities, extract_phase_d_pricing_identity |
| suggested_drugs | 968 | extract_final_sweep |
| doctor_template_texts | 954 | extract_phase_a_reference_data |
| new_crop_allergies | 896 | extract_final_sweep |
| stock_maintenance_details | 836 | extract_final_sweep |
| corporate_patient_details | 815 | extract_hmo_corporate, extract_phase_d_pricing_identity |
| lmp_records | 770 | extract_phase_a2_audit_findings |
| doctor_chambers | 768 | extract_phase_a2_audit_findings, extract_phase_d_pricing_identity |
| vaccine_drugs | 711 | extract_final_sweep |
| corporate_lab_rates | 690 | extract_hmo_corporate, extract_phase_d_pricing_identity |
| voucher_payments | 557 | extract_phase_a2_audit_findings |
| product_rates | 551 | extract_final_sweep, extract_phase_d_pricing_identity |
| inventory_trackings | 549 | extract_final_sweep |
| departments | 513 | extract_phase_d_pricing_identity, extract_staff |
| tariff_lists | 455 | extract_phase_a2_audit_findings, extract_phase_d_pricing_identity, stage_fin_tables_from_hopefull |
| note_templates | 435 | extract_phase_a_reference_data |
| physician_speciality_codes | 426 | extract_final_sweep |
| users | 393 | extract_phase_d_pricing_identity, pipeline:staff |
| review_sub_categories_options | 317 | extract_final_sweep |
| settlement_billings | 302 | extract_phase_a2_audit_findings |
| laboratories | 277 | extract_phase_a3_audit_findings, extract_phase_d_pricing_identity, stage_fin_tables_from_hopefull |
| designations | 276 | extract_final_sweep |
| immunizations | 256 | extract_final_sweep |
| products | 214 | extract_final_sweep |
| radiologies | 211 | extract_final_sweep, extract_phase_d_pricing_identity, stage_fin_tables_from_hopefull |
| licensure_types | 200 | extract_final_sweep |
| radiology_template_texts | 191 | extract_locations_radiology_templates |
| doctor_templates | 190 | extract_phase_a_reference_data |
| beds | 186 | extract_phase_a2_audit_findings, extract_phase_d_pricing_identity |
| diagnosis_masters | 184 | extract_phase_a_reference_data |
| radiology_templates | 184 | extract_locations_radiology_templates |
| treatment_medications | 172 | extract_final_sweep |
| tariff_standards | 171 | extract_phase_d_pricing_identity, extract_tariff_standards, stage_fin_tables_from_hopefull |
| templates | 151 | extract_phase_a_reference_data |
| laboratory_aoe_codes | 147 | extract_final_sweep |
| accounting_groups | 145 | extract_final_sweep |
| doctors | 130 | extract_phase_d_pricing_identity, extract_staff, pipeline:staff |
| inventory_suppliers | 130 | extract_final_sweep |
| treatment_medication_details | 130 | extract_final_sweep |
| orderset_category_mappings | 126 | extract_phase_a_reference_data |
| surgeries | 112 | extract_final_sweep, extract_phase_d_pricing_identity |
| medication_administering_records | 109 | extract_phase_a2_audit_findings |
| review_date_time_slots | 106 | extract_final_sweep |
| visit_types | 94 | extract_final_sweep |
| service_sub_categories | 71 | extract_final_sweep, extract_phase_d_pricing_identity |
| sub_claims | 61 | extract_missing_entities |
| review_sub_categories | 60 | extract_final_sweep |
| roles | 58 | extract_final_sweep |
| orderset_masters | 44 | extract_phase_a_reference_data |
| patient_document_types | 42 | extract_final_sweep |
| sign_symptoms | 42 | extract_final_sweep |
| stock_issue_details | 40 | extract_inventory_remainder |
| voucher_references | 38 | extract_final_sweep |
| inventory_purchase_item_details | 37 | extract_inventory_remainder |
| specimen_types | 35 | extract_final_sweep |
| opt_appointment_details | 33 | extract_final_sweep |
| manufacturer_companies | 32 | extract_final_sweep |
| inventory_purchase_details | 29 | extract_inventory_remainder |
| service_categories | 28 | extract_final_sweep, extract_phase_d_pricing_identity, stage_fin_tables_from_hopefull |
| corporate_super_bills | 27 | extract_hmo_corporate, extract_phase_d_pricing_identity |
| preferencecard_instrumentitems | 25 | extract_final_sweep |
| screenings | 23 | extract_final_sweep |
| order_data_masters | 21 | extract_final_sweep |
| procedure_masters | 21 | extract_final_sweep, extract_phase_d_pricing_identity |
| test_groups | 20 | extract_final_sweep |
| patient_past_histories | 18 | extract_final_sweep |
| patient_smokings | 18 | extract_final_sweep |
| chambers | 17 | extract_final_sweep, extract_phase_d_pricing_identity |
| preferencecards | 17 | extract_final_sweep |
| rooms | 17 | extract_phase_a2_audit_findings, extract_phase_d_pricing_identity |
| review_category_customizations | 16 | extract_final_sweep |
| nosocomial_infections | 15 | extract_final_sweep |
| patient_personal_histories | 15 | extract_final_sweep |
| corporate_sublocations | 14 | extract_hmo_corporate, extract_phase_d_pricing_identity |
| order_categories | 14 | extract_phase_a_reference_data |
| order_sentences | 14 | extract_final_sweep |
| past_medical_records | 14 | extract_final_sweep |
| preferencecard_spditems | 14 | extract_final_sweep |
| surgery_subcategories | 14 | extract_final_sweep, extract_phase_d_pricing_identity |
| insurance_types | 13 | extract_hmo_corporate, extract_phase_d_pricing_identity |
| opt_appointments | 13 | extract_final_sweep |
| name_types | 12 | extract_final_sweep |
| store_locations | 12 | extract_final_sweep |
| time_slots | 12 | extract_final_sweep |
| corporate_locations | 11 | extract_hmo_corporate, extract_phase_d_pricing_identity |
| observation_charts | 11 | extract_phase_a_reference_data |
| preferencecard_oritems | 11 | extract_final_sweep |
| nosocomial_infection_parents | 10 | extract_final_sweep |
| procedure_performs | 9 | extract_final_sweep |
| surgery_categories | 9 | extract_final_sweep, extract_phase_d_pricing_identity |
| medical_items | 8 | extract_final_sweep |
| micro_organisms | 6 | extract_final_sweep |
| service_providers | 6 | extract_final_sweep |
| stock_maintenances | 6 | extract_final_sweep |
| incident_types | 5 | extract_final_sweep |
| initials | 5 | extract_final_sweep |
| interventions | 5 | extract_final_sweep |
| ot_item_categories | 5 | extract_pharmacy_pricing |
| refferer_doctors | 5 | extract_final_sweep |
| review_categories | 5 | extract_final_sweep |
| speciality_cats | 5 | extract_final_sweep |
| tracheostomy_consents | 5 | extract_final_sweep |
| uti_records | 5 | extract_final_sweep |
| wards | 5 | extract_phase_d_pricing_identity, pipeline:wards |
| insurance_authorizations | 4 | extract_final_sweep, extract_phase_d_pricing_identity |
| ot_items | 4 | extract_pharmacy_pricing |
| preferencecard_procedures | 4 | extract_final_sweep |
| advance_types | 3 | extract_final_sweep |
| companies | 3 | extract_final_sweep |
| corporates | 3 | extract_hmo_corporate, extract_phase_d_pricing_identity |
| fumigations | 3 | extract_final_sweep |
| infection_counts | 3 | extract_final_sweep |
| locations | 3 | extract_locations_radiology_templates, extract_phase_d_pricing_identity |
| multiple_lab_masters | 3 | extract_final_sweep |
| ssi_records | 3 | extract_final_sweep |
| template_categories | 3 | extract_phase_a_reference_data |
| vap_records | 3 | extract_final_sweep |
| ventilator_check_lists | 3 | extract_final_sweep |
| bsi_records | 2 | extract_final_sweep |
| credit_types | 2 | extract_final_sweep |
| fumigation_reports | 2 | extract_final_sweep |
| incidents | 2 | extract_final_sweep |
| marketing_teams | 2 | extract_final_sweep |
| ot_item_quantities | 2 | extract_pharmacy_pricing |
| ot_pharmacy_item_rates | 2 | extract_pharmacy_pricing |
| ot_pharmacy_items | 2 | extract_pharmacy_pricing |
| patient_ivfs | 2 | extract_final_sweep |
| schedule_blocks | 2 | extract_final_sweep |
| surgical_site_infections | 2 | extract_final_sweep |
| air_sampling_reports | 1 | extract_final_sweep |
| corporate_super_bill_lists | 1 | extract_hmo_corporate, extract_phase_d_pricing_identity |
| family_histories | 1 | extract_final_sweep |
| intrinsic_risk_factors | 1 | extract_final_sweep |
| medical_requisition_details | 1 | extract_final_sweep |
| medical_requisitions | 1 | extract_final_sweep |
| past_medical_histories | 1 | extract_final_sweep |
| patient_blood_transfusion_form | 1 | extract_final_sweep |
| procedure_histories | 1 | extract_final_sweep |
| send_referrals | 1 | extract_final_sweep |
| vat_classes | 1 | extract_final_sweep |
| ventilator_nurse_check_lists | 1 | extract_final_sweep |

# hope_master_nigeria-2026-12-01.sql

- tables: 23  |  with data: 17  |  empty: 6
- with data AND extracted: 3 (5 rows)
- with data, NOT extracted: 14 (10,567 rows)

## Not extracted (largest first)

| table | rows |
|---|---:|
| icds | 8,620 |
| login_attempts | 879 |
| facility_user_mappings | 303 |
| currencies | 244 |
| cake_sessions | 180 |
| module_permissions | 115 |
| assigned_module_permissions | 111 |
| states | 88 |
| cities | 11 |
| audit_trails | 9 |
| countries | 3 |
| hospital_rates | 2 |
| facilities | 1 |
| facility_database_mappings | 1 |

## Extracted

| table | rows | by |
|---|---:|---|
| initials | 2 | extract_final_sweep |
| roles | 2 | extract_final_sweep |
| users | 1 | extract_phase_d_pricing_identity, pipeline:staff |
