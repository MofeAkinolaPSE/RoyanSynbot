-- A service can be billed by any company in the list (Settings › Hospital identity), not only urology (367 allowed
-- 'UROLOGY' alone). The company must exist in royan_companies.
ALTER TABLE royan_service_catalog DROP CONSTRAINT IF EXISTS royan_service_catalog_company_check;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'royan_service_catalog_company_fk') THEN
    ALTER TABLE royan_service_catalog ADD CONSTRAINT royan_service_catalog_company_fk
      FOREIGN KEY (company) REFERENCES royan_companies(code) ON UPDATE CASCADE;
  END IF;
END $$;
