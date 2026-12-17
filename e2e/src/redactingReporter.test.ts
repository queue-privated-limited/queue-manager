import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import RedactingReporter, { REDACTED, redact } from "./redactingReporter";
import { scanBuffer } from "./scanArtifacts";

const PASSWORD = 'Demo"Pass-123';

describe("redacting reporter (QM-142, QM-143, QM-165, QM-167)", () => {
  let dir: string;
  const saved = process.env.E2E_DEMO_PASSWORD;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "qm-e2e-redact-"));
    process.env.E2E_DEMO_PASSWORD = PASSWORD;
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    process.env.E2E_DEMO_PASSWORD = saved;
  });

  it("replaces every secret, longest first, and leaves short values alone", () => {
    expect(redact(`Fill "${PASSWORD}"`, [PASSWORD])).toBe(`Fill "${REDACTED}"`);
    expect(redact("abc abc", ["abc"])).toBe("abc abc");
  });

  it("redacts fill step titles, errors, page snapshots and the error-context file", () => {
    const file = join(dir, "error-context.md");
    writeFileSync(file, `- textbox "Password": ${PASSWORD}\n`);
    const fill = { title: `Fill "${JSON.stringify(PASSWORD).slice(1, -1)}"`, steps: [], error: undefined };
    const result = {
      steps: [{ title: "Sign in", steps: [fill], error: undefined }],
      errors: [{ message: `got ${PASSWORD}`, errorContext: `textbox: ${PASSWORD}` }],
      error: undefined,
      attachments: [
        { name: "error-context", contentType: "text/markdown", path: file },
        { name: "screenshot", contentType: "image/png", path: join(dir, "missing.png") },
      ],
    };
    new RedactingReporter().onTestEnd({} as never, result as never);
    expect(JSON.stringify(result)).not.toContain("Pass-123");
    expect(fill.title).toBe(`Fill "${REDACTED}"`);
    expect(readFileSync(file, "utf8")).toBe(`- textbox "Password": ${REDACTED}\n`);
  });

  it("redacts step subtitles, where Playwright 1.66 puts a navigation's URL (QM-165)", () => {
    // A goto step is titled "Navigate" with the URL, a link token included, as its subtitle.
    const ended = { title: "Navigate", subtitle: `/verify-email?token=${PASSWORD}`, steps: [], error: undefined };
    const nested = { title: "Navigate", subtitle: `/verify-email?token=${PASSWORD}`, steps: [], error: undefined };
    const reporter = new RedactingReporter();
    reporter.onStepEnd({} as never, {} as never, ended as never);
    reporter.onTestEnd({} as never, { steps: [{ title: "Confirm", steps: [nested] }], errors: [], attachments: [] } as never);
    expect(ended.subtitle).toBe(`/verify-email?token=${REDACTED}`);
    expect(nested.subtitle).toBe(`/verify-email?token=${REDACTED}`);
  });
  it("redacts an error's causes, nested ones included (QM-167)", () => {
    const inner = { message: `inner ${PASSWORD}`, stack: `at ${PASSWORD}` };
    const middle = { message: `middle ${PASSWORD}`, cause: inner };
    const stepError = { message: "step", cause: { value: `value ${PASSWORD}` } };
    const step = { title: "Sign in", steps: [], error: stepError };
    const result = {
      steps: [step],
      errors: [{ message: "outer", cause: middle }],
      error: { message: "outer", cause: middle },
      attachments: [],
    };
    const ended = { title: "Click", steps: [], error: { message: "x", cause: { snippet: `snippet ${PASSWORD}` } } };
    const reporter = new RedactingReporter();
    reporter.onStepEnd({} as never, {} as never, ended as never);
    reporter.onTestEnd({} as never, result as never);
    expect(JSON.stringify(result)).not.toContain("Pass-123");
    expect(JSON.stringify(ended)).not.toContain("Pass-123");
    expect(inner.message).toBe(`inner ${REDACTED}`);
  });

  it("redacts inline text attachment bodies and leaves binary ones alone (QM-167)", () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, ...Buffer.from(PASSWORD)]);
    const result = {
      steps: [],
      errors: [],
      error: undefined,
      attachments: [
        { name: "note", contentType: "text/plain", body: Buffer.from(`typed ${PASSWORD}`) },
        { name: "data", contentType: "application/json", body: Buffer.from(JSON.stringify({ password: PASSWORD })) },
        { name: "image", contentType: "image/png", body: png },
      ],
    };
    new RedactingReporter().onTestEnd({} as never, result as never);
    expect(result.attachments[0]?.body.toString("utf8")).toBe(`typed ${REDACTED}`);
    expect(result.attachments[1]?.body.toString("utf8")).not.toContain("Pass-123");
    expect(result.attachments[2]?.body).toBe(png);
  });
});

