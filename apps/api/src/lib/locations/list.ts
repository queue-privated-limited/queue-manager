import type { LocationListQuery, LocationListResponse } from "@qm/shared";
import type { Prisma, PrismaClient } from "../../../generated/prisma/client";
import { getLocationQueueDate } from "../queue/date";
import { LOCATION_SELECT, toLocationDto } from "../queue/dayClose";
import { VISITOR_VISIBLE_LOCATION } from "./visibility";

/** The last row of a page: the next page starts strictly after it in (name, id) order. */
export type LocationCursor = { name: string; id: string };

export function encodeLocationCursor(row: LocationCursor): string {
  return Buffer.from(JSON.stringify({ n: row.name, i: row.id }), "utf8").toString("base64url");
}

/** Null when the text is not a cursor this API issued. */
export function decodeLocationCursor(text: string): LocationCursor | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const { n, i } = parsed as { n?: unknown; i?: unknown };
    if (typeof n !== "string" || typeof i !== "string" || i === "") return null;
    // Postgres refuses U+0000 in text.
    if (n.includes("\u0000") || i.includes("\u0000")) return null;
    return { name: n, id: i };
  } catch {
    return null;
  }
}

/**
 * The zone whose clock is furthest behind (UTC-12). Its queue day is the earliest one any
 * location can be on, so a `closedOn` before it no longer applies anywhere.
 */
const EARLIEST_ZONE = "Etc/GMT+12";

/** LIKE treats % and _ as wildcards; a visitor typing them means the characters themselves. */
function escapeLike(word: string): string {
  return word.replace(/[\\%_]/g, (char) => `\\${char}`);
}

type ListClient = { serviceLocation: Pick<PrismaClient["serviceLocation"], "findMany"> };

/**
 * Rows that are not closed for today (QM-67), as a query condition, so that it is applied before
 * the page limit (QM-86). "Today" is each location's own queue day, which depends on its time
 * zone, so the days are worked out here for the few zones that have a recent close.
 */
async function notClosedToday(prisma: ListClient, now: Date): Promise<Prisma.ServiceLocationWhereInput> {
  const earliest = getLocationQueueDate(EARLIEST_ZONE, now);
  const zones = await prisma.serviceLocation.findMany({
    where: { deletedAt: null, closedOn: { gte: earliest } },
    distinct: ["timezone"],
    select: { timezone: true },
  });
  return {
    OR: [
      { closedOn: null },
      { closedOn: { lt: earliest } },
      ...zones.map(({ timezone }) => ({ timezone, closedOn: { lt: getLocationQueueDate(timezone, now) } })),
    ],
  };
}

export type LocationListFilters = Pick<LocationListQuery, "q" | "limit" | "openOnly"> & {
  organizationId?: string;
  cursor?: LocationCursor;
  /**
   * QM-81: "visitor" lists approved clinics only (`VISITOR_VISIBLE_LOCATION`); "owner" is the
   * caller's own clinic (`mine=true`), listed whatever its review status. Required, so no caller
   * gets the wider list by leaving it out.
   */
  audience: "visitor" | "owner";
};

/**
 * One page of locations in name order (id breaks ties), with search and the open filter applied
 * in the query (QM-86). Paging is by keyset, so a page never repeats or skips a row while the
 * list is unchanged, and stays correct if the cursor's own row has since gone.
 */
export async function listLocations(
  prisma: ListClient,
  filters: LocationListFilters,
  now: Date = new Date(),
): Promise<LocationListResponse> {
  const { q, limit, openOnly, organizationId, cursor, audience } = filters;
  const conditions: Prisma.ServiceLocationWhereInput[] = q.map((word) => {
    const contains = escapeLike(word);
    return {
      OR: [
        { name: { contains, mode: "insensitive" } },
        { address: { contains, mode: "insensitive" } },
      ],
    };
  });
  if (cursor) {
    conditions.push({ OR: [{ name: { gt: cursor.name } }, { name: cursor.name, id: { gt: cursor.id } }] });
  }
  if (openOnly) conditions.push(await notClosedToday(prisma, now));

  const rows = await prisma.serviceLocation.findMany({
    where: {
      // QM-81: part of the query, so the page limit counts listed rows only.
      ...(audience === "visitor" ? VISITOR_VISIBLE_LOCATION : { deletedAt: null }),
      ...(openOnly ? { isQueueOpen: true } : {}),
      ...(organizationId ? { organizationId } : {}),
      AND: conditions,
    },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    // One extra row tells us whether another page exists.
    take: limit + 1,
    select: LOCATION_SELECT,
  });

  const page = rows.slice(0, limit);
  const hasMore = rows.length > limit;
  const last = page[page.length - 1];
  return {
    locations: page.map((row) => toLocationDto(row, now)),
    hasMore,
    nextCursor: hasMore && last ? encodeLocationCursor(last) : null,
  };
}
