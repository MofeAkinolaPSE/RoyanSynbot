-- Referral rebates from the old system (client, 2 Jan 2027). Before Roy, the referring doctor, the price and what the
-- client paid for each scan were kept in the old system; its scans are already in Roy (external_source 'hope'), one copy
-- of each. deploy/load_old_rebates.sh puts the doctor and the money on them, so the rebate reports cover any period:
--   old_amount  the old system's price after discount     old_paid    what the client paid there
--   old_rate    the doctor's share there (percent)        old_is_lab  a lab job the old system kept as a scan ("Other")
-- Rebates on work before the date in setting scancare_rebates_paid_before were paid outside Roy.
ALTER TABLE royan_radiology_orders
    ADD COLUMN IF NOT EXISTS old_amount numeric(14,2),
    ADD COLUMN IF NOT EXISTS old_paid   numeric(14,2),
    ADD COLUMN IF NOT EXISTS old_rate   numeric(6,3),
    ADD COLUMN IF NOT EXISTS old_is_lab boolean;
CREATE INDEX IF NOT EXISTS ix_radiology_orders_old_rebate ON royan_radiology_orders (ordered_at) WHERE old_paid IS NOT NULL;

-- which doctor of the old system this is, so loading the file again finds the same entry
ALTER TABLE scancare_referrers ADD COLUMN IF NOT EXISTS old_system_id text;
