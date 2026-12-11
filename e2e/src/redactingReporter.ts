import { readFileSync, writeFileSync } from "node:fs";
import type { Reporter, TestCase, TestError, TestResult, TestStep } from "@playwright/test/reporter";
import { runId, runPassword } from "./env";
import { readRunSecrets } from "./runSecrets";

/**
 * QM-142 / QM-143: Playwright titles a fill step `Fill "<the value>"`, and a failed locator
 * assertion attaches a page snapshot (error-context.md) that reads back every field's value, so the
 * HTML report would hold every password the suite types (both found by the scan while building the
 * suite). A goto step's subtitle is its URL, so a confirmation link's token too (QM-165, found by
 * the scan on dev). Listed before the HTML reporter, this reporter replaces the suite's secrets in
 * step titles and subtitles, error texts (causes included) and text attachments, on disk or inline
 * (QM-167), as each step and test ends; the HTML
 * reporter builds its report from the same objects and files at the end of the run. That relies on
 * Playwright handing every reporter the same objects, so it is not the guarantee: the artifact
 * scan, which fails the run and blocks the upload if any secret is left, is.
 */
export const REDACTED = "[redacted]";

export function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) if (secret.length >= 6) out = out.split(secret).join(REDACTED);
  return out;
}

export default class RedactingReporter implements Reporter {
  private secrets(): string[] {
    const demo = process.env.E2E_DEMO_PASSWORD ?? "";
    const values = [demo, ...readRunSecrets().map((s) => s.value)];
    // The same run id the specs use (env.ts), so the same derived password.
    if (demo) values.push(runPassword(demo, runId));
    // JSON-escaped forms too: titles quote the value.
    return [...new Set(values.flatMap((v) => (v ? [v, JSON.stringify(v).slice(1, -1)] : [])))].sort((a, b) => b.length - a.length);
  }

  private redactError(error: TestError, secrets: string[]): void {
    for (const key of ["message", "stack", "snippet", "value"] as const) {
      const value = error[key];
      if (typeof value === "string") (error as Record<string, unknown>)[key] = redact(value, secrets);
    }
    // QM-167: an error's cause is a TestError too, and may have its own.
    if (error.cause) this.redactError(error.cause, secrets);
  }

  private redactStep(step: TestStep, secrets: string[]): void {
    const editable = step as { title: string; subtitle?: string };
    editable.title = redact(step.title, secrets);
    if (typeof step.subtitle === "string") editable.subtitle = redact(step.subtitle, secrets);
    if (step.error) this.redactError(step.error, secrets);
  }

  onStepEnd(_test: TestCase, _result: TestResult, step: TestStep): void {
    this.redactStep(step, this.secrets());
  }

  onTestEnd(_test: TestCase, result: TestResult): void {
    const secrets = this.secrets();
    const walk = (steps: TestStep[]) => {
      for (const step of steps) {
        this.redactStep(step, secrets);
        walk(step.steps);
      }
    };
    walk(result.steps);
    for (const error of result.errors) {
      this.redactError(error, secrets);
      // A failed locator assertion carries a page snapshot, which reads back every field's value.
      const withContext = error as TestError & { errorContext?: string };
      if (typeof withContext.errorContext === "string") withContext.errorContext = redact(withContext.errorContext, secrets);
    }
    if (result.error) this.redactError(result.error, secrets);
    // error-context.md holds that snapshot; the worker wrote it before the reporters saw the test.
    // QM-167: an attachment made with a body rather than a path carries its text inline.
    for (const attachment of result.attachments) {
      if (!/^text\/|json/.test(attachment.contentType)) continue;
      if (attachment.path) {
        const text = readFileSync(attachment.path, "utf8");
        const clean = redact(text, secrets);
        if (clean !== text) writeFileSync(attachment.path, clean, "utf8");
      } else if (attachment.body) {
        const text = attachment.body.toString("utf8");
        const clean = redact(text, secrets);
        if (clean !== text) (attachment as { body?: Buffer }).body = Buffer.from(clean, "utf8");
      }
    }
  }

  printsToStdio(): boolean {
    return false;
  }
}
