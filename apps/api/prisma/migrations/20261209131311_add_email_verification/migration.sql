-- QM-112: confirm email ownership at sign-up.
-- Expand-only: a nullable column and a new table, neither read nor written by the previous API
-- version, so this is safe to apply before the deploy (the release migrates, then deploys).

-- When the holder proved they own the address. Every account that exists now is treated as
-- confirmed (product decision), except an operator invite nobody has accepted: accepting it with
-- its set-password link confirms the address then.
ALTER TABLE "User" ADD COLUMN "emailVerifiedAt" TIMESTAMP(3);
UPDATE "User" SET "emailVerifiedAt" = "createdAt" WHERE "pendingInviteAt" IS NULL;

-- A sign-up waiting for its confirmation link. Not an account: it holds no address.
CREATE TABLE "PendingSignup" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "chosenPasswordHash" TEXT NOT NULL,
    "dob" TIMESTAMP(3),
    "phone" TEXT,
    "role" "Role" NOT NULL,
    "organizationName" TEXT,
    "category" TEXT,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PendingSignup_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PendingSignup_tokenHash_key" ON "PendingSignup"("tokenHash");
CREATE INDEX "PendingSignup_email_idx" ON "PendingSignup"("email");
