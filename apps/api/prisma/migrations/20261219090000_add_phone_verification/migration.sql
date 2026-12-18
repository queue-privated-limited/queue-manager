-- QM-214 (ADR-008): verify the account phone with a one-time code before any text alert.
--
-- Expand-only, safe with the app running: two enums, a new table and its indexes, and a nullable
-- column on "User", with no backfill (nobody is verified until they verify: sign-up phones were
-- never checked). The API version before this migration neither reads nor writes any of it, so the
-- migration and the API can deploy in either order. The triggers below only ever clear the new
-- column, which that version never sets.
--
-- Adding the column and the triggers briefly locks "User". If a long transaction holds it, fail the
-- deploy job (it can be re-run) instead of queueing every sign-in behind the wait.
SET lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "PhoneVerificationPurpose" AS ENUM ('ACCOUNT', 'WALK_IN');

-- CreateEnum
CREATE TYPE "PhoneVerificationSendStatus" AS ENUM ('RESERVED', 'SENT', 'FAILED', 'SUPPRESSED');

-- AlterTable
ALTER TABLE "User" ADD COLUMN "phoneVerifiedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "PhoneVerification" (
    "id" TEXT NOT NULL,
    "purpose" "PhoneVerificationPurpose" NOT NULL,
    "userId" TEXT,
    "phone" TEXT,
    "phoneHash" TEXT NOT NULL,
    "sendStatus" "PhoneVerificationSendStatus" NOT NULL,
    "errorCode" TEXT,
    "verificationSid" TEXT,
    "checkCount" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "supersededAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PhoneVerification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PhoneVerification_userId_createdAt_idx" ON "PhoneVerification"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "PhoneVerification_phoneHash_createdAt_idx" ON "PhoneVerification"("phoneHash", "createdAt");

-- CreateIndex
CREATE INDEX "PhoneVerification_createdAt_idx" ON "PhoneVerification"("createdAt");

-- AddForeignKey: SetNull, so deleting an account keeps the rows the per-phone and global caps count.
ALTER TABLE "PhoneVerification" ADD CONSTRAINT "PhoneVerification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The database clears the verification on any change to the phone, so no writer of "User".phone
-- (PATCH /auth/me, seeds, scripts, future code) can forget it. An update that sets the
-- verification time together with the phone (a successful check) keeps the time it sets.
CREATE FUNCTION "user_clear_phone_verification"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."phoneVerifiedAt" IS NOT DISTINCT FROM OLD."phoneVerifiedAt" THEN
    NEW."phoneVerifiedAt" := NULL;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "User_clear_phone_verification"
  BEFORE UPDATE OF phone ON "User"
  FOR EACH ROW
  WHEN (OLD.phone IS DISTINCT FROM NEW.phone)
  EXECUTE FUNCTION "user_clear_phone_verification"();

-- No insert (sign-up confirmation, seeds, scripts) can create an account that starts verified.
CREATE FUNCTION "user_no_verified_insert"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."phoneVerifiedAt" := NULL;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "User_no_verified_insert"
  BEFORE INSERT ON "User"
  FOR EACH ROW
  EXECUTE FUNCTION "user_no_verified_insert"();
