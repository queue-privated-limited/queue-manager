import type { Prisma } from "../../../generated/prisma/client";

/**
 * QM-81 (ADR-007): what a visitor may see. A clinic is listed, opened, joined, streamed and sent
 * alerts only while it exists and the founder has approved it; a location only while it and its
 * clinic exist. Every visitor path uses this one rule, as a query (`VISITOR_VISIBLE_LOCATION`) or,
 * where the row is read by hand, as a check (`isVisibleToVisitors`). Staff paths don't: an owner
 * sets up a clinic, invites staff and runs the desk while it waits for review.
 *
 * A location that isn't visible answers exactly like one that doesn't exist, so a visitor can't
 * tell a clinic under review from an unknown id.
 */
export const VISITOR_VISIBLE_ORGANIZATION = {
  deletedAt: null,
  reviewStatus: "APPROVED",
} as const satisfies Prisma.OrganizationWhereInput;

export const VISITOR_VISIBLE_LOCATION = {
  deletedAt: null,
  organization: VISITOR_VISIBLE_ORGANIZATION,
} as const satisfies Prisma.ServiceLocationWhereInput;

export function isOrganizationVisibleToVisitors(org: { deletedAt: Date | null; reviewStatus: string }): boolean {
  return org.deletedAt === null && org.reviewStatus === VISITOR_VISIBLE_ORGANIZATION.reviewStatus;
}

/** The same rule for a location row read with its clinic's columns (the join's `FOR UPDATE` row). */
export function isVisibleToVisitors(row: {
  deletedAt: Date | null;
  organizationDeletedAt: Date | null;
  reviewStatus: string;
}): boolean {
  return (
    row.deletedAt === null &&
    isOrganizationVisibleToVisitors({ deletedAt: row.organizationDeletedAt, reviewStatus: row.reviewStatus })
  );
}
