import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * QM-142: the clinic sign-up spec's two dev-database steps, run as child processes of the API
 * workspace's scripts. The dev database URL goes only to the child, as DATABASE_URL.
 *
 * A child's stdout and stderr are captured and never printed or put in an error: review-clinics
 * prints the database host for GitHub to mask, and a connection error can name the host, so a
 * failure is reported by the step's name and exit code only (security review M2). The workflow
 * masks the URL's parts in the log before the suite starts (src/maskDatabaseUrl.ts).
 */
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

export class QuietProcessError extends Error {}

/** Runs a command; resolves with its stdout, or rejects with its name and exit code only. */
export function runQuiet(name: string, command: string, args: string[], env: NodeJS.ProcessEnv, cwd = REPO_ROOT): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd, env, timeout: 180_000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      if (error) {
        const code = typeof error.code === "number" ? error.code : error.killed ? "killed" : "unknown";
        reject(new QuietProcessError(`${name} failed (exit ${code}); its output is not shown, as it may name the database.`));
        return;
      }
      resolve(stdout);
    });
  });
}

/** True in the CI job that holds the dev database (e2e-dev.yml): the sign-up spec needs it. */
export const devDatabaseAvailable = () =>
  process.env.GITHUB_ACTIONS === "true" && Boolean(process.env.E2E_DEV_DATABASE_URL) && Boolean(process.env.E2E_DEV_DATABASE_SHA256);

function childEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const keep = ["PATH", "HOME", "CI", "GITHUB_ACTIONS", "GITHUB_WORKFLOW_REF", "RUNNER_TEMP", "TMPDIR"];
  const env: NodeJS.ProcessEnv = Object.fromEntries(keep.filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
  return {
    ...env,
    DATABASE_URL: process.env.E2E_DEV_DATABASE_URL ?? "",
    REVIEW_TARGET: "dev",
    REVIEW_DEV_DATABASE_SHA256: process.env.E2E_DEV_DATABASE_SHA256 ?? "",
    ...extra,
  };
}

const npmScript = (script: string, args: string[]) => ["run", "--silent", script, "--workspace=@qm/api", "--", ...args];

/** A fresh confirmation link token for the run's own waiting sign-up (apps/api/scripts/e2e-signup-link.ts). */
export async function signupLinkToken(email: string, password: string): Promise<string> {
  const stdout = await runQuiet("e2e-signup-link", "npm", npmScript("e2e-signup-link", [email]), childEnv({ E2E_SIGNUP_PASSWORD: password }));
  const token = stdout.trim().split("\n").at(-1) ?? "";
  if (!/^[A-Za-z0-9_-]{16,256}$/.test(token)) throw new QuietProcessError("e2e-signup-link printed no token.");
  return token;
}

/** Approves or suspends the run's own clinic with review-clinics (QM-132's dev path, audited as e2e-workflow). */
export async function reviewClinic(action: "approve" | "suspend", orgId: string): Promise<void> {
  if (!/^c[a-z0-9]{24}$/.test(orgId)) throw new Error("Not a clinic id.");
  const args = action === "approve" ? [action, orgId] : [action, orgId, "--reason=OTHER"];
  await runQuiet(`review-clinics ${action}`, "npm", npmScript("review-clinics", [...args, "--apply", `--confirm=${orgId}`]), childEnv({}));
}
