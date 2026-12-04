import { describe, expect, it } from "vitest";
import {
  HealthResponseSchema,
  JoinQueueRequestSchema,
  RegisterRequestSchema,
  SelfRegisterRoleSchema,
  WalkInRequestSchema,
} from "./index";

describe("@qm/shared schemas", () => {
  it("prevents OPERATOR self-registration", () => {
    const res = SelfRegisterRoleSchema.safeParse("OPERATOR");
    expect(res.success).toBe(false);
  });

  it("validates a USER registration payload and normalizes email", () => {
    const parsed = RegisterRequestSchema.parse({
      name: "Rohit Sharma",
      email: "Rohit@Example.COM ",
      password: "securePassword123",
    });
    expect(parsed.role).toBe("USER");
    expect(parsed.email).toBe("rohit@example.com");
  });

  it("validates walk-in intake fields", () => {
    const parsed = WalkInRequestSchema.parse({
      locationId: "loc_123",
      patientName: "Aniket",
      gender: "MALE",
      age: 27,
      phoneNumber: "+919876543210",
      smsConsent: true,
    });
    expect(parsed.smsConsent).toBe(true);
  });

  it("requires idempotencyKey on online queue join", () => {
    const missing = JoinQueueRequestSchema.safeParse({
      locationId: "loc_123",
    });
    expect(missing.success).toBe(false);
  });

  it("validates health response contract", () => {
    const parsed = HealthResponseSchema.parse({
      status: "ok",
      service: "queue-manager-api",
      version: "0.1.0",
      timestamp: new Date().toISOString(),
    });
    expect(parsed.status).toBe("ok");
  });
});
