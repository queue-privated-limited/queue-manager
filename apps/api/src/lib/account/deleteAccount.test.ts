import { describe, expect, it, vi } from "vitest";
import { Prisma } from "../../../generated/prisma/client";
import { inviteAddressHash } from "../audit/inviteRefusal";
import { DELETED_PATIENT_NAME, deleteAccountData } from "./deleteAccount";

const DAY = new Date("2026-12-05T00:00:00.000Z");

function mockTx({
  active = [
    { locationId: "loc_1", queueDate: DAY },
    { locationId: "loc_1", queueDate: DAY },
  ],
  history = ["qe_1", "qe_2", "qe_3"],
}: { active?: Array<{ locationId: string; queueDate: Date }>; history?: string[] } = {}) {
  const calls: string[] = [];
  const step = <T>(name: string, value: T) =>
    vi.fn(async (_args?: unknown) => {
      calls.push(name);
      return value;
    });
  const tx = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push(`lock:${strings.join("?").trim()}:${values.join(",")}`);
      return [{ id: "u_1" }];
    }),
    queueEntry: {
      findMany: vi.fn(async (args: { where: { status?: unknown } }) => {
        calls.push(args.where.status ? "queueEntry.findActive" : "queueEntry.findHistory");
        return args.where.status ? active : history.map((id) => ({ id }));
      }),
      updateMany: vi.fn(async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (args.where.idempotencyKey) {
          calls.push("queueEntry.clearWalkInKeys");
          return { count: 1 };
        }
        calls.push(args.data.status ? "queueEntry.cancel" : "queueEntry.anonymize");
        return { count: args.data.status ? active.length : history.length };
      }),
    },
    notificationLog: { updateMany: step("notificationLog.scrub", { count: 3 }) },
    auditLog: {
      updateMany: step("auditLog.scrubInvites", { count: 1 }),
      create: step("auditLog.create", {}),
    },
    organization: { updateMany: step("organization.clearReviewNote", { count: 0 }) },
    phoneVerification: { updateMany: step("phoneVerification.scrub", { count: 2 }) },
    user: {
      findUnique: step("user.findEmail", { email: "desk@clinic.example" }),
      delete: step("user.delete", { id: "u_1" }),
    },
  };
  return { tx, calls };
}

// QM-50: account deletion removes the account and keeps queue history only as anonymous rows.
describe("deleteAccountData", () => {
  it("locks the user, cancels active tickets, scrubs every trace, then deletes and audits without PII", async () => {
    const { tx, calls } = mockTx();
    const now = new Date("2026-12-05T10:00:00.000Z");
    const result = await deleteAccountData(tx as never, "u_1", now);

    expect(calls).toEqual([
      'lock:SELECT id FROM "User" WHERE id = ? FOR UPDATE:u_1',
      "queueEntry.findActive",
      "queueEntry.cancel",
      "queueEntry.findHistory",
      "notificationLog.scrub",
      "queueEntry.anonymize",
      "queueEntry.clearWalkInKeys",
      "auditLog.scrubInvites",
      "user.findEmail",
      "auditLog.scrubInvites",
      "phoneVerification.scrub",
      "organization.clearReviewNote",
      "user.delete",
      "auditLog.create",
    ]);
    // QM-214: the account's phone verification rows lose the phone and Verify's id; their keyed
    // hash stays for the per-phone cap, and the foreign key nulls their userId with the delete.
    expect(tx.phoneVerification.updateMany).toHaveBeenCalledWith({
      where: { userId: "u_1" },
      data: { phone: null, verificationSid: null },
    });
    // QM-81: the founder's note to an owner goes with the owner's account.
    expect(tx.organization.updateMany).toHaveBeenCalledWith({
      where: { members: { some: { userId: "u_1" } } },
      data: { reviewNote: null },
    });

    const active = { userId: "u_1", status: { in: ["WAITING", "NOTIFIED", "IN_PROGRESS"] } };
    expect(tx.queueEntry.findMany).toHaveBeenNthCalledWith(1, {
      where: active,
      select: { locationId: true, queueDate: true },
    });
    expect(tx.queueEntry.updateMany).toHaveBeenNthCalledWith(1, { where: active, data: { status: "CANCELLED" } });
    // Only this user's history, never everyone's.
    expect(tx.queueEntry.findMany).toHaveBeenNthCalledWith(2, { where: { userId: "u_1" }, select: { id: true } });
    expect(tx.notificationLog.updateMany).toHaveBeenCalledWith({
      where: { queueEntryId: { in: ["qe_1", "qe_2", "qe_3"] } },
      data: { errorMessage: null, providerMessageId: null },
    });
    expect(tx.queueEntry.updateMany).toHaveBeenNthCalledWith(2, {
      where: { userId: "u_1" },
      data: {
        patientName: DELETED_PATIENT_NAME,
        phoneNumber: "",
        gender: null,
        age: null,
        notes: null,
        smsConsent: false,
        idempotencyKey: null,
        anonymizedAt: now,
      },
    });
    // QM-172: walk-ins this account created as staff keep the visit, lose the key that names it.
    // The id's "_" is escaped, so the LIKE prefix matches only this id.
    expect(tx.queueEntry.updateMany).toHaveBeenNthCalledWith(3, {
      where: { idempotencyKey: { startsWith: "walkin:u\\_1:" } },
      data: { idempotencyKey: null },
    });
    // The owner's invite record holds the operator's email in metadata.
    expect(tx.auditLog.updateMany).toHaveBeenCalledWith({
      where: { action: "OPERATOR_INVITED", entityId: { endsWith: ":u\\_1" } },
      data: { metadata: Prisma.DbNull },
    });
    // QM-104: refused invites to the address keep only its keyed hash; that goes too.
    expect(tx.auditLog.updateMany).toHaveBeenCalledWith({
      where: { action: "OPERATOR_INVITE_REFUSED", entityType: "InviteAddress", entityId: inviteAddressHash("desk@clinic.example") },
      data: { entityId: "erased" },
    });
    expect(tx.user.delete).toHaveBeenCalledWith({ where: { id: "u_1" } });

    const audit = (tx.auditLog.create.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
    expect(audit).toEqual({
      actorId: null,
      action: "ACCOUNT_DELETED",
      entityType: "User",
      entityId: "u_1",
      metadata: { cancelledEntries: 2, anonymizedEntries: 3 },
    });

    // One refresh per affected queue, so desks and the next visitor hear about the cancellation.
    expect(result).toEqual({
      cancelledEntries: 2,
      anonymizedEntries: 3,
      affectedQueues: [{ locationId: "loc_1", queueDate: DAY }],
    });
  });

  it("skips the alert-log scrub when the account has no queue history", async () => {
    const { tx, calls } = mockTx({ active: [], history: [] });
    const result = await deleteAccountData(tx as never, "u_1");
    expect(calls).not.toContain("notificationLog.scrub");
    expect(calls).toContain("user.delete");
    expect(result.affectedQueues).toEqual([]);
  });

  it("refuses an empty id before touching anything: its prefix match would reach every walk-in", async () => {
    const { tx, calls } = mockTx();
    await expect(deleteAccountData(tx as never, "")).rejects.toThrow("needs a user id");
    expect(calls).toEqual([]);
  });
});
