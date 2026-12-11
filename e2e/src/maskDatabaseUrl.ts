import { pathToFileURL } from "node:url";
import { runId, runPassword } from "./env";
import { databaseUrlSecrets } from "./scanArtifacts";

/**
 * QM-142 (security review M2, S2): GitHub masks a secret's whole value in the log, not its parts,
 * and nothing it doesn't know. Run in its own step before the suite, this has GitHub mask the dev
 * database URL's host, user and password on their own (and its database name), so a helper's error
 * can't show them, and the run's own sign-up password, derived from the demo password and the run
 * id. It prints only workflow commands, which GitHub doesn't show.
 */
export function maskCommands(url: string | undefined, demoPassword?: string, runId?: string): string[] {
  const values = databaseUrlSecrets(url).map((secret) => secret.value);
  try {
    const name = url ? decodeURIComponent(new URL(url).pathname.slice(1)) : "";
    if (name.length >= 3) values.push(name);
  } catch {
    // The whole URL is still masked.
  }
  if (demoPassword && runId) values.push(runPassword(demoPassword, runId));
  return values.filter((value) => value && !/[\r\n]/.test(value)).map((value) => `::add-mask::${value}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { E2E_DEV_DATABASE_URL, E2E_DEMO_PASSWORD, E2E_RUN_ID } = process.env;
  for (const line of maskCommands(E2E_DEV_DATABASE_URL, E2E_DEMO_PASSWORD, E2E_RUN_ID ? runId : undefined)) console.log(line);
}
