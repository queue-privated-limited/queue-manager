import { beforeEach, describe, expect, it, vi } from "vitest";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { GET, PATCH } from "./route";

const dbUser = {
  id: "u_1",
  name: "Rohit",
  email: "rohit@example.com",
  role: "USER",
  phone: null as string | null,
  deletedAt: null,
  serviceProfile: null,
};

async function bearer(sub = "u_1") {
  const { token } = await signAccessToken({ sub, email: "rohit@example.com", role: "USER" });
  return `Bearer ${token}`;
}

function mockPrisma(user: typeof dbUser | null = dbUser) {
  const tx = {
    user: {
      update: vi.fn(async ({ data }: { data: { phone: string } }) => ({ ...dbUser, ...data })),
    },
    auditLog: { create: vi.fn(async (_args: { data: Record<string, unknown> }) => ({})) },
  };
  const prisma = {
    user: { findUnique: vi.fn(async () => user) },
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  vi.spyOn(prismaModule, "getPrisma").mockReturnValue(prisma as never);
  return { prisma, tx };
}

const patch = async (body: unknown, auth?: string) =>
  PATCH(
    new Request("http://localhost/api/v1/auth/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...(auth ? { Authorization: auth } : {}) },
      body: JSON.stringify(body),
    }),
  );

describe("/api/v1/auth/me profile (QM-31)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("GET returns the stored profile, including phone and name", async () => {
    mockPrisma({ ...dbUser, phone: "+919876543210" });
    const res = await GET(
      new Request("http://localhost/api/v1/auth/me", { headers: { Authorization: await bearer() } }),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).user).toEqual({
      id: "u_1",
      name: "Rohit",
      email: "rohit@example.com",
      role: "USER",
      phone: "+919876543210",
      organizationId: null,
      organizationName: null,
    });
  });

  it("GET returns 401 for a deleted account", async () => {
    mockPrisma({ ...dbUser, deletedAt: new Date() as never });
    const res = await GET(
      new Request("http://localhost/api/v1/auth/me", { headers: { Authorization: await bearer() } }),
    );
    expect(res.status).toBe(401);
  });

  it("PATCH updates only the caller's own phone and writes an audit entry without the number", async () => {
    const { tx } = mockPrisma();
    const res = await patch({ phone: " +919800001111 ", role: "SERVICE_PROVIDER" }, await bearer());
    expect(res.status).toBe(200);
    expect((await res.json()).user.phone).toBe("+919800001111");
    expect(tx.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "u_1" }, data: { phone: "+919800001111" } }),
    );
    const audit = tx.auditLog.create.mock.calls[0]![0];
    expect(audit.data).toMatchObject({ actorId: "u_1", action: "PROFILE_PHONE_UPDATED", entityId: "u_1" });
    expect(JSON.stringify(audit.data)).not.toContain("919800001111");
  });

  it("PATCH rejects an invalid phone with 400 and saves nothing", async () => {
    const { tx } = mockPrisma();
    const res = await patch({ phone: "123" }, await bearer());
    expect(res.status).toBe(400);
    expect(tx.user.update).not.toHaveBeenCalled();
  });

  it("PATCH requires authentication", async () => {
    mockPrisma();
    expect((await patch({ phone: "+919800001111" })).status).toBe(401);
  });
});
