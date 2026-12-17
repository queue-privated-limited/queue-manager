-- QM-169: the second, identical run of 20261212100000_rewrite_notification_error_codes (QM-159).
-- QM-151 (store only fixed codes) and QM-159 shipped in one release, so between that release's
-- migration and its deploy the API from before QM-151 kept storing a provider's or an exception's
-- raw text in "NotificationLog"."errorMessage". The API maps those rows on read
-- (toNotificationErrorCode in apps/api/src/lib/notifications/errorCodes.ts); this rewrites them at
-- rest the same way. It must ship in a release after the one carrying QM-151 and QM-159, so the API
-- serving when it runs already writes codes (in the same release it would run right after QM-159's,
-- before the deploy, and change nothing):
-- - TWILIO_HTTP_4xx and PUSH_HTTP_4xx become PROVIDER_REJECTED;
-- - any other TWILIO_HTTP_<3 digits> or PUSH_HTTP_<3 digits> becomes PROVIDER_UNAVAILABLE;
-- - anything else that isn't NULL or a fixed code becomes SEND_FAILED.
-- [0-9], not \d, so only ASCII digits match, as \d does in the API's JavaScript pattern.
--
-- Data only, no schema change, forward-only. Idempotent: rows already holding a code, and NULLs
-- (sent messages), are skipped. The statements are the QM-159 migration's, unchanged
-- (apps/api/src/lib/notifications/errorCodesMigration.db.test.ts checks that, and runs this file).
--
-- The update takes row locks on "NotificationLog". If a long transaction holds one, fail the
-- deploy job instead of queueing notification writes behind the wait. The failed migration rolls
-- back but stays recorded, so later deploys stop with P3009 until it is marked rolled back
-- (`prisma migrate resolve --rolled-back`, Production-Deployment.md "A migration failed"); then
-- re-run the job.
-- Prisma currently sends a migration file as one query, which Postgres runs as one implicit
-- transaction, so the setting ends with it. Were that to change, Postgres would warn and apply
-- no timeout: slower to fail, nothing else.
SET LOCAL lock_timeout = '5s';

UPDATE "NotificationLog"
SET "errorMessage" = CASE
  WHEN "errorMessage" ~ '^(TWILIO|PUSH)_HTTP_4[0-9]{2}$' THEN 'PROVIDER_REJECTED'
  WHEN "errorMessage" ~ '^(TWILIO|PUSH)_HTTP_[0-9]{3}$' THEN 'PROVIDER_UNAVAILABLE'
  ELSE 'SEND_FAILED'
END
WHERE "errorMessage" IS NOT NULL
  AND "errorMessage" NOT IN (
    'PUSH_PROVIDER_NOT_CONFIGURED',
    'SMS_PROVIDER_NOT_CONFIGURED',
    'WHATSAPP_PROVIDER_NOT_CONFIGURED',
    'PROVIDER_REJECTED',
    'PROVIDER_UNAVAILABLE',
    'PROVIDER_TIMEOUT',
    'SEND_FAILED'
  );
