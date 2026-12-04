import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";

export async function GET(request: Request) {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;

  return NextResponse.json(
    {
      user: {
        id: auth.user.sub,
        email: auth.user.email,
        role: auth.user.role,
        organizationId: auth.user.organizationId ?? null,
      },
    },
    { status: 200 },
  );
}
