import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import type * as passwordModule from "@/lib/auth/password";

/**
 * Password hashing for route tests that run many logins (QM-124, QM-126). Production scrypt
 * (N=16384) takes ~50 ms a check and every login, resend or confirmation does up to 3 (QM-112), so
 * under CPU load such tests passed their 5 s timeout. Vitest doesn't stop a timed-out test: its
 * remaining requests ran on into the next test and changed that test's rate limits and password
 * check counts.
 *
 * This is the same scrypt, `salt:hex` format and constant-time compare at N=256, 1/64 of the cost:
 * the heaviest test (~600 checks) stays well under 5 s under load, where N=1024 took 3 s of it.
 * `auth.test.ts` tests the production cost. Use it in a test file with:
 *
 *   vi.mock("@/lib/auth/password", async (importOriginal) => ({
 *     ...(await importOriginal<typeof import("@/lib/auth/password")>()),
 *     ...(await import("@/test/lowCostPasswordHash")).lowCostPasswordHashing,
 *   }));
 */
const TEST_SCRYPT_COST = 256;

const derive = (password: string, salt: string) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, 64, { N: TEST_SCRYPT_COST, r: 8, p: 1 }, (error, key) => (error ? reject(error) : resolve(key))),
  );

export const lowCostPasswordHashing = {
  hashPassword: async (password: string) => {
    const salt = randomBytes(16).toString("hex");
    return `${salt}:${(await derive(password, salt)).toString("hex")}`;
  },
  verifyPassword: async (password: string, storedHash: string) => {
    const [salt, hexKey] = storedHash.split(":");
    if (!salt || !hexKey) return false;
    const expected = Buffer.from(hexKey, "hex");
    const derived = await derive(password, salt);
    return expected.length === derived.length && timingSafeEqual(expected, derived);
  },
} satisfies Pick<typeof passwordModule, "hashPassword" | "verifyPassword">;
