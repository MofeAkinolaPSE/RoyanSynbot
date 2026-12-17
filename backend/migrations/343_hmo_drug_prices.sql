-- Client, 17 Dec 2026: "the prices on the HMO claims are mostly private". Hope kept a price for each drug and each HMO
-- (pharmacy_tariff_amounts); this year 93% of the drugs given to HMO patients went out at exactly that price. They are put
-- with the HMO's other terms. A drug an HMO has no price for is not on its list: the pharmacy is told before giving it.
-- Safe to run again, and on live data: prices typed in Roy are never overwritten.
ALTER TABLE royan_payer_service_prices ADD COLUMN IF NOT EXISTS formulary_id bigint REFERENCES royan_drug_formulary(id) ON DELETE CASCADE;
ALTER TABLE royan_payer_service_prices DROP CONSTRAINT IF EXISTS royan_payer_service_prices_one_target;
ALTER TABLE royan_payer_service_prices ADD CONSTRAINT royan_payer_service_prices_one_target
    CHECK (num_nonnulls(service_id, lab_catalog_id, radiology_catalog_id, formulary_id) = 1);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payer_price_drug ON royan_payer_service_prices (hmo_id, formulary_id) WHERE formulary_id IS NOT NULL;

INSERT INTO royan_payer_service_prices (hmo_id, formulary_id, price, source)
SELECT DISTINCT ON (h.id, r.formulary_id) h.id, r.formulary_id, (pt.payload->>'mrp')::numeric, 'hope_drug_tariff'
FROM royan_hope_reference_archive pt
JOIN royan_hmos h ON h.external_source = 'hope' AND h.external_id = pt.payload->>'tariff_standard_id'
JOIN royan_pharmacy_item_rates r ON r.external_source = 'hope' AND r.external_id = pt.payload->>'item_rate_id'
JOIN royan_drug_formulary f ON f.id = r.formulary_id
WHERE pt.source_table = 'pharmacy_tariff_amounts' AND COALESCE(pt.payload->>'is_deleted', '0') = '0'
  AND CASE WHEN pt.payload->>'mrp' ~ '^[0-9]+([.][0-9]+)?$' THEN (pt.payload->>'mrp')::numeric > 0 ELSE false END
ORDER BY h.id, r.formulary_id, r.is_active DESC, pt.payload->>'modified_time' DESC NULLS LAST, r.id DESC
ON CONFLICT DO NOTHING;
