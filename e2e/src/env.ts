import { createHmac, randomBytes } from "node:crypto";

/**
 * QM-142: what the suite runs against, and as whom. Everything comes from the environment:
 *   E2E_BASE_URL        the web app (required), e.g. https://app.dev.shubham-yadav.in
 *   E2E_API_URL         the API base, e.g. https://api.dev.shubham-yadav.in/api/v1 (required)
 *   E2E_DEMO_PASSWORD   the dev demo accounts' password: the `dev` secret DEV_SEED_DEMO_PASSWORD
 *                       in CI, `.env.dev.local` locally. Never logged, never read back.
 *   E2E_RUN_ID          optional; CI sets it to <run id>-<attempt>
 *   E2E_DEV_DATABASE_URL, E2E_DEV_DATABASE_SHA256   CI only: turn on the clinic sign-up spec
 */

/** Hosts the suite may reach: dev, or a local stack. Never production. */
const ALLOWED_HOSTS: Record<"web" | "api", readonly string[]> = {
  web: ["app.dev.shubham-yadav.in", "localhost", "127.0.0.1"],
  api: ["api.dev.shubham-yadav.in", "localhost", "127.0.0.1"],
};

/** The URL without a trailing slash, or throws when it isn't an allowed dev or local URL. */
export function checkTargetUrl(kind: "web" | "api", value: string | undefined): string {
  const name = kind === "web" ? "E2E_BASE_URL" : "E2E_API_URL";
  if (!value) throw new Error(`${name} is not set.`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} is not a URL.`);
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (!ALLOWED_HOSTS[kind].includes(url.hostname) || (!local && url.protocol !== "https:") || url.username || url.password) {
    throw new Error(`${name} must be the dev ${kind === "web" ? "web app" : "API"} or localhost; the suite never runs against production.`);
  }
  return url.href.replace(/\/+$/, "");
}

/**
 * A run's own password for the accounts it signs up: derived from the demo password and the run id,
 * so it comes from the `dev` secret, differs every run, and the artifact scan can recompute it. It
 * reveals nothing about the demo password (HMAC-SHA256). The suffix meets the password rules.
 */
export function runPassword(demoPassword: string, runId: string): string {
  return `${createHmac("sha256", demoPassword).update(`qm-e2e:${runId}`).digest("base64url").slice(0, 32)}-Qm9`;
}

export const runId = (process.env.E2E_RUN_ID ?? "").replace(/[^a-z0-9-]/gi, "").toLowerCase() || `local-${randomBytes(4).toString("hex")}`;

/** Prefix of everything the suite creates, so a leftover is recognisable as test data. */
export const E2E_PREFIX = "E2E ";

export function config() {
  demoPasswordFromEnv();
  // The web URL before the API's, so a missing variable is reported in the same order as before QM-145.
  const webUrl = checkTargetUrl("web", process.env.E2E_BASE_URL);
  return { webUrl, ...apiConfig() };
}

export type E2eConfig = ReturnType<typeof config>;

function demoPasswordFromEnv(): string {
  const demoPassword = process.env.E2E_DEMO_PASSWORD ?? "";
  if (!demoPassword) throw new Error("E2E_DEMO_PASSWORD is not set (the dev demo accounts' password).");
  // QM-145: the redaction and the artifact scan ignore values under 6 characters, so a shorter one
  // would pass them unseen.
  if (demoPassword.length < 8) throw new Error("E2E_DEMO_PASSWORD is shorter than 8 characters, too short for the artifact scan to find.");
  return demoPassword;
}

/**
 * What a run needs without the web app: the API, the demo password, the run id and the accounts.
 * QM-145: the Android suite (src/android/) drives the installed app, so it has no E2E_BASE_URL.
 */
export function apiConfig() {
  const demoPassword = demoPasswordFromEnv();
  return {
    apiUrl: checkTargetUrl("api", process.env.E2E_API_URL),
    demoPassword,
    runId,
    // Seeded by apps/api/prisma/seed-dev.ts on every dev deploy (QM-85): passwords and roles reset.
    // QM-200: the suite's own visitor (DEV_E2E_VISITOR), not the testers' shared demo visitor,
    // whose tickets elsewhere would change the visitor journey's screens.
    visitorEmail: "e2e-visitor@queue-manager-dev.example",
    ownerEmail: "owner@aarey-hospital.example",
    // QM-155: Aarey Hospital's front desk (OPERATOR); setup assigns it to the run's desk location.
    deskEmail: "desk@aarey-hospital.example",
  };
}

export type ApiConfig = ReturnType<typeof apiConfig>;
