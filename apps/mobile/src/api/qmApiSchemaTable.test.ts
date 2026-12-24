import { afterEach, describe, expect, it, vi } from "vitest";
import { ContractError, createApiClient } from "./qmApi";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the schema table (QM-189)", () => {
  // Each parsing endpoint checks its schema against RESPONSE_SCHEMAS before sending, so one missing
  // from the table (whose screen-test fakes would go unchecked) fails here instead of a ContractError.
  it("lists the schema every parsing endpoint uses", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const sent: string[] = [];
    const fetch = async (path: string, init?: { method?: string }) => {
      sent.push(`${init?.method ?? "GET"} ${path}`);
      return json({});
    };
    const api = createApiClient({ authFetch: fetch, publicFetch: fetch });
    const parsing: Array<() => Promise<unknown>> = [
      () => api.queue.staffLocations(),
      () => api.queue.live("loc-1"),
      () => api.queue.my(),
      () => api.queue.join({ locationId: "loc-1", smsConsent: false, idempotencyKey: "key-12345678" }),
      () => api.queue.cancel("e1"),
      () => api.queue.walkIn({ locationId: "loc-1", patientName: "Asha", smsConsent: false }),
      () => api.queue.callNext("loc-1"),
      () => api.queue.setStatus("e1", { status: "COMPLETED" }),
      () => api.queue.day("close-day", "loc-1"),
      () => api.queue.day("reopen", "loc-1"),
      () => api.locations.save(undefined, { name: "Clinic" }),
      () => api.locations.save("loc-1", { name: "Clinic" }),
      () => api.operators.list("loc-1"),
      () => api.operators.invite({ locationId: "loc-1", name: "Operator", email: "op@example.test" }),
      () => api.insights("?range=7d"),
      () => api.me.get(),
      () => api.me.update({ phone: "+919876543210" }),
      () => api.queue.startWalkInCode("e1"),
      () => api.queue.checkWalkInCode("e1", { code: "123456" }),
      () => api.queue.turnOffWalkInAlerts("e1"),
      () => api.me.startPhoneVerification({ phone: "+919876543210" }),
      () => api.me.checkPhoneVerification({ code: "123456" }),
      () => api.auth.login({ email: "a@example.test", password: "secret" }),
    ];
    for (const send of parsing) await expect(send()).rejects.toBeInstanceOf(ContractError);
    expect(sent).toHaveLength(parsing.length);
    // A contract failure is logged, not only shown as a connection error.
    expect(warn).toHaveBeenCalledTimes(parsing.length);
  });

  it("sends the auth screens' requests and reads their refusals", async () => {
    const sent: Array<{ path: string; method?: string; body?: unknown }> = [];
    const fetch = async (path: string, init?: { method?: string; body?: unknown }) => {
      sent.push({ path, method: init?.method, body: init?.body });
      return json({ error: { code: "X", message: "no" } }, 400);
    };
    const api = createApiClient({ authFetch: fetch, publicFetch: fetch });
    expect(
      await api.auth.register({ name: "Asha", email: "a@example.test", password: "pw-123456", role: "USER" } as Parameters<
        typeof api.auth.register
      >[0]),
    ).toEqual({ ok: false, status: 400, code: "X", message: "no" });
    await api.auth.verifyEmail({ token: "t", password: "p" });
    await api.auth.forgotPassword({ email: "a@example.test" });
    await api.auth.resendVerification({ email: "a@example.test", password: "p" });
    expect(await api.auth.login({ email: "a@example.test", password: "p" })).toMatchObject({ ok: false, code: "X" });
    expect(sent.map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST /auth/register",
      "POST /auth/verify-email",
      "POST /auth/forgot-password",
      "POST /auth/resend-verification",
      "POST /auth/login",
    ]);
    expect(JSON.parse(sent[1]?.body as string)).toEqual({ token: "t", password: "p" });
  });
});
