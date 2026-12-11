import { pathToFileURL } from "node:url";
import { databaseUrlSecrets } from "./scanArtifacts";

/**
 * QM-142 (security review M2): GitHub masks a secret's whole value in the log, not its parts. Run
 * in its own step before the suite, this has GitHub mask the dev database URL's host, user and
 * password on their own (and its database name), so a helper's error can't show them. It prints
 * only workflow commands, which GitHub doesn't show.
 */
export function maskCommands(url: string | undefined): string[] {
  const values = databaseUrlSecrets(url).map((secret) => secret.value);
  try {
    const name = url ? decodeURIComponent(new URL(url).pathname.slice(1)) : "";
    if (name.length >= 3) values.push(name);
  } catch {
    // The whole URL is still masked.
  }
  return values.filter((value) => value && !/[\r\n]/.test(value)).map((value) => `::add-mask::${value}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const line of maskCommands(process.env.E2E_DEV_DATABASE_URL)) console.log(line);
}
