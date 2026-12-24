import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../generated/prisma/client";
import { getLocationQueueDate } from "../src/lib/queue/date";
import { testDatabaseUrl } from "../src/test/testDatabase";
import { DEV_WORKFLOW_AUDIT_BY, E2E_WORKFLOW_AUDIT_BY, SCRIPT_VERSION, databaseFingerprint, main, type ScriptIo } from "./review-clinics";

/**
 * QM-81: the founder's review script against a real Postgres. Runs only when TEST_DATABASE_URL
 * names a migrated test database; CI sets it (the script itself refuses under CI, so these tests
 * pass it an environment without CI).
 */
const url = testDatabaseUrl();
const run = `qm81s${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;
// QM-226: a clinic of another suite in the same database, so its id never contains `run`.
const neighbour = run.replace("qm81s", "qm226n");

it.runIf(!url && process.env.CI)("needs TEST_DATABASE_URL in CI", () => {
  throw new Error("TEST_DATABASE_URL is not set, so the review script database test cannot run");
});

describe.skipIf(!url)("review-clinics script (QM-81)", () => {
  let db: PrismaClient;
  let lines: string[];

  const script = (argv: string[], answer = "", onAsk?: () => Promise<void>, env: Record<string, string> = {}) => {
    lines = [];
    const io: ScriptIo = {
      env: { DATABASE_URL: url, ...env },
      out: (line) => lines.push(line),
      err: (line) => lines.push(line),
      ask: vi.fn(async () => {
        await onAsk?.();
        return answer;
      }),
      // A client of its own each run: the script disconnects it when done.
      connect: (connectionString) => new PrismaClient({ adapter: new PrismaPg({ connectionString }) }),
    };
    return { done: main(argv, io), io };
  };
  const status = async (org: string) => (await db.organization.findUniqueOrThrow({ where: { id: id(org) } })).reviewStatus;
  const audit = (org: string) => db.auditLog.findMany({ where: { entityId: id(org) }, orderBy: { createdAt: "asc" } });

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    await db.organization.createMany({
      data: [
        { id: id("pending"), name: `${run} Pending Clinic`, slug: id("pending") },
        { id: id("approved"), name: `${run} Approved Clinic`, slug: id("approved"), reviewStatus: "APPROVED" },
        { id: id("other"), name: `${run} Other Pending`, slug: id("other") },
        { id: id("e2e"), name: `E2E ${run} clinic`, slug: id("e2e") },
        { id: neighbour, name: "Neighbour Clinic", slug: neighbour, reviewStatus: "APPROVED" },
      ],
    });
    await db.user.create({ data: { id: id("owner"), name: "Owner", email: `${id("owner")}@qm81.example`, passwordHash: "x", role: "SERVICE_PROVIDER" } });
    await db.serviceProviderProfile.create({ data: { userId: id("owner"), organizationId: id("pending"), category: "Dental" } });
    await db.serviceLocation.createMany({
      data: [
        { id: id("approved_loc"), organizationId: id("approved"), name: "Main", timezone: "Asia/Kolkata" },
        { id: id("other_loc"), organizationId: id("other"), name: "Main", timezone: "Asia/Kolkata" },
        // Added while the clinic is pending: what visitors will see once it is approved.
        {
          id: id("pending_loc"),
          organizationId: id("pending"),
          name: "Apollo\u200b Hospital",
          address: "Greams Road, \u202eChennai",
          timezone: "Asia/Kolkata",
        },
        { id: id("pending_gone"), organizationId: id("pending"), name: "Deleted", timezone: "Asia/Kolkata", deletedAt: new Date() },
      ],
    });
    const queueDate = getLocationQueueDate("Asia/Kolkata");
    await db.queueEntry.createMany({
      data: [
        { id: id("t1"), locationId: id("approved_loc"), patientName: "A", phoneNumber: "", tokenNumber: 1, queueDate },
        { id: id("t2"), locationId: id("approved_loc"), patientName: "B", phoneNumber: "", tokenNumber: 2, queueDate, status: "IN_PROGRESS" },
        { id: id("t3"), locationId: id("approved_loc"), patientName: "C", phoneNumber: "", tokenNumber: 3, queueDate, status: "COMPLETED" },
      ],
    });
    // What the location routes write: a rename in the approved clinic, one in a pending clinic.
    await db.auditLog.createMany({
      data: [
        {
          action: "LOCATION_RENAMED",
          entityType: "ServiceLocation",
          entityId: id("approved_loc"),
          metadata: { organizationId: id("approved"), field: "name", from: "Main", to: "Apollo \u001b[2J Hospital" },
        },
        {
          action: "LOCATION_RENAMED",
          entityType: "ServiceLocation",
          entityId: id("other_loc"),
          metadata: { organizationId: id("other"), field: "name", from: "Main", to: "Unseen" },
        },
        // QM-226: what clinic-review.db.test.ts writes when it runs beside this suite.
        {
          action: "LOCATION_RENAMED",
          entityType: "ServiceLocation",
          entityId: `${neighbour}_loc`,
          metadata: { organizationId: neighbour, field: "name", from: "Before", to: "After" },
        },
      ],
    });
  });

  afterAll(async () => {
    if (!db) return;
    await db.auditLog.deleteMany({ where: { OR: [{ entityId: { startsWith: run } }, { entityId: { startsWith: neighbour } }] } });
    await db.queueEntry.deleteMany({ where: { id: { startsWith: run } } });
    await db.serviceLocation.deleteMany({ where: { id: { startsWith: run } } });
    await db.user.deleteMany({ where: { id: { startsWith: run } } });
    await db.organization.deleteMany({ where: { OR: [{ id: { startsWith: run } }, { id: neighbour }] } });
    await db.$disconnect();
  });

  beforeEach(async () => {
    await db.organization.update({ where: { id: id("pending") }, data: { reviewStatus: "PENDING", reviewReasonCode: null, reviewNote: null } });
    await db.organization.update({ where: { id: id("approved") }, data: { reviewStatus: "APPROVED" } });
    await db.auditLog.deleteMany({ where: { entityType: "Organization", entityId: { startsWith: run } } });
  });

  it("names the database by host and name only, and lists pending clinics without changing anything", async () => {
    const before = await db.organization.findMany({ where: { id: { startsWith: run } }, orderBy: { id: "asc" } });
    expect(await script(["list"]).done).toBe(0);
    const output = lines.join("\n");
    const parsed = new URL(url!);
    expect(lines[0]).toBe(`Database: host=${parsed.hostname} name=${parsed.pathname.slice(1)}`);
    expect(output).not.toContain(url!);
    expect(output).toContain(id("pending"));
    expect(output).toContain(`${id("owner")}@qm81.example`);
    expect(output).toContain('category="Dental"');
    expect(output).not.toContain(`${id("approved")}  APPROVED`);
    expect(await db.organization.findMany({ where: { id: { startsWith: run } }, orderBy: { id: "asc" } })).toEqual(before);
  });

  // Security review of QM-81: a dropped founder email loses nothing, because list shows it too.
  it("shows recent location changes of approved clinics, escaped, and not those of clinics under review", async () => {
    expect(await script(["list"]).done).toBe(0);
    // QM-226: `list` covers the whole database, so count only this suite's rows, not its neighbours'.
    const renames = lines.filter((line) => line.includes("LOCATION_RENAMED"));
    expect(renames.filter((line) => line.includes(`clinic=${neighbour} `))).toHaveLength(1);
    const changes = renames.filter((line) => line.includes(run));
    expect(changes).toHaveLength(1);
    expect(changes[0]).toContain(`location=${id("approved_loc")}`);
    expect(changes[0]).toContain(`clinic=${id("approved")}`);
    expect(changes[0]).toContain('"name": "Main" -> "Apollo \\u001b[2J Hospital"');
    expect(changes[0]).not.toContain("\u001b");
    // Older than --since: not shown.
    expect(await script(["list", "--since=2999-01-01"]).done).toBe(0);
    expect(lines.filter((line) => line.includes("LOCATION_RENAMED"))).toHaveLength(0);
  });

  it("dry-runs by default", async () => {
    const { done, io } = script(["approve", id("pending")]);
    expect(await done).toBe(0);
    expect(lines.join("\n")).toMatch(/PENDING -> APPROVED/);
    expect(lines.join("\n")).toMatch(/Dry run: nothing changed/);
    expect(io.ask).not.toHaveBeenCalled();
    expect(await status("pending")).toBe("PENDING");
    expect(await audit("pending")).toEqual([]);
  });

  it("changes nothing when the name typed back doesn't match", async () => {
    expect(await script(["approve", id("pending"), "--apply"], "Some Other Clinic").done).toBe(1);
    expect(await status("pending")).toBe("PENDING");
    expect(await audit("pending")).toEqual([]);
  });

  it("approves with the name typed back, and writes one audit row with no free text in the same transaction", async () => {
    const { done, io } = script(["approve", id("pending"), "--apply"], `${run} Pending Clinic`);
    expect(await done).toBe(0);
    // The prompt names the database again, by host and name only.
    const parsed = new URL(url!);
    const prompt = vi.mocked(io.ask).mock.calls[0]![0];
    expect(prompt).toContain(`host=${parsed.hostname} name=${parsed.pathname.slice(1)}`);
    expect(prompt).toContain(id("pending"));
    expect(prompt).not.toContain(url!);
    const org = await db.organization.findUniqueOrThrow({ where: { id: id("pending") } });
    expect(org.reviewStatus).toBe("APPROVED");
    expect(org.reviewedAt).toBeInstanceOf(Date);
    const rows = await audit("pending");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: null, action: "ORG_APPROVED", entityType: "Organization" });
    expect(rows[0]!.metadata).toEqual({ by: "review-clinics", from: "PENDING", to: "APPROVED", reasonCode: null, scriptVersion: SCRIPT_VERSION });
  });

  it("rejects with a reason code; the note goes to the clinic for its owner, never to the audit log", async () => {
    const note = "Use your clinic's registered name.";
    expect(
      await script(["reject", id("pending"), "--reason=IMPERSONATION", `--note=${note}`, "--apply"], `${run} Pending Clinic`).done,
    ).toBe(0);
    expect(await db.organization.findUniqueOrThrow({ where: { id: id("pending") } })).toMatchObject({
      reviewStatus: "REJECTED",
      reviewReasonCode: "IMPERSONATION",
      reviewNote: note,
    });
    const [row] = await audit("pending");
    expect(row!.metadata).toEqual({ by: "review-clinics", from: "PENDING", to: "REJECTED", reasonCode: "IMPERSONATION", scriptVersion: SCRIPT_VERSION });
    expect(JSON.stringify(row)).not.toContain(note);
  });

  it("refuses a change from a status the decision doesn't allow", async () => {
    expect(await script(["suspend", id("pending"), "--reason=OTHER", "--apply"], `${run} Pending Clinic`).done).toBe(1);
    expect(await script(["reject", id("approved"), "--reason=OTHER", "--apply"], `${run} Approved Clinic`).done).toBe(1);
    expect(await script(["approve", id("approved"), "--apply"], `${run} Approved Clinic`).done).toBe(1);
    expect(await script(["approve", id("no_such_clinic")]).done).toBe(1);
    expect(await status("pending")).toBe("PENDING");
    expect(await status("approved")).toBe("APPROVED");
    expect(await db.auditLog.count({ where: { entityType: "Organization", entityId: { startsWith: run } } })).toBe(0);
  });

  it("changes nothing and exits non-zero when the status changed while it waited for the name", async () => {
    const { done } = script(["approve", id("pending"), "--apply"], `${run} Pending Clinic`, async () => {
      // Someone else (another run of the script) rejected it meanwhile.
      await db.organization.update({ where: { id: id("pending") }, data: { reviewStatus: "REJECTED" } });
    });
    expect(await done).toBe(1);
    expect(lines.join("\n")).toMatch(/changed while this ran/);
    expect(await status("pending")).toBe("REJECTED");
    expect(await audit("pending")).toEqual([]);
  });

  it("shows today's active tickets before a suspension", async () => {
    expect(await script(["suspend", id("approved"), "--reason=POLICY_VIOLATION"]).done).toBe(0);
    expect(lines.join("\n")).toContain("Active tickets today: 2");
    // QM-136: holders aren't cut off (ADR-007); only new visitors lose the clinic.
    expect(lines.join("\n")).not.toMatch(/stop seeing/);
    expect(lines.join("\n")).toContain(
      "New visitors can't find or join it. People holding these tickets keep them, their place in line and the location's name, and are still served, but get no live updates or turn alerts. Staff keep working.",
    );
    expect(await script(["suspend", id("approved"), "--reason=POLICY_VIOLATION", "--apply"], `${run} Approved Clinic`).done).toBe(0);
    expect(await status("approved")).toBe("SUSPENDED");
    expect((await audit("approved")).map((r) => r.action)).toEqual(["ORG_SUSPENDED"]);
  });

  // Code review of QM-81: visitors see the locations, not the clinic's name, so the founder must
  // see them before approving; a location added while pending sends no email.
  it("shows each live location's name, address and time zone in list and before a decision, escaped", async () => {
    expect(await script(["list"]).done).toBe(0);
    const listed = lines.filter((line) => line.includes(`location=${id("pending_loc")}`));
    expect(listed).toEqual([
      `    location=${id("pending_loc")} name="Apollo\\u200b Hospital" address="Greams Road, \\u202eChennai" timezone="Asia/Kolkata"`,
    ]);
    expect(lines.join("\n")).not.toContain(id("pending_gone"));
    expect(lines.join("\n")).not.toMatch(/[\u200b\u202e]/);

    expect(await script(["approve", id("pending")]).done).toBe(0);
    expect(lines).toContain(
      `    location=${id("pending_loc")} name="Apollo\\u200b Hospital" address="Greams Road, \\u202eChennai" timezone="Asia/Kolkata"`,
    );
    expect(lines.join("\n")).not.toContain(id("pending_gone"));
  });

  // Commit review of QM-81: C1 controls (a one-byte CSI, U+009B) and DEL are not escaped by
  // JSON.stringify, and could rewrite the founder's terminal.
  it("prints owner-typed names, categories, addresses and emails with every control and bidi character escaped", async () => {
    const c = (code: number) => String.fromCharCode(code);
    const hostile = `${run} Evil${c(0x1b)}[2K${c(0x9b)}2K${c(0x7f)}${c(0x202e)}\nAPPROVED`;
    await db.organization.create({ data: { id: id("ctrl"), name: hostile, slug: id("ctrl") } });
    await db.user.create({
      data: { id: id("ctrl_owner"), name: "Ctrl", email: `${id("ctrl_owner")}${c(0x9b)}@qm81.example`, passwordHash: "x", role: "SERVICE_PROVIDER" },
    });
    await db.serviceProviderProfile.create({ data: { userId: id("ctrl_owner"), organizationId: id("ctrl"), category: `Den${c(0x9b)}tal` } });
    await db.serviceLocation.create({
      data: { id: id("ctrl_loc"), organizationId: id("ctrl"), name: hostile, address: `Road${c(0x85)}${c(0x1b)}]8;;x`, timezone: "Asia/Kolkata" },
    });
    const raw = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
    try {
      for (const argv of [["list"], ["reject", id("ctrl"), "--reason=IMPERSONATION"]]) {
        expect(await script(argv).done).toBe(0);
        const printed = lines.filter((line) => line.includes(id("ctrl")) || line.includes(run + " Evil"));
        expect(printed.length).toBeGreaterThan(0);
        for (const line of lines) expect(line).not.toMatch(raw);
        expect(lines.join("\n")).toContain(`"${run} Evil\\u001b[2K\\u009b2K\\u007f\\u202e\\nAPPROVED"`);
      }
      expect(await script(["list"]).done).toBe(0);
      expect(lines.join("\n")).toContain(`category="Den\\u009btal"`);
      expect(lines.join("\n")).toContain(`address="Road\\u0085\\u001b]8;;x"`);
      expect(lines.join("\n")).toContain(`\\u009b@qm81.example`);
    } finally {
      await db.serviceLocation.delete({ where: { id: id("ctrl_loc") } });
      await db.user.delete({ where: { id: id("ctrl_owner") } });
    }
  });

  it("accepts the clinic's id typed back, for a name that can't be typed, and prints the name escaped", async () => {
    await db.organization.create({ data: { id: id("spoof"), name: `${run} Apo\u200bllo\u202e Clinic`, slug: id("spoof"), reviewStatus: "APPROVED" } });
    expect(await script(["suspend", id("spoof"), "--reason=IMPERSONATION", "--apply"], id("spoof")).done).toBe(0);
    expect(lines.join("\n")).toContain(`"${run} Apo\\u200bllo\\u202e Clinic"`);
    expect(lines.join("\n")).not.toMatch(/[\u200b\u202e]/);
    expect(await status("spoof")).toBe("SUSPENDED");
  });

  // QM-132: what the dev-only review workflow runs, against this database standing in for dev.
  describe("in the dev workflow (QM-132)", () => {
    const devWorkflow = (argv: string[]) => {
      const parsed = new URL(url!);
      return script(argv, "", undefined, {
        CI: "true",
        GITHUB_ACTIONS: "true",
        REVIEW_TARGET: "dev",
        GITHUB_WORKFLOW_REF: "queue-privated-limited/queue-manager/.github/workflows/dev-review-clinics.yml@refs/heads/main",
        REVIEW_DEV_DATABASE_SHA256: databaseFingerprint(parsed.hostname, decodeURIComponent(parsed.pathname.slice(1))),
      });
    };

    it("lists ids, statuses, counts and time zones only, since the workflow's log is public", async () => {
      expect(await devWorkflow(["list"]).done).toBe(0);
      const output = lines.join("\n");
      expect(lines[0]).toBe(`::add-mask::${new URL(url!).hostname}`);
      expect(lines[1]).toBe("Database: the dev database (fingerprint matched)");
      expect(output).not.toContain(url!);
      expect(output).toMatch(new RegExp(`^${id("pending")}  PENDING  \\S+  reviewedAt=\\S+  locations=1$`, "m"));
      expect(output).toContain(`    location=${id("pending_loc")} timezone="Asia/Kolkata"`);
      // The approved clinic's rename: which location, which change, when; not the names.
      expect(output).toMatch(new RegExp(`LOCATION_RENAMED  location=${id("approved_loc")}  clinic=${id("approved")}$`, "m"));
    });

    // Coordinator security finding on QM-132: the public log carries no owner-typed text at all.
    it("prints no clinic name, category, owner email, location name or address in any command", async () => {
      const output: string[] = [];
      const runAll = async (argv: string[], expected: number) => {
        expect(await devWorkflow(argv).done).toBe(expected);
        output.push(...lines);
      };
      await runAll(["list", "--status=ALL"], 0);
      await runAll(["approve", id("pending")], 0);
      await runAll(["reject", id("pending"), "--reason=DUPLICATE", "--note=Owner-facing note", "--apply", `--confirm=${id("pending")}`], 0);
      await runAll(["approve", id("pending"), "--apply", `--confirm=${id("pending")}`], 0);
      await runAll(["suspend", id("approved"), "--reason=OTHER"], 0);
      await runAll(["suspend", id("approved"), "--reason=OTHER", "--apply", `--confirm=${id("approved")}`], 0);
      await runAll(["suspend", id("approved"), "--reason=OTHER", "--apply", `--confirm=${id("approved")}`], 1);
      await runAll(["approve", `${run}_missing`, "--apply", `--confirm=${run}_missing`], 1);
      const text = output.join("\n");
      expect(text).toContain(`Done: ${id("approved")} is SUSPENDED.`);
      for (const ownerText of [
        "Pending Clinic",
        "Approved Clinic",
        "Other Pending",
        "Dental",
        "@qm81.example",
        "Apollo",
        "Hospital",
        "Greams",
        "Chennai",
        "Main",
        "Deleted",
        "Owner-facing note",
      ]) {
        expect(text).not.toContain(ownerText);
      }
    });

    it("dry-runs without --apply, and asks nothing", async () => {
      const { done, io } = devWorkflow(["approve", id("pending")]);
      expect(await done).toBe(0);
      expect(lines.join("\n")).toMatch(/Dry run: nothing changed/);
      expect(io.ask).not.toHaveBeenCalled();
      expect(await status("pending")).toBe("PENDING");
    });

    it("approves with --confirm instead of a typed answer, and audits it as the dev workflow", async () => {
      const { done, io } = devWorkflow(["approve", id("pending"), "--apply", `--confirm=${id("pending")}`]);
      expect(await done).toBe(0);
      expect(io.ask).not.toHaveBeenCalled();
      expect(lines.join("\n")).toContain(`Done: ${id("pending")} is APPROVED.`);
      expect(await status("pending")).toBe("APPROVED");
      const rows = await audit("pending");
      expect(rows).toHaveLength(1);
      expect(rows[0]!.metadata).toEqual({ by: DEV_WORKFLOW_AUDIT_BY, from: "PENDING", to: "APPROVED", reasonCode: null, scriptVersion: SCRIPT_VERSION });
    });

    it("suspends with a reason code the same way", async () => {
      expect(await devWorkflow(["suspend", id("approved"), "--reason=POLICY_VIOLATION", "--apply", `--confirm=${id("approved")}`]).done).toBe(0);
      expect(await status("approved")).toBe("SUSPENDED");
      expect((await audit("approved"))[0]!.metadata).toMatchObject({ by: DEV_WORKFLOW_AUDIT_BY, reasonCode: "POLICY_VIOLATION" });
    });

    // QM-142: the e2e suite's job reviews only its own "E2E ..." clinics, and audits as e2e-workflow.
    it("from e2e-dev.yml, approves only an E2E clinic, audited as the e2e workflow", async () => {
      const parsed = new URL(url!);
      const e2e = (argv: string[]) =>
        script(argv, "", undefined, {
          CI: "true",
          GITHUB_ACTIONS: "true",
          REVIEW_TARGET: "dev",
          GITHUB_WORKFLOW_REF: "queue-privated-limited/queue-manager/.github/workflows/e2e-dev.yml@refs/heads/main",
          REVIEW_DEV_DATABASE_SHA256: databaseFingerprint(parsed.hostname, decodeURIComponent(parsed.pathname.slice(1))),
        }).done;
      expect(await e2e(["approve", id("other"), "--apply", `--confirm=${id("other")}`])).toBe(2);
      expect(await status("other")).toBe("PENDING");
      expect(await audit("other")).toEqual([]);
      expect(await e2e(["approve", id("e2e"), "--apply", `--confirm=${id("e2e")}`])).toBe(0);
      expect(await status("e2e")).toBe("APPROVED");
      expect((await audit("e2e"))[0]!.metadata).toMatchObject({ by: E2E_WORKFLOW_AUDIT_BY, from: "PENDING", to: "APPROVED" });
    });

    it("changes nothing when --confirm names another clinic", async () => {
      expect(await devWorkflow(["approve", id("pending"), "--apply", `--confirm=${id("other")}`]).done).toBe(2);
      expect(await status("pending")).toBe("PENDING");
      expect(await audit("pending")).toEqual([]);
    });
  });
});
