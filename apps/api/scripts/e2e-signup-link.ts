/**
 * QM-142: gives the dev e2e suite a confirmation link for the clinic sign-up its own run just made.
 *
 *   DATABASE_URL=... REVIEW_TARGET=dev REVIEW_DEV_DATABASE_SHA256=... E2E_SIGNUP_PASSWORD=... \
 *     npm run --silent e2e-signup-link --workspace=@qm/api -- <delivered+qm-e2e-...@resend.dev>
 *
 * The real link is only in the email, which CI can't read: Resend keys that can read mail read every
 * email of the account (production's included) and can create keys, so none is put in CI. Instead
 * this gives the run's waiting sign-up a new link (`renewPendingSignupLink`, as "Send a new link"
 * does, so the emailed one stops working) and prints its raw token, the only line on stdout. The
 * test captures it and opens `/verify-email?token=...`, where the browser still has to enter the
 * sign-up's password, as a person would.
 *
 * Refuses unless every one of these holds:
 * - it runs in `.github/workflows/e2e-dev.yml` from main (`GITHUB_WORKFLOW_REF`, GitHub Actions),
 *   against the dev database: the same checks as review-clinics' dev path (QM-132: `REVIEW_TARGET=dev`,
 *   no query parameter that could move the connection, the host/database fingerprint equals
 *   `REVIEW_DEV_DATABASE_SHA256`). These are guard rails against accidents, not a security boundary:
 *   code in the same job could set the variables. The `dev` environment (main only) is the boundary;
 * - the address is one of the suite's own Resend test addresses (`E2E_SIGNUP_EMAIL`), never a person's;
 * - the sign-up's password is `E2E_SIGNUP_PASSWORD` (`findOwnPendingSignup`), so a stranger who signs
 *   up the same address can't get theirs picked.
 * It prints nothing else: no host, no address, no error message (a connection error can echo
 * connection details), only an error's name on stderr.
 */
import { pathToFileURL } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";
import { findOwnPendingSignup, renewPendingSignupLink } from "../src/lib/auth/pendingSignup";
import { E2E_WORKFLOW_AUDIT_BY, describeDatabase } from "./review-clinics";

/** The e2e suite's sign-up addresses: Resend's test inbox, with a run id and a random nonce. */
export const E2E_SIGNUP_EMAIL = /^delivered\+qm-e2e-[a-z0-9-]{12,60}@resend\.dev$/;

export type LinkRequest = { email: string; password: string; url: string };

/** The request, or the reason it is refused. Never echoes the URL, address or password. */
export function checkRequest(argv: string[], env: Record<string, string | undefined>): LinkRequest | string {
  if (argv.length !== 1) return "Usage: e2e-signup-link <delivered+qm-e2e-...@resend.dev>";
  const email = argv[0]!;
  if (!E2E_SIGNUP_EMAIL.test(email)) return "Refusing: the address is not one of the e2e suite's Resend test addresses.";
  const password = env.E2E_SIGNUP_PASSWORD ?? "";
  if (!password) return "E2E_SIGNUP_PASSWORD is not set.";
  const database = describeDatabase(env);
  if (typeof database === "string") return database;
  if (!database.devWorkflow || database.auditBy !== E2E_WORKFLOW_AUDIT_BY) {
    return "Refusing: e2e-signup-link runs only in e2e-dev.yml on main, against the dev database.";
  }
  return { email, password, url: env.DATABASE_URL!.trim() };
}

export type LinkIo = {
  env: Record<string, string | undefined>;
  out: (line: string) => void;
  err: (line: string) => void;
  connect?: (url: string) => Pick<PrismaClient, "pendingSignup" | "$disconnect">;
};

const defaultConnect = (url: string) => new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });

/** Runs the script; returns the exit code. */
export async function main(argv: string[], io: LinkIo): Promise<number> {
  const request = checkRequest(argv, io.env);
  if (typeof request === "string") {
    io.err(request);
    return 2;
  }
  const db = (io.connect ?? defaultConnect)(request.url);
  try {
    const signup = await findOwnPendingSignup(db, request.email, request.password);
    if (!signup) {
      io.err("No waiting sign-up for that address with that password.");
      return 1;
    }
    const token = await renewPendingSignupLink(db, signup.id);
    if (!token) {
      io.err("The sign-up was confirmed or lapsed meanwhile.");
      return 1;
    }
    io.out(token);
    return 0;
  } finally {
    await db.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2), { env: process.env, out: (line) => console.log(line), err: (line) => console.error(line) })
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      console.error(`Failed: ${err instanceof Error ? err.name : "error"}`);
      process.exitCode = 1;
    });
}
