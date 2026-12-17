import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { knownPassword, renewedInvite, setKnownPassword, unknownPassword } from "./accountPassword";
import { hashPassword, verifyPassword } from "./password";

const API_ROOT = join(__dirname, "../../..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

// QM-67: "this account has a password its holder knows" and "an invite is pending" must never
// disagree, so one module writes the password column.
describe("account passwords", () => {
  it("a known password always ends a pending invite", () => {
    expect(knownPassword("salt:hash")).toEqual({ passwordHash: "salt:hash", pendingInviteAt: null });
  });

  it("an invited account's unknown password always marks the invite pending", () => {
    const now = new Date("2026-12-07T06:00:00.000Z");
    expect(unknownPassword(now)).toEqual({ passwordHash: expect.stringMatching(/^[0-9a-f]{32}:[0-9a-f]{128}$/), pendingInviteAt: now });
  });

  // QM-195: an invited account's password is made without scrypt, yet nothing signs in with it.
  it("an invited account's unknown password is random, matches no password and still costs a scrypt to check", async () => {
    const now = new Date("2026-12-07T06:00:00.000Z");
    const { passwordHash } = unknownPassword(now);
    expect(unknownPassword(now).passwordHash).not.toBe(passwordHash);
    for (const guess of ["", "password", passwordHash, passwordHash.split(":")[1]!]) {
      expect(await verifyPassword(guess, passwordHash)).toBe(false);
    }
    // The same shape as a real hash, so a sign-in against it runs the whole check.
    const real = await hashPassword("MyOwnPassword1");
    expect(passwordHash.split(":").map((part) => part.length)).toEqual(real.split(":").map((part) => part.length));
  });

  it("a repeated invite keeps the invite pending and restarts its 72 hours (QM-104)", () => {
    const now = new Date("2026-12-07T06:00:00.000Z");
    expect(renewedInvite(now)).toEqual({ pendingInviteAt: now });
  });

  it("setting a password on an existing account retires its outstanding links", async () => {
    const now = new Date("2026-12-07T06:00:00.000Z");
    const db = {
      passwordResetToken: { updateMany: vi.fn(async (_args: unknown) => ({ count: 2 })) },
      user: { update: vi.fn(async (_args: unknown) => ({})) },
    };
    await setKnownPassword(db as never, "u_1", "salt:hash", now);
    expect(db.passwordResetToken.updateMany).toHaveBeenCalledWith({ where: { userId: "u_1", usedAt: null }, data: { usedAt: now } });
    expect(db.user.update).toHaveBeenCalledWith({ where: { id: "u_1" }, data: { passwordHash: "salt:hash", pendingInviteAt: null } });
  });

  it("is the only code that writes the password and pending-invite columns (routes, libraries and seeds)", () => {
    // Every mention of either column outside the helper must be one of these ways of reading it
    // or of handing a hash to the helper. Anything else fails: a property in an object (with or
    // without a value), an assignment, a computed key, raw SQL.
    const column = "(?:passwordHash|pendingInviteAt)";
    const harmless = [
      new RegExp(`\\.${column}\\b(?!\\s*=(?!=))`, "g"), // user.passwordHash, but not user.passwordHash = x
      new RegExp(`\\b${column}: true\\b`, "g"), // a select
      new RegExp(`\\b${column}: (?:string|Date \\| null)`, "g"), // a type
      /\bpendingInviteAt [!=]==/g, // a comparison of a local copy
      /\bpendingInviteAt: \{ lte: /g, // a filter (QM-104 lapsed invites)
      /\{ pendingInviteAt: "asc" \}/g, // an order
      /\bconst passwordHash = await hashPassword\(/g,
      /\bhash: passwordHash\b/g, // upsertWithKnownPassword's argument
      /\bknownPassword\(passwordHash\)/g,
    ];
    const mention = new RegExp(`\\b${column}\\b`);
    const isWrite = (line: string) => mention.test(harmless.reduce((rest, ok) => rest.replace(ok, ""), line));

    for (const write of [
      "data: { passwordHash: hash }",
      "data: { email, passwordHash }",
      "  passwordHash,",
      "  passwordHash",
      "user.passwordHash = hash;",
      'data["passwordHash"] = hash;',
      'UPDATE "User" SET "passwordHash" = $1',
      "data: { pendingInviteAt: null }",
      "update: { pendingInviteAt }",
    ]) {
      expect(isWrite(write), write).toBe(true);
    }

    const offenders = [join(API_ROOT, "src"), join(API_ROOT, "prisma")]
      .flatMap(sourceFiles)
      .filter((file) => !file.endsWith(join("lib", "auth", "accountPassword.ts")) && !file.includes(join("src", "test")))
      .flatMap((file) =>
        readFileSync(file, "utf8")
          .split("\n")
          .map((line, i) => ({ line, where: `${relative(API_ROOT, file)}:${i + 1}` }))
          .filter(({ line }) => isWrite(line))
          .map(({ where }) => where),
      );
    expect(offenders).toEqual([]);
  });
});
