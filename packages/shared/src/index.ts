import { z } from "zod";

/** Core system roles from UX-flow.drawio & System-Architecture.md */
export const RoleSchema = z.enum(["USER", "OPERATOR", "SERVICE_PROVIDER"]);
export type Role = z.infer<typeof RoleSchema>;

/** Self-registrable roles (OPERATOR accounts are invite-only) */
export const SelfRegisterRoleSchema = z.enum(["USER", "SERVICE_PROVIDER"]);
export type SelfRegisterRole = z.infer<typeof SelfRegisterRoleSchema>;

export const GenderSchema = z.enum(["MALE", "FEMALE", "OTHER"]);
export type Gender = z.infer<typeof GenderSchema>;

export const QueueStatusSchema = z.enum([
  "WAITING",
  "NOTIFIED",
  "IN_PROGRESS",
  "COMPLETED",
  "CANCELLED",
  "NO_SHOW",
]);
export type QueueStatus = z.infer<typeof QueueStatusSchema>;

export const EntryTypeSchema = z.enum(["ONLINE", "WALK_IN"]);
export type EntryType = z.infer<typeof EntryTypeSchema>;

export const RegisterRequestSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(8).max(128),
  dob: z.string().date().optional(),
  phone: z.string().trim().min(7).max(20).optional(),
  role: SelfRegisterRoleSchema.default("USER"),
  organizationName: z.string().trim().min(2).max(120).optional(),
  category: z.string().trim().min(2).max(60).optional(),
});
export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;

export const LoginRequestSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(1),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const WalkInRequestSchema = z.object({
  locationId: z.string().min(1),
  patientName: z.string().trim().min(1).max(120),
  gender: GenderSchema.optional(),
  age: z.number().int().min(0).max(130).optional(),
  phoneNumber: z.string().trim().min(7).max(20),
  smsConsent: z.boolean().default(false),
});
export type WalkInRequest = z.infer<typeof WalkInRequestSchema>;

export const JoinQueueRequestSchema = z.object({
  locationId: z.string().min(1),
  phoneNumber: z.string().trim().min(7).max(20).optional(),
  smsConsent: z.boolean().default(false),
  idempotencyKey: z.string().min(8).max(128),
});
export type JoinQueueRequest = z.infer<typeof JoinQueueRequestSchema>;

export const HealthResponseSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  service: z.string(),
  version: z.string(),
  timestamp: z.string().datetime(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;
