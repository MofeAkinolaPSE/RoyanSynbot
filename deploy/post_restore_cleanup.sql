-- Run after a FULL restore of the go-live dump (deploy/restore_full.sh).
-- Clears what belongs to the machine the dump was made on, not to the hospital:
-- logins/sessions, self-healing + digital-twin telemetry, audit log, ETL job
-- bookkeeping and its dead-letter queue, KPI snapshots, AI-agent caches.
-- Clinical, financial, inventory, catalog and template data is untouched.
-- (Same categories DEPLOYMENT.md Step 9B used to exclude - minus the
-- reference catalogs and royan_operations_events, which carry Hope data.)
BEGIN;

TRUNCATE
  royan_refresh_tokens,
  royan_capability_proposals, royan_capability_signals, royan_capability_status_history,
  royan_twin_nodes, royan_twin_dependency_edges, royan_twin_state_history, royan_twin_anomaly_events,
  royan_alerts, royan_remediation_actions, royan_incident_log,
  royan_audit_logs,
  royan_hope_sync_runs, royan_gold_etl_runs, royan_ingest_dlq, royan_ingest_watermarks, royan_import_jobs,
  royan_kpi_snapshots, royan_kpi_promotions, royan_executive_briefings, royan_notification_logs,
  agent_registry, royan_chat_history, synbot_memory, simulation_cache;

-- Logins from the build machine. The backend re-creates the superadmin from
-- THIS server's ADMIN_EMAIL / ADMIN_PASSWORD on its next start (app.py) - it
-- skips that when the email already exists, so the old rows must go.
-- royan_staff.user_id is ON DELETE SET NULL: staff records stay.
DELETE FROM royan_staff WHERE staff_number = 'ADMIN-0001' AND full_name = 'System Administrator';
DELETE FROM royan_users;

-- Paying first starts now: visits brought over from Hope before this moment are never held for payment.
UPDATE royan_billing_settings SET value = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') || '+00:00' WHERE key = 'pay_first_since';

COMMIT;
