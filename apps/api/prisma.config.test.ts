import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// QM-117: the config must never pick a database by itself. With DATABASE_URL unset, a command
// that connects (migrate deploy/dev/reset, db push/seed, studio) has to stop with an error that
// names DATABASE_URL, while loading the config, as `prisma generate` does, keeps working.

// An apps/api/.env on a developer's machine must not decide what these tests see.
vi.mock("dotenv/config", () => ({}));

const saved = process.env.DATABASE_URL;

async function loadConfig() {
  vi.resetModules();
  return (await import("./prisma.config")).default;
}

beforeEach(() => {
  delete process.env.DATABASE_URL;
});

afterEach(() => {
  if (saved === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = saved;
});

describe("prisma.config datasource", () => {
  it("loads without DATABASE_URL, so prisma generate needs no database", async () => {
    const config = await loadConfig();
    expect(config.schema).toBe("prisma/schema.prisma");
    expect(config.migrations?.path).toBe("prisma/migrations");
  });

  it("refuses to give a database URL when DATABASE_URL is unset, instead of falling back to a local one", async () => {
    const config = await loadConfig();
    expect(() => config.datasource?.url).toThrow(/DATABASE_URL is not set/);
  });

  it("treats an empty DATABASE_URL as unset", async () => {
    process.env.DATABASE_URL = "";
    const config = await loadConfig();
    expect(() => config.datasource?.url).toThrow(/DATABASE_URL is not set/);
  });

  it("uses DATABASE_URL when it is set", async () => {
    const config = await loadConfig();
    process.env.DATABASE_URL = "postgresql://someone@db.example:5432/qm_example_test";
    expect(config.datasource?.url).toBe("postgresql://someone@db.example:5432/qm_example_test");
  });
});
