-- Lab / scan-only visits (11 Dec 2026): no vitals and no doctor. A visit opened for a test only now starts on the
-- lab queue (status lab_ordered) and, when the results are out, goes to pay / discharge rather than doctor review
-- (review_after_results = false). Open visits made before this change are put on the same path.
UPDATE royan_encounters
   SET review_after_results = false
 WHERE visit_purpose IN ('lab', 'scan', 'investigation')
   AND COALESCE(status, '') NOT IN ('discharged', 'cancelled', 'removed')
   AND review_after_results IS DISTINCT FROM false;

UPDATE royan_encounters
   SET status = 'lab_ordered', updated_at = now()
 WHERE visit_purpose IN ('lab', 'scan', 'investigation')
   AND status IN ('patient_registered', 'triaged', 'nurse_assessment', 'called', 'consulting');

-- results already back on such a visit: done, not waiting for a doctor
UPDATE royan_encounters
   SET status = 'billing_pending', updated_at = now()
 WHERE visit_purpose IN ('lab', 'scan', 'investigation')
   AND status = 'awaiting_results';
