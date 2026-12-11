import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Secret } from "./scanArtifacts";

/**
 * QM-142: secrets a run makes for itself (its sign-up password, confirmation link tokens), recorded
 * for the artifact scan in a file outside every artifact folder (mode 0600), and deleted by the scan.
 * One JSON object per line.
 */
export const RUN_SECRETS_FILE = process.env.E2E_RUN_SECRETS_FILE || join(tmpdir(), "qm-e2e-run-values.jsonl");

export function recordRunSecret(label: string, value: string): void {
  appendFileSync(RUN_SECRETS_FILE, `${JSON.stringify({ label, value })}\n`, { mode: 0o600 });
}

export function readRunSecrets(file = RUN_SECRETS_FILE): Secret[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Secret);
}

export function clearRunSecrets(file = RUN_SECRETS_FILE): void {
  rmSync(file, { force: true });
}
