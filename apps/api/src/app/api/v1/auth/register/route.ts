import { NextResponse } from "next/server";
import { RegisterRequestSchema } from "@qm/shared";
import { issueAuthSession } from "@/lib/auth/session";
import { hashPassword } from "@/lib/auth/password";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

function slugifyOrg(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  const suffix = Math.random().toString(36).slice(2, 8);
  return `${base || "org"}-${suffix}`;
}

function isUniqueConstraintError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "P2002"
  );
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`auth:register:${ip}`, 10, 60_000);
  if (!rl.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many registration attempts");
  }

  const body = await parseJsonBody(request, RegisterRequestSchema);
  if (!body.ok) return body.response;

  const { name, email, password, dob, phone, role, organizationName, category } =
    body.data;
  const prisma = getPrisma();

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    return apiError(409, "EMAIL_EXISTS", "An account with this email already exists");
  }

  const passwordHash = await hashPassword(password);

  try {
    const created = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          name,
          email,
          passwordHash,
          dob: dob ? new Date(dob) : null,
          phone: phone ?? null,
          role,
        },
      });

      let organizationId: string | null = null;
      if (role === "SERVICE_PROVIDER" && organizationName) {
        const org = await tx.organization.create({
          data: {
            name: organizationName,
            slug: slugifyOrg(organizationName),
          },
        });
        await tx.serviceProviderProfile.create({
          data: {
            userId: user.id,
            organizationId: org.id,
            category: category ?? "General",
          },
        });
        organizationId = org.id;
      }

      return { user, organizationId };
    });

    const session = await issueAuthSession(prisma, {
      id: created.user.id,
      name: created.user.name,
      email: created.user.email,
      role: created.user.role,
      organizationId: created.organizationId,
    });

    return NextResponse.json(session, { status: 201 });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return apiError(
        409,
        "EMAIL_EXISTS",
        "An account with this email already exists",
      );
    }
    throw err;
  }
}
