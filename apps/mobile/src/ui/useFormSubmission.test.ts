import { describe, expect, it, vi } from "vitest";
import { LoginRequestSchema } from "@qm/shared";
import type { ApiResult } from "../api/qmApi";
import { checkWith, runSubmission, type FormErrors, type Submission, type SubmissionState } from "./useFormSubmission";

type Key = "email" | "_form";

/** The hook's state as plain values: what a submit set, in order. */
function recorder() {
  const log: string[] = [];
  let errors: FormErrors<Key> = { email: "stale" };
  let failures = 0;
  const state: SubmissionState<Key> = {
    inFlight: { current: false },
    setErrors: (next) => {
      errors = next;
      log.push(`errors ${JSON.stringify(next)}`);
    },
    setSubmitting: (on) => log.push(`submitting ${on}`),
    countFailure: () => {
      failures += 1;
      log.push("failure");
    },
  };
  return { state, log, errors: () => errors, failures: () => failures };
}

function submission(overrides: Partial<Submission<{ email: string }, string, Key>> = {}): Submission<{ email: string }, string, Key> {
  return {
    check: () => ({ ok: true, input: { email: "a@example.test" } }),
    send: async () => ({ ok: true, status: 200, data: "done" }),
    succeeded: () => undefined,
    refused: (res) => ({ _form: `refused ${res.status} ${res.code}` }),
    offline: () => ({ _form: "offline" }),
    ...overrides,
  };
}

describe("runSubmission", () => {
  it("shows the client check's errors and counts a failure, sending nothing", async () => {
    const r = recorder();
    const send = vi.fn();
    await runSubmission(r.state, submission({ check: () => ({ ok: false, errors: { email: "Enter an email." } }), send }));
    expect(send).not.toHaveBeenCalled();
    expect(r.log).toEqual(["errors {}", 'errors {"email":"Enter an email."}', "failure"]);
  });

  it("clears the last errors, sends the checked input while submitting, and hands over the answer", async () => {
    const r = recorder();
    const send = vi.fn(async () => ({ ok: true, status: 202, data: "body" }) as const);
    const succeeded = vi.fn();
    await runSubmission(r.state, submission({ send, succeeded }));
    expect(send).toHaveBeenCalledWith({ email: "a@example.test" });
    expect(succeeded).toHaveBeenCalledWith({ ok: true, status: 202, data: "body" }, { email: "a@example.test" });
    expect(r.log).toEqual(["errors {}", "submitting true", "submitting false"]);
    expect(r.failures()).toBe(0);
  });

  it("shows the errors a refusal maps to, with its status and code", async () => {
    const r = recorder();
    const refusal: ApiResult<string> = { ok: false, status: 409, code: "EMAIL_EXISTS", message: "" };
    await runSubmission(r.state, submission({ send: async () => refusal }));
    expect(r.errors()).toEqual({ _form: "refused 409 EMAIL_EXISTS" });
    expect(r.failures()).toBe(1);
  });

  it("leaves the errors clear and the count alone when a handler shows the answer itself", async () => {
    const r = recorder();
    await runSubmission(r.state, submission({ send: async () => ({ ok: false, status: 403, code: "X", message: "" }), refused: () => undefined }));
    expect(r.errors()).toEqual({});
    expect(r.failures()).toBe(0);
  });

  it("counts an answer shown elsewhere when the handler returns no errors", async () => {
    const r = recorder();
    await runSubmission(r.state, submission({ succeeded: () => ({}) }));
    expect(r.errors()).toEqual({});
    expect(r.failures()).toBe(1);
  });

  it("reports a lost connection, or a throw while handling the answer, as offline", async () => {
    const lost = recorder();
    await runSubmission(lost.state, submission({ send: () => Promise.reject(new TypeError("Network request failed")) }));
    expect(lost.errors()).toEqual({ _form: "offline" });
    expect(lost.log.at(-1)).toBe("submitting false");

    const thrown = recorder();
    await runSubmission(
      thrown.state,
      submission({
        succeeded: async () => {
          throw new Error("storage failed");
        },
      }),
    );
    expect(thrown.errors()).toEqual({ _form: "offline" });
    expect(thrown.failures()).toBe(1);
  });

  it("ignores a second submit while the first is in flight, and allows one after", async () => {
    const r = recorder();
    let answer: (res: ApiResult<string>) => void = () => undefined;
    const send = vi.fn(() => new Promise<ApiResult<string>>((resolve) => (answer = resolve)));
    const first = runSubmission(r.state, submission({ send }));
    expect(r.state.inFlight.current).toBe(true);
    await runSubmission(r.state, submission({ send }));
    expect(send).toHaveBeenCalledTimes(1);

    answer({ ok: true, status: 200, data: "done" });
    await first;
    expect(r.state.inFlight.current).toBe(false);
    answer = () => undefined;
    const second = runSubmission(r.state, submission({ send }));
    answer({ ok: true, status: 200, data: "again" });
    await second;
    expect(send).toHaveBeenCalledTimes(2);
    expect(r.log.filter((line) => line === "submitting true")).toHaveLength(2);
  });
});

describe("checkWith", () => {
  it("gives the shared schema's parsed input", () => {
    expect(checkWith(LoginRequestSchema, { email: "a@example.test", password: "secret" }, () => ({}))).toEqual({
      ok: true,
      input: { email: "a@example.test", password: "secret" },
    });
  });

  it("maps a refusal to app copy from the first message per field and every issue", () => {
    const invalid = vi.fn((byField: Record<string, string>) => (byField.email ? { email: "Enter the email you signed up with." } : {}));
    const checked = checkWith(LoginRequestSchema, { email: "not-an-email", password: "" }, invalid);
    expect(checked).toEqual({ ok: false, errors: { email: "Enter the email you signed up with." } });
    const [byField, issues] = invalid.mock.calls[0] as unknown as [Record<string, string>, ReadonlyArray<{ path: PropertyKey[] }>];
    expect(Object.keys(byField).sort()).toEqual(["email", "password"]);
    expect(issues.map((issue) => issue.path[0])).toEqual(expect.arrayContaining(["email", "password"]));
  });
});
