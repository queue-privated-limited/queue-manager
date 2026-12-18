import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { PATCH as alertsPatch } from "./[id]/alerts/route";

/**
 * QM-75: a visitor turns SMS alerts on or off for one of their own active tickets. The routes run
 * against an in-memory stand-in for the few queries they make; `ticket-alerts.db.test.ts` runs the
 * same change against Postgres and shows the dispatcher then stops texting.
 */

type Row = { id: string; userId: string | null; locationId: string; status: string; smsConsent: boolean };

const PHONE = "+919876543210";
let rows: Map<string, Row>;
let phones: Map<string, string | null>;
/** QM-223: the accounts whose phone is verified (QM-214). */
let verified: Set<string>;
let audits: Array<Record<string, unknown>>;

function fakeDb() {
  const db = {
    queueEntry: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const row = rows.get(where.id);
        return row ? { ...row } : null;
      }),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string; userId?: string; status?: { in: string[] }; smsConsent?: boolean };
          data: Partial<Row>;
        }) => {
          const row = rows.get(where.id);
          const matches =
            row !== undefined &&
            (where.userId === undefined || row.userId === where.userId) &&
            (where.status === undefined || where.status.in.includes(row.status)) &&
            (where.smsConsent === undefined || row.smsConsent === where.smsConsent);
          if (!matches) return { count: 0 };
          Object.assign(row, data);
          return { count: 1 };
        },
      ),
    },
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        phones.has(where.id)
          ? {
              id: where.id,
              phone: phones.get(where.id) ?? null,
              phoneVerifiedAt: verified.has(where.id) ? new Date("2026-12-18T09:00:00.000Z") : null,
            }
          : null,
      ),
    },
    auditLog: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        audits.push(data);
        return data;
      }),
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
  };
  return db;
}

async function patch(entryId: string, body: unknown, { sub = "u_rohit", role = "USER" } = {}) {
  const { token } = await signAccessToken({
    sub,
    email: `${sub}@example.com`,
    role: role as "USER",
    ...(role === "USER" ? {} : { organizationId: "org_1" }),
  });
  return alertsPatch(
    new Request(`http://localhost/api/v1/queue/${entryId}/alerts`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: entryId }) },
  );
}

function addTicket(row: Partial<Row> & { id: string }) {
  rows.set(row.id, { userId: "u_rohit", locationId: "loc_1", status: "WAITING", smsConsent: false, ...row });
}

function production(credentials: boolean) {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("JWT_SECRET", "qm75-test-secret-at-least-32-characters!");
  vi.stubEnv("TWILIO_ACCOUNT_SID", credentials ? "AC123" : "");
  vi.stubEnv("TWILIO_API_KEY_SID", credentials ? "SK123" : "");
  vi.stubEnv("TWILIO_API_KEY_SECRET", credentials ? "key-secret" : "");
  vi.stubEnv("TWILIO_SMS_FROM", credentials ? "+15550001111" : "");
}

