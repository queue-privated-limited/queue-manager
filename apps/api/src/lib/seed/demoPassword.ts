/**
 * QM-175: the demo accounts' password for the seeds (`prisma/seed.ts`, `prisma/seed-dev.ts`).
 *
 * There is no fallback: a seed with SEED_DEMO_PASSWORD unset or empty stops before it touches the
 * database. The public demo password (in .env.example and docker-compose.yml, so published with
 * this repository) is accepted only for a database on this machine or in the local Docker Compose
 * stack, where setting it is the explicit opt-in. Anywhere else it would hand out working staff
 * logins, so the seed refuses it.
 *
 * Accepted residual risk: "local" is judged from the URL alone, without resolving it. A tunnel or
 * proxy listening on localhost that forwards to a remote database, or a `postgres` host name that
 * resolves elsewhere (an /etc/hosts entry, another Docker network), counts as local.
 */
export const PUBLIC_DEMO_PASSWORD = "DemoPass123!";

/** Hosts that are this machine, or the `postgres` service of docker-compose.yml. */
const LOCAL_DATABASE_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "postgres"]);

/**
 * The only query options a local URL may carry. pg-connection-string lets query options such as
 * `?host=` or `?hostaddr=` override the URL's host, so any other option makes the URL non-local.
 */
const LOCAL_URL_OPTIONS = new Set(["schema", "sslmode"]);

/** Whether `databaseUrl` names a database on this machine (or the Compose stack's own). */
export function isLocalDatabase(databaseUrl: string | undefined): boolean {
  if (!databaseUrl) return false;
  try {
    const url = new URL(databaseUrl);
    if ([...url.searchParams.keys()].some((key) => !LOCAL_URL_OPTIONS.has(key))) return false;
    return LOCAL_DATABASE_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * The password to give the seeded demo accounts, or an error naming the variable (never a value).
 */
export function seedDemoPassword(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const password = env.SEED_DEMO_PASSWORD;
  if (!password?.trim()) {
    throw new Error(
      "Refusing to seed: SEED_DEMO_PASSWORD is not set. Set it to the demo accounts' password; there is no default.",
    );
  }
  if (password === PUBLIC_DEMO_PASSWORD && !isLocalDatabase(env.DATABASE_URL)) {
    throw new Error(
      "Refusing to seed: SEED_DEMO_PASSWORD is the public demo password, which is allowed only for a local database. Use a private password.",
    );
  }
  return password;
}
