import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * QM-81 (ADR-007): a clinic's review status is changed only by the founder's script
 * (apps/api/scripts/review-clinics.ts). These checks read the source, so a new route or module
 * that could approve a clinic fails here before review.
 *
 * They are a tripwire, not a proof: they read text, so they miss a write reached by aliasing
 * (`const { organization } = tx`, `tx.organization["update"]`), a `data` object built in another
 * file, or SQL assembled at run time. Code review still checks every Organization write.
 */
const RAW_ORGANIZATION_WRITE = /(UPDATE|INSERT\s+INTO)\s+(?:"?public"?\.)?"Organization"/i;
const API_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SRC = join(API_ROOT, "src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const files = sourceFiles(SRC).map((path) => ({ path: relative(API_ROOT, path), text: readFileSync(path, "utf8") }));

/** The text of a call from its opening parenthesis to the matching one. */
function callText(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === "(") depth += 1;
    else if (text[i] === ")" && --depth === 0) return text.slice(open, i + 1);
  }
  return text.slice(open);
}

/** The only Prisma writes to Organization in src/, and what each may set. */
const ALLOWED_ORGANIZATION_WRITES: Record<string, string[]> = {
  // A confirmed clinic owner's sign-up creates the clinic: review status is the database default.
  "src/lib/auth/pendingSignup.ts": ["create"],
  // Account deletion clears the founder's note to the owner (DPDP).
  "src/lib/account/deleteAccount.ts": ["updateMany"],
};
const STATUS_FIELDS = /\b(reviewStatus|reviewedAt|reviewReasonCode)\b/;

describe("only the founder's script changes a clinic's review status (QM-81)", () => {
  it("no module in src/ imports scripts/", () => {
    const importsScripts = files.filter(({ text }) => /(from\s+|import\s*\(\s*|require\s*\(\s*)["'][^"']*\bscripts\//.test(text));
    expect(importsScripts.map((f) => f.path)).toEqual([]);
  });

  it("every Prisma write to Organization in src/ is allowed, and none sets the review status", () => {
    const writes = files.flatMap(({ path, text }) =>
      [...text.matchAll(/\.organization\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(/g)].map((match) => ({
        path,
        method: match[1]!,
        call: callText(text, match.index! + match[0].length - 1),
      })),
    );
    for (const write of writes) {
      expect(ALLOWED_ORGANIZATION_WRITES[write.path] ?? [], `${write.path} writes Organization with ${write.method}`).toContain(write.method);
      expect(write.call, `${write.path} sets a review status field`).not.toMatch(STATUS_FIELDS);
    }
    expect(writes.length).toBe(Object.values(ALLOWED_ORGANIZATION_WRITES).flat().length);
  });

  it("no module writes Organization through a relation or raw SQL", () => {
    for (const { path, text } of files) {
      expect(text, `${path}: nested write to an organization`).not.toMatch(
        /organization\s*:\s*\{\s*(create|connectOrCreate|update|upsert)\b/i,
      );
      expect(text, `${path}: raw SQL write to Organization`).not.toMatch(RAW_ORGANIZATION_WRITE);
    }
  });

  it("these checks catch the ways a route could approve a clinic", () => {
    const approveInRoute = `await tx.organization.update({ where: { id }, data: { reviewStatus: "APPROVED" } });`;
    const open = approveInRoute.indexOf("(", approveInRoute.indexOf(".update"));
    expect(callText(approveInRoute, open)).toMatch(STATUS_FIELDS);
    expect(`tx.serviceLocation.update({ data: { organization: { update: { reviewStatus: "APPROVED" } } } })`).toMatch(
      /organization\s*:\s*\{\s*(create|connectOrCreate|update|upsert)\b/i,
    );
    expect(`$executeRaw\`UPDATE "Organization" SET "reviewStatus" = 'APPROVED'\``).toMatch(RAW_ORGANIZATION_WRITE);
    expect(`$executeRaw\`UPDATE "public"."Organization" SET "reviewStatus" = 'APPROVED'\``).toMatch(RAW_ORGANIZATION_WRITE);
    expect(`$executeRaw\`insert into public."Organization" (id) values ('x')\``).toMatch(RAW_ORGANIZATION_WRITE);
  });

  it("the script reads DATABASE_URL only from its own environment, never from a .env file or the app's client", () => {
    const script = readFileSync(join(API_ROOT, "scripts/review-clinics.ts"), "utf8");
    expect(script).not.toMatch(/dotenv/);
    expect(script).not.toMatch(/lib\/prisma["']/);
  });
});
