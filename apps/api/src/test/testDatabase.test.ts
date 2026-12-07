import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./testDatabase";

// QM-86: fixture rows must never reach a database that is not a test database.
describe("testDatabaseUrl", () => {
  it("is undefined when TEST_DATABASE_URL is not set", () => {
    expect(testDatabaseUrl({})).toBeUndefined();
    expect(testDatabaseUrl({ TEST_DATABASE_URL: "" })).toBeUndefined();
  });

  it("returns the URL when the database name contains test", () => {
    for (const url of [
      "postgresql://postgres:postgres@localhost:5432/qm_test?schema=public",
      "postgresql://me@localhost:5432/qm_wt3_test",
      "postgres://me@localhost/QM_TEST_2",
    ]) {
      expect(testDatabaseUrl({ TEST_DATABASE_URL: url })).toBe(url);
    }
  });

  it("refuses a database whose name does not contain test, and says which", () => {
    expect(() => testDatabaseUrl({ TEST_DATABASE_URL: "postgresql://me@localhost:5432/queue_manager?schema=public" })).toThrow(
      /names the database "queue_manager".*contains "test"/,
    );
    // "test" elsewhere in the URL does not count: only the database name does.
    expect(() => testDatabaseUrl({ TEST_DATABASE_URL: "postgresql://test:test@test.example:5432/qm_dev?schema=test" })).toThrow(/"qm_dev"/);
    expect(() => testDatabaseUrl({ TEST_DATABASE_URL: "postgresql://me@localhost:5432/" })).toThrow(/names the database ""/);
  });

  it("refuses text that is not a URL", () => {
    expect(() => testDatabaseUrl({ TEST_DATABASE_URL: "qm_test" })).toThrow(/not a valid postgresql:\/\/ URL/);
    // A socket URL names its database in ?db=, which the name check would not see.
    expect(() => testDatabaseUrl({ TEST_DATABASE_URL: "socket:/tmp/test_sock?db=prod" })).toThrow(/not a valid postgresql:\/\/ URL/);
  });
});
