import { beforeEach, describe, expect, it, vi } from "vitest";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { publishQueueUpdate } from "@/lib/queue/events";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { POST } from "./walk-in/route";

vi.mock("@/lib/queue/access", () => ({
  verifyLocationStaffAccess: vi.fn(async () => ({
    ok: true,
    location: { id: "loc_1", name: "Andheri West OPD", timezone: "Asia/Kolkata" },
  })),
}));
vi.mock("@/lib/queue/expire", () => ({ expireStaleEntries: vi.fn(async () => ({ expired: 0 })) }));
vi.mock("@/lib/notifications/dispatcher", () => ({ dispatchTurnApproachingNotifications: vi.fn(async () => undefined) }));
vi.mock("@/lib/queue/events", () => ({ publishQueueUpdate: vi.fn() }));

type Row = Record<string, unknown> & { id: string; tokenNumber: number; phoneNumber: string; idempotencyKey: string | null };

/** A tiny stateful stand-in for the queue table, so a retry really sees the first request's row. */
function fakeDb(seed: Array<Partial<Row>> = []) {
  const rows: Row[] = seed.map((r, i) => ({
    id: `seed_${i}`,
    tokenNumber: i + 1,
    phoneNumber: "",
    idempotencyKey: null,
    status: "WAITING",
    ...r,
  })) as Row[];
  const tx = {
    $queryRaw: vi.fn(async () => [{ id: "loc_1", name: "Andheri West OPD", timezone: "Asia/Kolkata", isQueueOpen: true, closedOn: null, deletedAt: null }]),
    queueEntry: {
      findUnique: vi.fn(async ({ where }: { where: { idempotencyKey: string } }) =>
        rows.find((r) => r.idempotencyKey === where.idempotencyKey) ?? null,
      ),
      findFirst: vi.fn(async ({ where }: { where: { phoneNumber?: string } }) =>
        rows.find((r) => where.phoneNumber !== undefined && r.phoneNumber === where.phoneNumber) ?? null,
      ),
      aggregate: vi.fn(async () => ({ _max: { tokenNumber: rows.length ? Math.max(...rows.map((r) => r.tokenNumber)) : null } })),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `qe_${rows.length + 1}`, createdAt: new Date(), notifiedAt: null, ...data } as unknown as Row;
        rows.push(row);
        return row;
      }),
      count: vi.fn(async () => 0),
    },
    auditLog: { create: vi.fn(async () => ({})) },
  };
  vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  } as never);
  return { rows, tx };
}

async function walkIn(body: Record<string, unknown>, staff = "op_1") {
  const { token } = await signAccessToken({ sub: staff, email: "desk@example.com", role: "OPERATOR" });
  return POST(
    new Request("http://localhost/api/v1/queue/walk-in", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ locationId: "loc_1", patientName: "Meera", ...body }),
    }),
  );
}

// QM-65: walk-in intake is safe to retry, works without a phone, and flags a reused phone.
describe("POST /queue/walk-in", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimiterForTests();
  });

  it("returns the same token when a timed-out submission is retried", async () => {
    const { rows } = fakeDb();
    const first = await walkIn({ phoneNumber: "9876543210", idempotencyKey: "intake-abc-123" });
    const retry = await walkIn({ phoneNumber: "9876543210", idempotencyKey: "intake-abc-123" });
    expect(first.status).toBe(201);
    expect(retry.status).toBe(200);
    const [a, b] = [(await first.json()).entry, (await retry.json()).entry];
    expect(b.tokenNumber).toBe(a.tokenNumber);
    expect(b.id).toBe(a.id);
    expect(rows).toHaveLength(1);
    // The retry changed nothing, so nothing is published again.
    expect(publishQueueUpdate).toHaveBeenCalledTimes(1);
  });

  it("refuses a reused key for a different patient instead of returning their token", async () => {
    const { rows } = fakeDb();
    await walkIn({ idempotencyKey: "intake-reused-1" });
    const other = await walkIn({ idempotencyKey: "intake-reused-1", patientName: "Someone Else" });
    expect(other.status).toBe(409);
    expect((await other.json()).error.code).toBe("IDEMPOTENCY_KEY_CONFLICT");
    expect(rows).toHaveLength(1);
  });

  it("scopes keys to the staff member, so two desks never share a token", async () => {
    const { rows } = fakeDb();
    const a = await walkIn({ idempotencyKey: "intake-same-key" }, "op_1");
    const b = await walkIn({ idempotencyKey: "intake-same-key" }, "op_2");
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(rows.map((r) => r.idempotencyKey)).toEqual(["walkin:op_1:intake-same-key", "walkin:op_2:intake-same-key"]);
  });

  it("keeps older desks (no key) working with a shared phone", async () => {
    fakeDb([{ phoneNumber: "+919876543210", tokenNumber: 4 }]);
    const res = await walkIn({ phoneNumber: "9876543210" });
    expect(res.status).toBe(201);
  });

  it("accepts a walk-in without a phone when alerts are off", async () => {
    const { rows } = fakeDb();
    const res = await walkIn({ idempotencyKey: "intake-no-phone" });
    expect(res.status).toBe(201);
    expect(rows[0]).toMatchObject({ phoneNumber: "", smsConsent: false });
  });

  it("needs a phone to send turn alerts", async () => {
    fakeDb();
    const res = await walkIn({ smsConsent: true });
    expect(res.status).toBe(400);
  });

  it("flags a phone that already has an active token today, and issues anyway when asked", async () => {
    const { rows } = fakeDb([{ phoneNumber: "+919876543210", tokenNumber: 4 }]);
    const warned = await walkIn({ phoneNumber: "9876543210", idempotencyKey: "intake-dup-1" });
    expect(warned.status).toBe(409);
    expect((await warned.json()).error).toMatchObject({ code: "DUPLICATE_PHONE", details: { tokenNumber: 4 } });
    expect(rows).toHaveLength(1);

    const issued = await walkIn({ phoneNumber: "9876543210", idempotencyKey: "intake-dup-1", allowDuplicatePhone: true });
    expect(issued.status).toBe(201);
    expect((await issued.json()).entry.tokenNumber).toBe(5);
  });

  it("never treats two phoneless walk-ins as the same phone", async () => {
    fakeDb([{ phoneNumber: "", tokenNumber: 1 }]);
    const res = await walkIn({ idempotencyKey: "intake-phoneless-2" });
    expect(res.status).toBe(201);
  });
});
