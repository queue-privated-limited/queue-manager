import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { signAccessToken } from "@/lib/auth/jwt";
import { hashPassword } from "@/lib/auth/password";
import * as accountModule from "@/lib/account/deleteAccount";
import * as dispatcherModule from "@/lib/notifications/dispatcher";
import * as eventsModule from "@/lib/queue/events";
import * as prismaModule from "@/lib/prisma";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { runAfterTasks } from "@/test/after-response";
import { DELETE } from "./route";

let passwordHash = "";
const QUEUE_DAY = new Date("2026-12-05T00:00:00.000Z");
beforeAll(async () => {
  passwordHash = await hashPassword("correct-horse-1");
});

type Role = "USER" | "OPERATOR" | "SERVICE_PROVIDER";

async function bearer(role: Role = "USER", sub = "u_1") {
  const { token } = await signAccessToken({ sub, email: "rohit@example.com", role });
  return `Bearer ${token}`;
}

function mockPrisma(user: { id: string; role: Role; passwordHash: string; deletedAt: Date | null } | null) {
  const tx = { marker: "tx" };
  const prisma = {
    user: { findUnique: vi.fn(async () => user) },
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  vi.spyOn(prismaModule, "getPrisma").mockReturnValue(prisma as never);
  const del = vi
    .spyOn(accountModule, "deleteAccountData")
    .mockResolvedValue({
      cancelledEntries: 1,
      anonymizedEntries: 3,
      affectedQueues: [{ locationId: "loc_1", queueDate: QUEUE_DAY }],
    });
  const publish = vi.spyOn(eventsModule, "publishQueueUpdate").mockImplementation(() => undefined);
  const dispatch = vi
    .spyOn(dispatcherModule, "dispatchTurnApproachingNotifications")
    .mockResolvedValue(undefined as never);
  return { prisma, tx, del, publish, dispatch };
}

const remove = async (body: unknown, auth?: string, ip = "203.0.113.9") =>
  DELETE(
    new Request("http://localhost/api/v1/auth/me", {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": ip,
        ...(auth ? { Authorization: auth } : {}),
      },
      body: JSON.stringify(body),
    }),
  );

const user = (role: Role = "USER") => ({ id: "u_1", role, passwordHash, deletedAt: null });

// QM-50: visitors and front-desk staff delete their own account after re-entering their password.
describe("DELETE /api/v1/auth/me (QM-50)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetRateLimiterForTests();
  });

  it.each<Role>(["USER", "OPERATOR"])("deletes a %s account in one transaction", async (role) => {
    const { prisma, tx, del, publish, dispatch } = mockPrisma(user(role));
    const res = await remove({ password: "correct-horse-1" }, await bearer(role));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(del).toHaveBeenCalledWith(tx, "u_1");
    // After commit, the queue that lost a ticket is refreshed like a normal cancel.
    expect(publish).toHaveBeenCalledWith("loc_1", "cancelled");
    // Alerts go out once the response has been sent (QM-70).
    expect(dispatch).not.toHaveBeenCalled();
    await runAfterTasks();
    expect(dispatch).toHaveBeenCalledWith(prisma, "loc_1", QUEUE_DAY);
  });

  it("refuses a wrong password with 403 and deletes nothing", async () => {
    const { del } = mockPrisma(user());
    const res = await remove({ password: "wrong-password" }, await bearer());
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("PASSWORD_INCORRECT");
    expect(del).not.toHaveBeenCalled();
  });

  it("sends clinic owners to email instead (their clinic would be orphaned)", async () => {
    const { del } = mockPrisma(user("SERVICE_PROVIDER"));
    const res = await remove({ password: "correct-horse-1" }, await bearer("SERVICE_PROVIDER"));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("OWNER_DELETION_BY_EMAIL");
    expect(del).not.toHaveBeenCalled();
  });

  it("returns 400 without a password, and 401 without auth or for a missing account", async () => {
    mockPrisma(user());
    expect((await remove({}, await bearer())).status).toBe(400);
    expect((await remove({ password: "correct-horse-1" })).status).toBe(401);
    const { del } = mockPrisma(null);
    expect((await remove({ password: "correct-horse-1" }, await bearer())).status).toBe(401);
    expect(del).not.toHaveBeenCalled();
  });

  it("limits password guesses per account, even when the client IP rotates", async () => {
    mockPrisma(user());
    const auth = await bearer();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await remove({ password: "wrong-password" }, auth, `10.0.0.${i}`)).status);
    }
    expect(statuses.slice(0, 5).every((s) => s === 403)).toBe(true);
    expect(statuses[5]).toBe(429);
  });
});
