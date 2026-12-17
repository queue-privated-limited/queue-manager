import { readFileSync, writeFileSync } from "node:fs";
import type { FullConfig, FullResult, Reporter, Suite, TestCase, TestError, TestResult, TestStep } from "@playwright/test/reporter";
import { runId, runPassword } from "./env";
import { readRunSecrets } from "./runSecrets";
import { databaseUrlPatterns, databaseUrlSecrets } from "./scanArtifacts";

/**
 * QM-142 / QM-143: Playwright titles a fill step `Fill "<the value>"`, and a failed locator
 * assertion attaches a page snapshot (error-context.md) that reads back every field's value, so the
 * HTML report would hold every password the suite types (both found by the scan while building the
 * suite). A goto step's subtitle is its URL, so a confirmation link's token too (QM-165, found by
 * the scan on dev). Listed before the HTML reporter, this reporter replaces the suite's secrets in
 * step titles and subtitles, error texts (causes included) and text attachments, on disk or inline
 * (QM-167), as each step and test ends, and any credentialed database URL there, in a test's stdout
 * and stderr and in the run's metadata (QM-181); the HTML
 * reporter builds its report from the same objects and files at the end of the run. That relies on
 * Playwright handing every reporter the same objects, so it is not the guarantee: the artifact
 * scan, which fails the run and blocks the upload if any secret is left, is.
 */
export const REDACTED = "[redacted]";

/**
 * QM-181: a credentialed postgres URL, whatever its value: the scan's own rules (scanArtifacts.ts)
 * extended to the URL's end, so its host and database go too. Exact values alone miss a URL that
 * isn't one of the run's secrets or is in another encoding; one in a commit message failed a run.
 *
 * The scan reads the serialized report, where a newline or tab is an escape (`\n`) and no longer
 * ends a match, so here a match ends only at what ends it in every form: a space, a quote, `<`, `>`.
 */
const URL_STOP = ` "'<>`;
const DATABASE_URLS = databaseUrlPatterns(URL_STOP).map(({ pattern }) => new RegExp(`${pattern.source}[^${URL_STOP}]*`, `${pattern.flags}g`));

const redactUrls = (text: string) => DATABASE_URLS.reduce((out, pattern) => out.replace(pattern, `${REDACTED} (a database URL)`), text);

export function redact(text: string, secrets: string[]): string {
  // URLs first: a secret inside the scheme ("postgres") would otherwise hide the URL from the
  // pattern. Then again, in case replacing a secret joined text into a new match.
  let out = redactUrls(text);
  for (const secret of secrets) if (secret.length >= 6) out = out.split(secret).join(REDACTED);
  return redactUrls(out);
}

export default class RedactingReporter implements Reporter {
  private config: FullConfig | undefined;

  private secrets(): string[] {
    const demo = process.env.E2E_DEMO_PASSWORD ?? "";
    const values = [demo, ...readRunSecrets().map((s) => s.value)];
    // The same run id the specs use (env.ts), so the same derived password.
    if (demo) values.push(runPassword(demo, runId));
    // QM-181: the dev database URL and its host, user and password, as the scan checks them.
    const database = databaseUrlSecrets(process.env.E2E_DEV_DATABASE_URL).map((s) => s.value);
    // JSON-escaped forms too: titles quote the value. URL-encoded ones for a URL in a URL.
    const forms = (v: string) => [v, JSON.stringify(v).slice(1, -1), encodeURIComponent(v)];
    return [...new Set([...values, ...database].flatMap((v) => (v ? forms(v) : [])))].sort((a, b) => b.length - a.length);
  }

  /** Replaces secrets in every string inside `value`, in place (the run's metadata). */
  private redactDeep(value: unknown, secrets: string[]): void {
    if (value === null || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      const item = record[key];
      if (typeof item === "string") record[key] = redact(item, secrets);
      else this.redactDeep(item, secrets);
    }
  }

  /**
   * QM-181: on CI Playwright puts the checked-out commit's message in the metadata, which the HTML
   * report holds; the config turns that off (captureGitInfo), and this catches anything else. A
   * plugin may add metadata after onBegin, so onEnd (before the HTML reporter's) does it again.
   */
  onBegin(config: FullConfig, _suite: Suite): void {
    this.config = config;
    this.redactDeep(config.metadata, this.secrets());
  }

  onEnd(_result: FullResult): void {
    if (this.config) this.redactDeep(this.config.metadata, this.secrets());
  }

  /** An error outside a test (a worker, global setup or teardown): the HTML report lists it too. */
  onError(error: TestError): void {
    this.redactError(error, this.secrets());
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
    // QM-181: annotations' descriptions, which the HTML report shows.
    for (const annotation of result.annotations ?? []) {
      if (typeof annotation.description === "string") annotation.description = redact(annotation.description, secrets);
    }
    // QM-181: what the test printed; the HTML report shows it as the test's stdout and stderr.
    for (const output of [result.stdout, result.stderr]) {
      for (const [i, chunk] of (output ?? []).entries()) {
        const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
        const clean = redact(text, secrets);
        if (clean !== text) output[i] = typeof chunk === "string" ? clean : Buffer.from(clean, "utf8");
      }
    }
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
