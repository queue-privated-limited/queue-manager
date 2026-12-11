import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import RedactingReporter, { REDACTED, redact } from "./redactingReporter";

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
