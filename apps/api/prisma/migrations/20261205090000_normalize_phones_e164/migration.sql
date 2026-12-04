-- QM-33: normalize phones stored before E.164 validation.
-- Product decision: 10-digit Indian mobiles (first digit 6-9), with or without spaces,
-- dashes, brackets, dots, a leading 0 or a bare 91 prefix, become +91XXXXXXXXXX.
-- Other non-E.164 values are left as they are; queue join rejects them with PHONE_INVALID
-- and asks the user to update their phone on the Profile tab. Idempotent.

UPDATE "User"
SET "phone" = '+91' || right(regexp_replace("phone", '[[:space:]().-]', '', 'g'), 10)
WHERE "phone" IS NOT NULL
  AND "phone" !~ '^\+[1-9][0-9]{6,14}$'
  AND regexp_replace("phone", '[[:space:]().-]', '', 'g') ~ '^(\+?91|0)?[6-9][0-9]{9}$';

UPDATE "QueueEntry"
SET "phoneNumber" = '+91' || right(regexp_replace("phoneNumber", '[[:space:]().-]', '', 'g'), 10)
WHERE "phoneNumber" !~ '^\+[1-9][0-9]{6,14}$'
  AND regexp_replace("phoneNumber", '[[:space:]().-]', '', 'g') ~ '^(\+?91|0)?[6-9][0-9]{9}$';
