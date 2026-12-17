import { NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { workingAssignmentWhere } from "@/lib/queue/access";
import { LOCATION_SELECT, toLocationDto } from "@/lib/queue/dayClose";
import { defineRoute, type RouteInput } from "@/lib/route/pipeline";

export const GET = defineRoute({ roles: ["OPERATOR", "SERVICE_PROVIDER"], handler: staffLocations });

async function staffLocations({ user }: RouteInput) {
  const prisma = getPrisma();

  if (user.role === "SERVICE_PROVIDER") {
    if (!user.organizationId) {
      return NextResponse.json({ locations: [] }, { status: 200 });
    }
    const locations = await prisma.serviceLocation.findMany({
      where: {
        organizationId: user.organizationId,
        deletedAt: null,
      },
      select: LOCATION_SELECT,
      orderBy: { createdAt: "asc" },
    });
    return NextResponse.json({ locations: locations.map((l) => toLocationDto(l)) }, { status: 200 });
  }

  const assignments = await prisma.locationOperator.findMany({
    where: workingAssignmentWhere(user.sub),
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
