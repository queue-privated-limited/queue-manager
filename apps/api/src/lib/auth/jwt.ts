import { jwtVerify, SignJWT } from "jose";
import type { Role } from "@qm/shared";

export interface AccessTokenPayload {
  sub: string;
  email: string;
  role: Role;
  organizationId?: string | null;
}

const ACCESS_TTL_SECONDS = 15 * 60; // 15 minutes

/** The server secret: signs access tokens, and keys the hash of a refused invite's address (QM-104). */
export function getJwtAccessSecret(): Uint8Array {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("JWT_SECRET must be set in production");
    }
    return new TextEncoder().encode("dev-only-access-secret-do-not-use-in-prod");
  }
  return new TextEncoder().encode(secret);
}

export async function signAccessToken(
  payload: AccessTokenPayload,
): Promise<{ token: string; expiresIn: number }> {
  const token = await new SignJWT({
    email: payload.email,
    role: payload.role,
    organizationId: payload.organizationId ?? null,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(payload.sub)
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_TTL_SECONDS}s`)
    .sign(getJwtAccessSecret());

  return { token, expiresIn: ACCESS_TTL_SECONDS };
}

export async function verifyAccessToken(
  token: string,
): Promise<AccessTokenPayload> {
  const { payload } = await jwtVerify(token, getJwtAccessSecret(), {
    algorithms: ["HS256"],
  });

  if (
    typeof payload.sub !== "string" ||
    typeof payload.email !== "string" ||
    typeof payload.role !== "string"
  ) {
    throw new Error("Invalid access token claims");
  }

  return {
    sub: payload.sub,
    email: payload.email,
    role: payload.role as Role,
    organizationId:
      typeof payload.organizationId === "string"
        ? payload.organizationId
        : null,
  };
}
