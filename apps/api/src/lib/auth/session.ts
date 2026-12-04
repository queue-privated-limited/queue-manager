import type { AuthResponse, Role } from "@qm/shared";
import type { PrismaClient } from "../../../generated/prisma/client";
import { signAccessToken } from "./jwt";
import { generateOpaqueToken, hashToken } from "./password";

const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface SessionUserInput {
  id: string;
  name: string;
  email: string;
  role: Role;
  organizationId?: string | null;
}

/**
 * Issue a signed access JWT and persist a hashed rotating refresh token.
 */
export async function issueAuthSession(
  prisma: PrismaClient,
  user: SessionUserInput,
): Promise<AuthResponse> {
  const { token: accessToken, expiresIn } = await signAccessToken({
    sub: user.id,
    email: user.email,
    role: user.role,
    organizationId: user.organizationId ?? null,
  });

  const refreshToken = generateOpaqueToken(32);
  await prisma.refreshToken.create({
    data: {
      userId: user.id,
      tokenHash: hashToken(refreshToken),
      expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
    },
  });

  return {
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      organizationId: user.organizationId ?? null,
    },
    tokens: {
      accessToken,
      refreshToken,
      expiresIn,
    },
  };
}
