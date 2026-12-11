-- QM-159: since QM-151 "NotificationLog"."errorMessage" holds one of the fixed codes in
-- NotificationErrorCodeSchema (@qm/shared), but rows written before it may still hold a provider's
-- or an exception's raw text (hostnames, account fragments, request ids, tokens) at rest. The API
-- already maps them on read (toNotificationErrorCode in apps/api/src/lib/notifications/errorCodes.ts);
-- this rewrites them the same way, so the text is gone from the database too:
-- - TWILIO_HTTP_4xx and PUSH_HTTP_4xx become PROVIDER_REJECTED;
-- - any other TWILIO_HTTP_<3 digits> or PUSH_HTTP_<3 digits> becomes PROVIDER_UNAVAILABLE;
-- - anything else that isn't NULL or a fixed code becomes SEND_FAILED.
-- [0-9], not \d, so only ASCII digits match, as \d does in the API's JavaScript pattern.
--
-- Data only, no schema change, forward-only. Complete only once the API serving when it runs
-- already writes codes, that is once QM-151 is in production: an API from before QM-151 still
-- stores raw text, and a row it writes after this ran keeps that text (mapped on read by QM-151's
-- code, but at rest). If QM-151 and this ship in the same release, rows written between this
-- migration and the deploy need a second, identical run. Idempotent: rows already holding a code,
-- and NULLs (sent messages), are skipped, so running it again updates only rows written since.
-- (apps/api/src/lib/notifications/errorCodesMigration.db.test.ts runs this file.)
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
