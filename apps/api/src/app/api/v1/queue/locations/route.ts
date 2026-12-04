import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/rbac";
import { getPrisma } from "@/lib/prisma";

const LOCATION_SELECT = {
  id: true,
  organizationId: true,
  name: true,
  address: true,
  timezone: true,
  isQueueOpen: true,
  notifyThreshold: true,
  createdAt: true,
} as const;

export async function GET(request: Request) {
  const auth = await requireRole(request, ["OPERATOR", "SERVICE_PROVIDER"]);
  if (!auth.ok) return auth.response;

  const prisma = getPrisma();

  if (auth.user.role === "SERVICE_PROVIDER") {
    if (!auth.user.organizationId) {
      return NextResponse.json({ locations: [] }, { status: 200 });
    }
    const locations = await prisma.serviceLocation.findMany({
      where: {
        organizationId: auth.user.organizationId,
        deletedAt: null,
      },
      select: LOCATION_SELECT,
      orderBy: { createdAt: "asc" },
    });
    return NextResponse.json({ locations }, { status: 200 });
  }

  const assignments = await prisma.locationOperator.findMany({
    where: {
      userId: auth.user.sub,
      isActive: true,
      location: { deletedAt: null },
    },
    select: {
      location: {
        select: LOCATION_SELECT,
      },
    },
    orderBy: {
      location: { createdAt: "asc" },
    },
  });

  const locations = assignments.map((a) => a.location);
  return NextResponse.json({ locations }, { status: 200 });
}
