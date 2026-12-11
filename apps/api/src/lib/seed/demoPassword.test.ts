import { describe, expect, it } from "vitest";
import { isLocalDatabase, PUBLIC_DEMO_PASSWORD, seedDemoPassword } from "./demoPassword";

const LOCAL = "postgresql://postgres:postgres@localhost:5432/queue_manager?schema=public";
const REMOTE = "postgresql://app:secret@ep-example-123456.ap-southeast-1.aws.neon.tech/neondb";

describe("seedDemoPassword (QM-175)", () => {
  it("returns a password that is set", () => {
    expect(seedDemoPassword({ SEED_DEMO_PASSWORD: "a-private-one", DATABASE_URL: REMOTE })).toBe("a-private-one");
  });

  it.each([undefined, "", "   "])("refuses an unset or blank password (%j), even locally", (password) => {
    for (const url of [LOCAL, REMOTE]) {
      expect(() => seedDemoPassword({ SEED_DEMO_PASSWORD: password, DATABASE_URL: url })).toThrow(
        /^Refusing to seed: SEED_DEMO_PASSWORD is not set/,
      );
    }
  });

  it("allows the public demo password only for a local database", () => {
    expect(seedDemoPassword({ SEED_DEMO_PASSWORD: PUBLIC_DEMO_PASSWORD, DATABASE_URL: LOCAL })).toBe(
      PUBLIC_DEMO_PASSWORD,
    );
    for (const url of [REMOTE, undefined, "not a url", `${LOCAL}&host=db.example.com`]) {
      expect(() => seedDemoPassword({ SEED_DEMO_PASSWORD: PUBLIC_DEMO_PASSWORD, DATABASE_URL: url })).toThrow(
        /public demo password/,
      );
    }
  });

  it("never puts the password in its error", () => {
    expect(() => seedDemoPassword({ SEED_DEMO_PASSWORD: PUBLIC_DEMO_PASSWORD, DATABASE_URL: REMOTE })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining(PUBLIC_DEMO_PASSWORD) }),
    );
  });
});

describe("isLocalDatabase (QM-175)", () => {
  it.each([
    [LOCAL, true],
    ["postgresql://u:p@127.0.0.1:5433/qm_test", true],
    ["postgresql://u:p@[::1]:5432/qm", true],
    ["postgresql://u:p@postgres:5432/queue_manager", true],
    ["postgresql://u:p@LOCALHOST/qm", true],
    [REMOTE, false],
    ["postgresql://u:p@localhost.example.com/qm", false],
    ["postgresql://u:p@postgres.example.com/qm", false],
    ["postgresql://localhost:p@db.example.com/qm", false],
    ["postgresql://u:p@localhost:5432/qm?sslmode=disable&schema=public", true],
    // QM-175 F1: pg-connection-string lets these query options replace the URL's host.
    ["postgresql://u:p@localhost/qm?host=db.example.com", false],
    ["postgresql://u:p@localhost/qm?schema=public&host=ep-prod.neon.tech", false],
    ["postgresql://u:p@localhost/qm?hostaddr=203.0.113.7", false],
    ["postgresql://u:p@postgres/qm?HOST=db.example.com", false],
    ["postgresql://u:p@localhost/qm?options=-c%20search_path%3Dother", false],
    [undefined, false],
    ["", false],
    ["not a url", false],
  ])("%s -> %s", (url, local) => {
    expect(isLocalDatabase(url)).toBe(local);
  });
});
