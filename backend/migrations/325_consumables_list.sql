-- The pharmacy's consumables are one list (client, 14 Dec 2026: "I can't see the consumables"). These were filed as
-- drugs when the catalogue came over, so they never showed under Consumables: sutures, tubes, test strips, antiseptics,
-- dispensing envelopes and the like. Only the filing changes: prices, stock and bills stay as they are, and anyone in
-- the pharmacy can move an item in or out (Consumables > Edit). Safe to run again.
UPDATE royan_drug_formulary SET category = 'consumable', updated_at = now()
 WHERE COALESCE(category, 'drug') = 'drug' AND form = 'other'
   AND (generic_name ~* '^(nylon|vicryl|prolene|chromic|silk)\M'
     OR generic_name ~* '\m(strips?|syringe|gloves?|gauze|cannula|catheter|needles?|bandage|plaster|face mask|urine bag|giving set|surgical blade|endotracheal tube|suction tube|sunction tube|feeding tube|sandbag|traction kit|dispensing envelope|cotton wool)\M'
     OR upper(trim(generic_name)) IN ('SPIRIT', 'METHYLATED SPIRIT', 'HYDROGEN PEROXIDE', 'POVIDONE IODINE', 'DETTOL', 'JIK', 'ACCU CHECK MACHINE', 'HEMOSMART MACHINE'));
