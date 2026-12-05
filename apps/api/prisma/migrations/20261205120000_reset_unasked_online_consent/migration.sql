-- QM-57: before this fix the app sent smsConsent=true on every online join without asking.
-- Turn alerts off for online entries that are still active, so no one gets SMS/WhatsApp
-- they didn't choose. Finished entries are left as they are (no more alerts are sent for them).
-- Walk-in consent was a real choice at the desk and is not touched. Idempotent.

UPDATE "QueueEntry"
SET "smsConsent" = false
WHERE "entryType" = 'ONLINE'
  AND "status" IN ('WAITING', 'NOTIFIED', 'IN_PROGRESS')
  AND "smsConsent" = true;
