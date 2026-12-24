import { ReviewReasonCodeSchema, type ProfileDto } from "@qm/shared";
import type { Prisma } from "../../../generated/prisma/client";

/**
 * The caller's profile as `GET` and `PATCH /auth/me` and `POST /auth/phone/verify/check` answer it.
 * It reads `phoneVerifiedAt` only to say whether the phone is verified (QM-214); this module is on
 * the not-a-login-factor allowlist (ADR-008 decision 9), and nothing here signs anyone in.
 */
export const PROFILE_SELECT = {
  id: true,
  name: true,
  email: true,
  role: true,
  phone: true,
  phoneVerifiedAt: true,
  deletedAt: true,
  serviceProfile: {
    select: {
      organizationId: true,
      organization: { select: { name: true, reviewStatus: true, reviewReasonCode: true, reviewNote: true } },
    },
  },
  // QM-81: an operator sees whether the clinic they work for is under review, nothing more.
  operatorOrganization: { select: { reviewStatus: true } },
} as const;

export type ProfileRow = Prisma.UserGetPayload<{ select: typeof PROFILE_SELECT }>;

export function toProfile(user: ProfileRow): ProfileDto {
  const ownOrganization = user.serviceProfile?.organization;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    phone: user.phone,
    phoneVerified: Boolean(user.phoneVerifiedAt),
    organizationId: user.serviceProfile?.organizationId ?? null,
    organizationName: ownOrganization?.name ?? null,
    // QM-81: the review status for the owner and the clinic's operators; the founder's reason and
    // note go to the owner only.
    organizationReviewStatus:
      ownOrganization?.reviewStatus ?? (user.role === "OPERATOR" ? user.operatorOrganization?.reviewStatus : null) ?? null,
    ...(ownOrganization
      ? {
          reviewReasonCode: ReviewReasonCodeSchema.safeParse(ownOrganization.reviewReasonCode).data ?? null,
          reviewNote: ownOrganization.reviewNote,
        }
      : {}),
  };
}
