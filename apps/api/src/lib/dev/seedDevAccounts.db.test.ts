import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "../../../generated/prisma/client";
import { upsertWithKnownPassword } from "@/lib/auth/accountPassword";
import { hashPassword } from "@/lib/auth/password";
import { testDatabaseUrl } from "@/test/testDatabase";
import type { DevVisitor } from "./devClinics";
import { seedDevVisitors } from "./seedDevAccounts";

/**
 * QM-205: the dev seed runs on every deploy against accounts that already exist. The e2e visitor
 * (QM-200) was first seeded without a phone, so the next seed must give the existing row one, not
 * only a new row. Runs when TEST_DATABASE_URL names a migrated test database; the test adds and
 * removes its own rows.
 */
const url = testDatabaseUrl();

const run = `qm205${Date.now().toString(36)}`;
const visitor = (name: string, phone: string): DevVisitor => ({ name, email: `${name}@${run}.example`, phone });

it.runIf(!url && process.env.CI)("needs TEST_DATABASE_URL in CI", () => {
  expect.fail("TEST_DATABASE_URL is not set, so the dev seed database tests did not run");
});

describe.skipIf(!url)("dev seed visitors against Postgres (QM-205)", () => {
  let db: PrismaClient;
  const demoPassword = "seed-test-password";
  let passwordHash: string;

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    passwordHash = await hashPassword(demoPassword);
  });

  afterAll(async () => {
    // If beforeAll failed, db is unset: don't hide its error behind a second one.
    await db?.user.deleteMany({ where: { email: { endsWith: `@${run}.example` } } });
    await db?.$disconnect();
  });

  it("gives a visitor account that already exists without a phone the seeded phone", async () => {
    const existing = visitor("existing", "+919800000901");
    // As QM-200's seed left the e2e visitor: the account, with no phone.
    await upsertWithKnownPassword(db, {
      email: existing.email,
      hash: passwordHash,
      update: {},
      create: { name: existing.name, role: "USER", isVerified: true },
    });

    await seedDevVisitors(db, [existing], { demoPassword, hash: passwordHash });

    const row = await db.user.findUniqueOrThrow({ where: { email: existing.email }, select: { phone: true } });
    expect(row.phone).toBe(existing.phone);
  });

  it("puts the seeded phone back on a visitor account whose phone a tester changed", async () => {
    const changed = visitor("changed", "+919800000903");
    await upsertWithKnownPassword(db, {
      email: changed.email,
      hash: passwordHash,
      update: {},
      create: { name: changed.name, phone: "+919800000999", role: "USER", isVerified: true },
    });

    await seedDevVisitors(db, [changed], { demoPassword, hash: passwordHash });

    const row = await db.user.findUniqueOrThrow({ where: { email: changed.email }, select: { phone: true } });
    expect(row.phone).toBe(changed.phone);
  });

  it("creates a new visitor account with the seeded phone", async () => {
    const fresh = visitor("fresh", "+919800000902");

    await seedDevVisitors(db, [fresh], { demoPassword, hash: passwordHash });

    const row = await db.user.findUniqueOrThrow({ where: { email: fresh.email }, select: { phone: true, role: true } });
    expect(row).toEqual({ phone: fresh.phone, role: "USER" });
  });
});