// QM-181: placeholders, not real credentials.
const DB_URL = "postgresql://qm_owner:Db-p4ss%2Fword@ep-dev-181.example.neon.tech/qm_dev?sslmode=require";
const OTHER_URL = "postgresql://someone:hunter22@localhost/qm?host=remote";
/** What the artifact scan would say about a reporter object once it is serialized into report.json. */
const scanned = (value: unknown) => scanBuffer("report.json", Buffer.from(JSON.stringify(value)), []).map((f) => f.label);

describe("redacting reporter keeps database URLs out of the report (QM-181)", () => {
  const saved = { demo: process.env.E2E_DEMO_PASSWORD, url: process.env.E2E_DEV_DATABASE_URL };
  beforeEach(() => {
    process.env.E2E_DEMO_PASSWORD = PASSWORD;
    process.env.E2E_DEV_DATABASE_URL = DB_URL;
  });
  afterEach(() => {
    process.env.E2E_DEMO_PASSWORD = saved.demo;
    if (saved.url === undefined) delete process.env.E2E_DEV_DATABASE_URL;
    else process.env.E2E_DEV_DATABASE_URL = saved.url;
  });

  it("redacts any credentialed postgres URL by the scan's own rule, raw or URL-encoded", () => {
    expect(redact(`connect ${OTHER_URL} failed`, [])).not.toContain("hunter22");
    expect(redact(`connect ${OTHER_URL} failed`, [])).toContain("failed");
    expect(redact(`?next=${encodeURIComponent(OTHER_URL)}`, [])).not.toContain("hunter22");
    expect(redact("postgres://u:p@h/db", [])).not.toMatch(/postgres(?:ql)?:\/\/[^\s"'<>]+@/);
    expect(redact("no url here, a@b.c", [])).toBe("no url here, a@b.c");
  });

  it("redacts the dev database URL and its parts in every place, whatever the encoding", () => {
    const encoded = encodeURIComponent(DB_URL);
    const step = { title: `Run ${encoded}`, steps: [], error: { message: "x", cause: { message: `cause ${DB_URL}` } } };
    const result = {
      steps: [step],
      errors: [{ message: `PrismaClientInitializationError: ${OTHER_URL}`, cause: { stack: `at ${encoded}` } }],
      error: { message: "Authentication failed for qm_owner with Db-p4ss/word", cause: { value: OTHER_URL } },
      attachments: [{ name: "log", contentType: "text/plain", body: Buffer.from(`url=${DB_URL}`) }],
      stdout: [`child said ${DB_URL}\n`, Buffer.from(`and ${encoded}\n`)],
      stderr: [`error: ${OTHER_URL}\n`],
    };
    new RedactingReporter().onTestEnd({} as never, result as never);
    const json = JSON.stringify({ ...result, stdout: result.stdout.map(String), attachments: result.attachments.map((a) => String(a.body)) });
    expect(json).not.toContain("Db-p4ss");
    expect(json).not.toContain("hunter22");
    expect(json).not.toContain("ep-dev-181");
    expect(scanned(JSON.parse(json))).toEqual([]);
  });

  it("redacts the run's metadata, where Playwright puts the checked-out commit's message on CI", () => {
    const config = { metadata: { gitCommit: { subject: "fix: x", body: `Example: ${OTHER_URL} passed as local` }, ci: { commitHash: "abc" } } };
    const reporter = new RedactingReporter();
    reporter.onBegin(config as never, {} as never);
    expect(JSON.stringify(config)).not.toContain("hunter22");
    expect(config.metadata.ci.commitHash).toBe("abc");
    // A plugin may add metadata after onBegin; onEnd runs before the HTML reporter writes it.
    config.metadata.gitCommit.body = `again ${OTHER_URL}`;
    reporter.onEnd({} as never);
    expect(scanned(config)).toEqual([]);
  });

  it("redacts errors outside a test and annotation descriptions (QM-181 review)", () => {
    const error = { message: `worker crashed: ${OTHER_URL}`, cause: { stack: `at ${encodeURIComponent(OTHER_URL)}` } };
    const reporter = new RedactingReporter();
    reporter.onError(error as never);
    expect(scanned(error)).toEqual([]);
    const result = { steps: [], errors: [], attachments: [], annotations: [{ type: "issue", description: `see ${OTHER_URL}` }] };
    reporter.onTestEnd({} as never, result as never);
    expect(scanned(result)).toEqual([]);
  });

  it("still redacts a URL when a run secret is part of its scheme (QM-181 review)", () => {
    process.env.E2E_DEV_DATABASE_URL = "postgresql://postgres:Db-p4ss%2Fword@ep-dev-181.example.neon.tech/qm_dev";
    // Replacing the user first would turn the scheme into "[redacted]ql://", which neither rule matches.
    expect(redact(`x ${OTHER_URL}`, new RedactingReporter()["secrets"]())).not.toContain("hunter22");
  });

  it("leaves nothing the scan would match once serialized, across escaped control characters (QM-181 review)", () => {
    for (const text of ["postgresql://localhost/qm\nadmin@example.com", "postgresql://localhost/qm\tx@y", "postgres://h/d a@b"]) {
      expect(scanned({ text: redact(text, []) }), JSON.stringify(text)).toEqual([]);
    }
  });
});
