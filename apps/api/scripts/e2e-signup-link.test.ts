import { describe, expect, it, vi } from "vitest";
import { hashPassword, hashToken } from "../src/lib/auth/password";
import { checkRequest, main } from "./e2e-signup-link";
import { databaseFingerprint } from "./review-clinics";

// QM-142: the e2e suite's dev-only link helper refuses everything but its own run's sign-up.
const DEV_URL = "postgresql://qa:s3cr3t-pass@ep-dev-123.ap-southeast-1.aws.neon.tech/qm_dev?sslmode=require";
const EMAIL = "delivered+qm-e2e-12345-1-abcdefghijkl@resend.dev";
const env = (overrides: Record<string, string | undefined> = {}) => ({
  CI: "true",
  GITHUB_ACTIONS: "true",
  REVIEW_TARGET: "dev",
  GITHUB_WORKFLOW_REF: "queue-privated-limited/queue-manager/.github/workflows/e2e-dev.yml@refs/heads/main",
  REVIEW_DEV_DATABASE_SHA256: databaseFingerprint("ep-dev-123.ap-southeast-1.aws.neon.tech", "qm_dev"),
  DATABASE_URL: DEV_URL,
  E2E_SIGNUP_PASSWORD: "run-password-xyz",
  ...overrides,
});

describe("e2e-signup-link (QM-142)", () => {
  it("accepts the e2e workflow on main, against dev, for an e2e Resend test address", () => {
    expect(checkRequest([EMAIL], env())).toEqual({ email: EMAIL, password: "run-password-xyz", url: DEV_URL });
  });

  it("refuses any other workflow, branch, database, address or a missing password, without echoing secrets", () => {
    const refused: [string[], Record<string, string | undefined>][] = [
      [[EMAIL], env({ GITHUB_WORKFLOW_REF: "queue-privated-limited/queue-manager/.github/workflows/dev-review-clinics.yml@refs/heads/main" })],
      [[EMAIL], env({ GITHUB_WORKFLOW_REF: "queue-privated-limited/queue-manager/.github/workflows/e2e-dev.yml@refs/heads/other" })],
      [[EMAIL], env({ GITHUB_WORKFLOW_REF: undefined })],
      [[EMAIL], env({ GITHUB_ACTIONS: undefined, CI: undefined })],
      [[EMAIL], env({ REVIEW_TARGET: undefined })],
      [[EMAIL], env({ DATABASE_URL: DEV_URL.replace("qm_dev", "qm_prod") })],
      [[EMAIL], env({ DATABASE_URL: `${DEV_URL}&host=ep-prod-999.example` })],
      [[EMAIL], env({ E2E_SIGNUP_PASSWORD: undefined })],
      [["someone@example.com"], env()],
      [["delivered+qm-e2e-short@resend.dev"], env()],
      [["delivered+qm-e2e-12345-1-abcdefghijkl@resend.dev.evil.example"], env()],
      [["x" + EMAIL], env()],
      [[EMAIL, EMAIL], env()],
      [[], env()],
    ];
    for (const [argv, e] of refused) {
      const result = checkRequest(argv, e);
      expect(result, JSON.stringify(argv)).toEqual(expect.any(String));
      expect(String(result)).not.toMatch(/s3cr3t|run-password|ep-dev-123|ep-prod/);
    }
  });

  it("renews the link of the sign-up made with the run's password and prints only its token", async () => {
    const chosenPasswordHash = await hashPassword("run-password-xyz");
    const strangerHash = await hashPassword("someone-else-password");
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const db = {
      pendingSignup: {
        findMany: vi.fn().mockResolvedValue([
          { id: "stranger", chosenPasswordHash: strangerHash },
          { id: "ours", chosenPasswordHash },
        ]),
        updateMany,
      },
      $disconnect: vi.fn().mockResolvedValue(undefined),
    };
    const out: string[] = [];
    const err: string[] = [];
    const code = await main([EMAIL], { env: env(), out: (l) => out.push(l), err: (l) => err.push(l), connect: () => db as never });
    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(out).toHaveLength(1);
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: "ours" }), data: { tokenHash: hashToken(out[0]!) } }));
    expect(db.$disconnect).toHaveBeenCalled();
  });

  it("prints nothing on stdout when no sign-up matches", async () => {
    const db = {
      pendingSignup: { findMany: vi.fn().mockResolvedValue([]), updateMany: vi.fn() },
      $disconnect: vi.fn().mockResolvedValue(undefined),
    };
    const out: string[] = [];
    expect(await main([EMAIL], { env: env(), out: (l) => out.push(l), err: () => {}, connect: () => db as never })).toBe(1);
    expect(out).toEqual([]);
    expect(db.pendingSignup.updateMany).not.toHaveBeenCalled();
  });
});