describe("PATCH /queue/:id/alerts (QM-75)", () => {
  beforeEach(() => {
    resetRateLimiterForTests();
    rows = new Map();
    phones = new Map([
      ["u_rohit", PHONE],
      ["u_meera", "+919811111111"],
    ]);
    verified = new Set(["u_rohit", "u_meera"]);
    audits = [];
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(fakeDb() as never);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("turns alerts off and back on for the visitor's own ticket, and audits each change without the phone", async () => {
    addTicket({ id: "qe_1", smsConsent: true });

    const off = await patch("qe_1", { smsConsent: false });
    expect(off.status).toBe(200);
    expect(await off.json()).toEqual({ entry: { id: "qe_1", smsConsent: false } });
    expect(rows.get("qe_1")?.smsConsent).toBe(false);

    const on = await patch("qe_1", { smsConsent: true });
    expect(on.status).toBe(200);
    expect(await on.json()).toEqual({ entry: { id: "qe_1", smsConsent: true } });
    expect(rows.get("qe_1")?.smsConsent).toBe(true);

    expect(audits).toEqual([
      expect.objectContaining({
        actorId: "u_rohit",
        action: "QUEUE_ALERTS_CONSENT_CHANGED",
        entityType: "QueueEntry",
        entityId: "qe_1",
        metadata: { locationId: "loc_1", channels: ["SMS", "WHATSAPP"], smsConsent: false },
      }),
      expect.objectContaining({ metadata: { locationId: "loc_1", channels: ["SMS", "WHATSAPP"], smsConsent: true } }),
    ]);
    expect(JSON.stringify(audits)).not.toContain("9876543210");
  });

  it("answers another visitor's ticket and a walk-in exactly like an unknown id, and changes nothing", async () => {
    addTicket({ id: "qe_meera", userId: "u_meera", smsConsent: true });
    addTicket({ id: "qe_walkin", userId: null, smsConsent: true });

    const unknown = await patch("qe_nope", { smsConsent: false });
    const unknownBody = await unknown.json();
    expect(unknown.status).toBe(404);
    expect(unknownBody).toEqual({ error: { code: "ENTRY_NOT_FOUND", message: "Queue entry not found" } });

    for (const id of ["qe_meera", "qe_walkin"]) {
      for (const smsConsent of [false, true]) {
        const res = await patch(id, { smsConsent });
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual(unknownBody);
      }
    }
    expect(rows.get("qe_meera")?.smsConsent).toBe(true);
    expect(rows.get("qe_walkin")?.smsConsent).toBe(true);
    expect(audits).toEqual([]);
  });

  it("is for visitors only: staff can't change a visitor's consent", async () => {
    addTicket({ id: "qe_1", smsConsent: true });
    for (const role of ["OPERATOR", "SERVICE_PROVIDER"]) {
      const res = await patch("qe_1", { smsConsent: false }, { sub: "u_staff", role });
      expect(res.status).toBe(403);
    }
    expect(rows.get("qe_1")?.smsConsent).toBe(true);
  });

  it.each(["IN_PROGRESS", "WAITING", "NOTIFIED"])("changes a %s ticket", async (status) => {
    addTicket({ id: "qe_1", status, smsConsent: true });
    expect((await patch("qe_1", { smsConsent: false })).status).toBe(200);
    expect(rows.get("qe_1")?.smsConsent).toBe(false);
  });

  it.each(["COMPLETED", "CANCELLED", "NO_SHOW", "EXPIRED"])("refuses a %s ticket, which no longer alerts", async (status) => {
    addTicket({ id: "qe_1", status, smsConsent: false });
    for (const smsConsent of [true, false]) {
      const res = await patch("qe_1", { smsConsent });
      expect(res.status).toBe(409);
      expect((await res.json()).error.code).toBe("ENTRY_NOT_ACTIVE");
    }
    expect(rows.get("qe_1")?.smsConsent).toBe(false);
    expect(audits).toEqual([]);
  });

  it("refuses to turn alerts on while SMS isn't configured", async () => {
    production(false);
    addTicket({ id: "qe_1", smsConsent: false });
    const res = await patch("qe_1", { smsConsent: true });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("SMS_NOT_CONFIGURED");
    expect(rows.get("qe_1")?.smsConsent).toBe(false);
    expect(audits).toEqual([]);
  });

  it("turns alerts off whether or not SMS is configured", async () => {
    for (const credentials of [false, true]) {
      production(credentials);
      addTicket({ id: `qe_${credentials}`, smsConsent: true });
      const res = await patch(`qe_${credentials}`, { smsConsent: false });
      expect(res.status).toBe(200);
      expect(rows.get(`qe_${credentials}`)?.smsConsent).toBe(false);
    }
  });

  it("turns alerts on once SMS is configured", async () => {
    production(true);
    addTicket({ id: "qe_1", smsConsent: false });
    expect((await patch("qe_1", { smsConsent: true })).status).toBe(200);
    expect(rows.get("qe_1")?.smsConsent).toBe(true);
  });

  it.each([
    ["no phone", null],
    ["a phone that isn't valid", "12345"],
  ])("refuses to turn alerts on with %s on the profile, and points to Profile; off still works", async (_case, phone) => {
    phones.set("u_rohit", phone);
    addTicket({ id: "qe_1", smsConsent: false });
    const on = await patch("qe_1", { smsConsent: true });
    expect(on.status).toBe(409);
    const { error } = await on.json();
    expect(error.code).toBe("PHONE_INVALID");
    expect(error.message).toMatch(/Profile/);
    expect(rows.get("qe_1")?.smsConsent).toBe(false);

    rows.get("qe_1")!.smsConsent = true;
    expect((await patch("qe_1", { smsConsent: false })).status).toBe(200);
    expect(rows.get("qe_1")?.smsConsent).toBe(false);
  });

  // QM-223, ADR-008 decision 4: alerts go only to a verified phone, so turning them on needs one.
  it("refuses to turn alerts on while the profile phone isn't verified, and points to Profile", async () => {
    production(true);
    verified.delete("u_rohit");
    addTicket({ id: "qe_1", smsConsent: false });
    const on = await patch("qe_1", { smsConsent: true });
    expect(on.status).toBe(409);
    const { error } = await on.json();
    expect(error.code).toBe("PHONE_NOT_VERIFIED");
    expect(error.message).toMatch(/Verify your phone on the Profile tab/);
    expect(rows.get("qe_1")?.smsConsent).toBe(false);
    expect(audits).toEqual([]);
  });

  it("turns alerts on once the profile phone is verified", async () => {
    production(true);
    addTicket({ id: "qe_1", smsConsent: false });
    const on = await patch("qe_1", { smsConsent: true });
    expect(on.status).toBe(200);
    expect(await on.json()).toEqual({ entry: { id: "qe_1", smsConsent: true } });
    expect(rows.get("qe_1")?.smsConsent).toBe(true);
  });

  it("always turns alerts off, verified phone or not", async () => {
    production(true);
    verified.delete("u_rohit");
    addTicket({ id: "qe_1", smsConsent: true });
    const off = await patch("qe_1", { smsConsent: false });
    expect(off.status).toBe(200);
    expect(await off.json()).toEqual({ entry: { id: "qe_1", smsConsent: false } });
    expect(rows.get("qe_1")?.smsConsent).toBe(false);
  });

  it("answers SMS_NOT_CONFIGURED before checking the phone (QM-212)", async () => {
    production(false);
    verified.delete("u_rohit");
    addTicket({ id: "qe_1", smsConsent: false });
    const on = await patch("qe_1", { smsConsent: true });
    expect(on.status).toBe(409);
    expect((await on.json()).error.code).toBe("SMS_NOT_CONFIGURED");
  });

  it("is idempotent: asking for what is stored answers the same and audits nothing more", async () => {
    addTicket({ id: "qe_1", smsConsent: true });
    const first = await patch("qe_1", { smsConsent: false });
    const second = await patch("qe_1", { smsConsent: false });
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(await second.json()).toEqual(await first.json());
    expect(rows.get("qe_1")?.smsConsent).toBe(false);
    expect(audits).toHaveLength(1);
  });

  it("answers the stored consent for a repeat of 'on', even while turning on would be refused", async () => {
    production(false);
    addTicket({ id: "qe_1", smsConsent: true });
    const res = await patch("qe_1", { smsConsent: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ entry: { id: "qe_1", smsConsent: true } });
    expect(audits).toEqual([]);
  });

  it("refuses, and changes nothing, when the ticket ends between the lookup and the write", async () => {
    addTicket({ id: "qe_1", smsConsent: true });
    const db = vi.mocked(prismaModule.getPrisma)() as unknown as ReturnType<typeof fakeDb>;
    const claim = db.queueEntry.updateMany.getMockImplementation()!;
    db.queueEntry.updateMany.mockImplementationOnce(async (args) => {
      rows.get("qe_1")!.status = "COMPLETED";
      return claim(args);
    });
    const res = await patch("qe_1", { smsConsent: false });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("ENTRY_NOT_ACTIVE");
    expect(rows.get("qe_1")?.smsConsent).toBe(true);
    expect(audits).toEqual([]);
  });

  it("refuses a body that isn't a boolean consent", async () => {
    addTicket({ id: "qe_1", smsConsent: true });
    for (const body of [{}, { smsConsent: "false" }]) {
      const res = await patch("qe_1", body);
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe("VALIDATION_ERROR");
    }
    expect(rows.get("qe_1")?.smsConsent).toBe(true);
  });

  it("rate-limits each visitor", async () => {
    addTicket({ id: "qe_1", smsConsent: true });
    addTicket({ id: "qe_meera", userId: "u_meera", smsConsent: true });
    for (let i = 0; i < 20; i += 1) {
      expect((await patch("qe_1", { smsConsent: i % 2 === 0 })).status).toBe(200);
    }
    const limited = await patch("qe_1", { smsConsent: false });
    expect(limited.status).toBe(429);
    expect((await limited.json()).error.code).toBe("RATE_LIMITED");
    // Another visitor has a limit of their own.
    expect((await patch("qe_meera", { smsConsent: false }, { sub: "u_meera" })).status).toBe(200);
  });
});
