-- Scancare Accounts (client, 30 Dec 2026): Scancare's own accountant, who keeps Scancare Books and sees Scancare's bills,
-- and nothing of the hospital's or Urology's. Must equal constants.STAFF_ROLES. Safe to run again.
BEGIN;
ALTER TABLE royan_staff DROP CONSTRAINT IF EXISTS chk_staff_role;
ALTER TABLE royan_staff ADD CONSTRAINT chk_staff_role CHECK (role IS NULL OR role = ANY (ARRAY[
  'admin','management','doctor','nurse','pharmacist','pharm_tech','lab','lab_senior','radiology','scancare_marketing','scancare_accounts',
  'receptionist','physiotherapist','finance','hr','ops','quality_assurance','hmo','cashier','store','auditor']));
ALTER TABLE royan_staff_registrations DROP CONSTRAINT IF EXISTS royan_staff_registrations_role_check;
ALTER TABLE royan_staff_registrations ADD CONSTRAINT royan_staff_registrations_role_check CHECK (role = ANY (ARRAY[
  'admin','management','doctor','nurse','pharmacist','pharm_tech','lab','lab_senior','radiology','scancare_marketing','scancare_accounts',
  'receptionist','physiotherapist','finance','hr','ops','quality_assurance','hmo','cashier','store','auditor']));
COMMIT;
