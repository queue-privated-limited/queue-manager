import { beforeEach, describe, expect, it, vi } from "vitest";
import { hashToken } from "@/lib/auth/password";
import * as resendModule from "@/lib/email/resend";
import * as prismaModule from "@/lib/prisma";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { POST } from "./route";

const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(user: { id: string; name: string; email: string; deletedAt: Date | null; pendingInviteAt?: Date | null } | null) {
  const create = vi.fn(async (_args: { data: { tokenHash: string } }) => ({}));
  const db = {
    $queryRaw: vi.fn(async () => []),
    user: { findUnique: vi.fn(async () => user && { pendingInviteAt: null, ...user }) },
    passwordResetToken: { create },
    $transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(db)),
  };
  vi.spyOn(prismaModule, "getPrisma").mockReturnValue(db as never);
  const send = vi.spyOn(resendModule, "sendEmail").mockResolvedValue({ ok: true, id: "email_1" });
  return { create, send };
}

const forgot = (email: string) =>
  POST(
    new Request("http://localhost/api/v1/auth/forgot-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.5" },
      body: JSON.stringify({ email }),
    }),
  );

// QM-56: a reset request actually emails the one-time link.
describe("POST /api/v1/auth/forgot-password", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetRateLimiterForTests();
    process.env.WEB_APP_URL = "https://app.example.com";
  });

  // QM-104: a link from here would keep an unaccepted invite from lapsing, and anyone can ask.
  it("issues no link and sends nothing for an invite nobody accepted, with the same generic answer", async () => {
    const invited = setup({ id: "u_2", name: "Desk", email: "desk@clinic.example", deletedAt: null, pendingInviteAt: new Date() });
    const res = await forgot("desk@clinic.example");
    await flush();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(invited.create).not.toHaveBeenCalled();
    expect(invited.send).not.toHaveBeenCalled();

    setup(null);
    expect(await (await forgot("nobody@example.com")).json()).toEqual(body);
  });

  it("emails a link whose token matches the stored hash", async () => {
    const { create, send } = setup({ id: "u_1", name: "Rohit", email: "rohit@example.com", deletedAt: null });
    const res = await forgot("Rohit@Example.com");
    await flush();

    expect(res.status).toBe(200);
    expect(send).toHaveBeenCalledTimes(1);
    const message = send.mock.calls[0]![0];
    expect(message.to).toBe("rohit@example.com");
    const token = /reset-password\?token=([a-f0-9]+)/.exec(message.text)?.[1];
    expect(token).toBeDefined();
    expect(create.mock.calls[0]![0].data.tokenHash).toBe(hashToken(token!));
    // The token never comes back in the HTTP response.
    expect(JSON.stringify(await res.json())).not.toContain(token);
  });

  it("sends nothing for unknown or deleted accounts, with the same response", async () => {
    for (const user of [null, { id: "u_2", name: "Gone", email: "gone@example.com", deletedAt: new Date() }]) {
      vi.restoreAllMocks();
      const { send } = setup(user);
      const res = await forgot("gone@example.com");
      await flush();
      expect(res.status).toBe(200);
      expect(send).not.toHaveBeenCalled();
    }
  });

  it("sends nothing and logs EMAIL_NOT_CONFIGURED when WEB_APP_URL isn't set", async () => {
    delete process.env.WEB_APP_URL;
    const { send } = setup({ id: "u_1", name: "Rohit", email: "rohit@example.com", deletedAt: null });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const res = await forgot("rohit@example.com");
    await flush();
    expect(res.status).toBe(200);
    expect(send).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("EMAIL_NOT_CONFIGURED"));
  });

  it("still answers 200 when the email can't be sent", async () => {
    const { send } = setup({ id: "u_1", name: "Rohit", email: "rohit@example.com", deletedAt: null });
    send.mockResolvedValue({ ok: false, error: "EMAIL_NOT_CONFIGURED" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const res = await forgot("rohit@example.com");
    await flush();
    expect(res.status).toBe(200);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("EMAIL_NOT_CONFIGURED"));
    // The warning never includes the token or the address.
    expect(String(warn.mock.calls[0]![0])).not.toMatch(/token=|rohit@/);
  });

  // QM-67: an unused invite account can be deleted at any moment.
  it("answers the same 200 and sends nothing when the account is deleted before the link is stored", async () => {
    const gone = Object.assign(new Error("foreign key"), { code: "P2003" });
    const create = vi.fn().mockRejectedValue(gone);
    const tx = {
      $queryRaw: vi.fn(async () => []),
      user: { findUnique: vi.fn(async () => null) },
      passwordResetToken: { create },
    };
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      user: { findUnique: vi.fn(async () => ({ id: "u_1", name: "Rohit", email: "rohit@example.com", deletedAt: null, pendingInviteAt: null })) },
      passwordResetToken: { create },
      $transaction: vi.fn(async (work: (t: typeof tx) => Promise<unknown>) => work(tx)),
    } as never);
    const send = vi.spyOn(resendModule, "sendEmail").mockResolvedValue({ ok: true, id: "email_1" });

    const res = await forgot("rohit@example.com");
    await flush();
    expect(res.status).toBe(200);
    expect(create).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});
