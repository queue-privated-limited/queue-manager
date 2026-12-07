import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/rbac";
import { getPrisma } from "@/lib/prisma";
import { workingAssignmentWhere } from "@/lib/queue/access";
import { LOCATION_SELECT, toLocationDto } from "@/lib/queue/dayClose";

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
    return NextResponse.json({ locations: locations.map((l) => toLocationDto(l)) }, { status: 200 });
  }

  const assignments = await prisma.locationOperator.findMany({
    where: workingAssignmentWhere(auth.user.sub),
    select: {
      location: {
        select: LOCATION_SELECT,
      },
    },
    orderBy: {
      location: { createdAt: "asc" },
    },
  });

  const locations = assignments.map((a) => toLocationDto(a.location));
  return NextResponse.json({ locations }, { status: 200 });
}
