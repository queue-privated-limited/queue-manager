/**
 * The database the `*.db.test.ts` files may write their fixture rows to: `TEST_DATABASE_URL`, or
 * undefined when it is not set (those tests are then skipped, except in CI, where each file fails
 * instead). The tests insert clinics, users and queue entries, so a URL that names anything but a
 * test database is refused: the database's name must contain "test" (CI uses `qm_test`). This
 * throws while the test file loads, so the file fails before it can open a connection.
 */
export function testDatabaseUrl(env: Record<string, string | undefined> = process.env): string | undefined {
  const url = env.TEST_DATABASE_URL;
  if (!url) return undefined;
  let name: string;
  try {
    const parsed = new URL(url);
    // Other forms (a socket path with ?db=) name the database somewhere this check does not read.
    if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") throw new Error("not a postgresql:// URL");
    name = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  } catch {
    throw new Error("TEST_DATABASE_URL is not a valid postgresql:// URL, so the database tests will not run against it");
  }
  if (!name.toLowerCase().includes("test")) {
    throw new Error(
      `TEST_DATABASE_URL names the database "${name}". The database tests add fixture rows, so they only run against a database whose name contains "test" (for example qm_test).`,
    );
  }
  return url;
}
