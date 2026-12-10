import { describe, expect, it, vi } from "vitest";
import { getLocationQueueDate } from "../queue/date";
import { decodeLocationCursor, encodeLocationCursor, listLocations, type LocationListFilters } from "./list";

type Row = {
  id: string;
  organizationId: string;
  name: string;
  address: string | null;
  timezone: string;
  isQueueOpen: boolean;
  closedOn: Date | null;
  notifyThreshold: number;
  createdAt: Date;
  deletedAt: Date | null;
};

type Where = Record<string, unknown>;

/** SQL LIKE with `\` as the escape character, as Postgres reads the pattern Prisma sends. */
function like(value: string, pattern: string): boolean {
  let source = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i]!;
    if (char === "\\" && i + 1 < pattern.length) {
      i += 1;
      source += pattern[i]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    } else if (char === "%") source += ".*";
    else if (char === "_") source += ".";
    else source += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`, "is").test(value);
}

function matchesField(value: unknown, condition: unknown): boolean {
  if (condition === null || typeof condition !== "object" || condition instanceof Date) {
    return condition instanceof Date ? value instanceof Date && value.getTime() === condition.getTime() : value === condition;
  }
  // As in SQL, a comparison with NULL is never true.
  if (value === null) return false;
  const c = condition as { gt?: string; gte?: Date; lt?: Date; contains?: string; mode?: string };
  if (c.gt !== undefined) return (value as string) > c.gt;
  if (c.gte !== undefined) return (value as Date).getTime() >= c.gte.getTime();
  if (c.lt !== undefined) return (value as Date).getTime() < c.lt.getTime();
  if (c.contains !== undefined) {
    expect(c.mode).toBe("insensitive");
    return like(value as string, `%${c.contains}%`);
  }
  throw new Error(`Unsupported condition ${JSON.stringify(condition)}`);
}

function matches(row: Row, where: Where): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (key === "AND") return (condition as Where[]).every((w) => matches(row, w));
    if (key === "OR") return (condition as Where[]).some((w) => matches(row, w));
    return matchesField(row[key as keyof Row], condition);
  });
}

/** A stand-in for the table that honours the parts of a Prisma query this module uses. */
function fakePrisma(rows: Row[]) {
  const findMany = vi.fn(async (args: { where: Where; take?: number; distinct?: string[]; orderBy?: unknown }) => {
    let found = rows.filter((row) => matches(row, args.where));
    if (args.distinct) {
      expect(args.distinct).toEqual(["timezone"]);
      return [...new Set(found.map((row) => row.timezone))].map((timezone) => ({ timezone }));
    }
    expect(args.orderBy).toEqual([{ name: "asc" }, { id: "asc" }]);
    found = found.sort((a, b) => (a.name === b.name ? (a.id < b.id ? -1 : 1) : a.name < b.name ? -1 : 1));
    return args.take === undefined ? found : found.slice(0, args.take);
  });
  return { prisma: { serviceLocation: { findMany } } as unknown as Parameters<typeof listLocations>[0], findMany };
}

const NOW = new Date("2026-12-07T08:00:00.000Z"); // 13:30 in Kolkata, 03:00 in New York
const TODAY_IST = getLocationQueueDate("Asia/Kolkata", NOW);
const DAY = 24 * 60 * 60 * 1000;

function row(id: string, name: string, extra: Partial<Row> = {}): Row {
  return {
    id,
    organizationId: "org_1",
    name,
    address: null,
    timezone: "Asia/Kolkata",
    isQueueOpen: true,
    closedOn: null,
    notifyThreshold: 2,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    deletedAt: null,
    ...extra,
  };
}

// The stand-in has no clinics table, so these run as the owner's list; the visitor filter
// (QM-81) is checked below and against Postgres in clinic-review.db.test.ts.
const base: LocationListFilters = { q: [], limit: 20, openOnly: false, audience: "owner" };

describe("listLocations audience (QM-81)", () => {
  it("adds the visitor filter to the query for visitors, and not for the owner's own list", async () => {
    const findMany = vi.fn(async () => []);
    const prisma = { serviceLocation: { findMany } } as unknown as Parameters<typeof listLocations>[0];
    await listLocations(prisma, { ...base, audience: "visitor" }, NOW);
    await listLocations(prisma, { ...base, audience: "owner", organizationId: "org_1" }, NOW);
    const [visitor, owner] = findMany.mock.calls.map((call) => (call as unknown as [{ where: Where }])[0].where);
    expect(visitor).toMatchObject({ deletedAt: null, organization: { deletedAt: null, reviewStatus: "APPROVED" } });
    expect(owner).toMatchObject({ deletedAt: null, organizationId: "org_1" });
    expect(owner).not.toHaveProperty("organization");
  });
});

async function allPages(rows: Row[], filters: LocationListFilters): Promise<string[][]> {
  const { prisma } = fakePrisma(rows);
  const pages: string[][] = [];
  let cursor: LocationListFilters["cursor"];
  for (let guard = 0; guard < 50; guard += 1) {
    const page = await listLocations(prisma, { ...filters, cursor }, NOW);
    pages.push(page.locations.map((l) => l.id));
    expect(page.hasMore).toBe(page.nextCursor !== null);
    if (!page.nextCursor) return pages;
    cursor = decodeLocationCursor(page.nextCursor) ?? undefined;
    expect(cursor).toBeDefined();
  }
  throw new Error("paging did not end");
}

describe("listLocations (QM-86)", () => {
  it("orders by name, then id, and not by creation date", async () => {
    const rows = [
      row("c", "Mango Clinic", { createdAt: new Date("2026-03-01") }),
      row("b", "Apple Clinic", { createdAt: new Date("2026-01-01") }),
      row("z", "Banyan Clinic", { createdAt: new Date("2026-02-01") }),
      row("a", "Banyan Clinic", { createdAt: new Date("2026-04-01") }),
    ];
    const page = await listLocations(fakePrisma(rows).prisma, base, NOW);
    expect(page.locations.map((l) => l.id)).toEqual(["b", "a", "z", "c"]);
    expect(page).toMatchObject({ hasMore: false, nextCursor: null });
  });

  it("pages through every row once, including rows that share a name", async () => {
    const rows = Array.from({ length: 49 }, (_, i) =>
      // Names repeat in threes, so page boundaries fall inside a run of equal names.
      row(`id_${String(48 - i).padStart(2, "0")}`, `Clinic ${String(Math.floor(i / 3)).padStart(2, "0")}`),
    );
    const pages = await allPages(rows, { ...base, limit: 20 });
    expect(pages.map((p) => p.length)).toEqual([20, 20, 9]);
    const seen = pages.flat();
    expect(new Set(seen).size).toBe(49);
    const expected = [...rows]
      .sort((a, b) => (a.name === b.name ? (a.id < b.id ? -1 : 1) : a.name < b.name ? -1 : 1))
      .map((r) => r.id);
    expect(seen).toEqual(expected);
  });

  it("pages mixed-case, accented and non-ASCII names without repeats or skips", async () => {
    const names = ["apollo clinic", "Apollo Clinic", "APOLLO CLINIC", "Élan Dental", "elan dental", "Zen Care", "डॉ. शर्मा क्लिनिक", "आरोग्य", "Ärzte Haus", "zen care", "Zen Care"];
    const rows = names.map((name, i) => row(`id_${String(i).padStart(2, "0")}`, name));
    // The stand-in orders by code unit; whatever the order, paging must walk all of it once.
    const whole = (await listLocations(fakePrisma(rows).prisma, { ...base, limit: 100 }, NOW)).locations.map((l) => l.id);
    expect(whole).toHaveLength(names.length);
    for (const limit of [1, 2, 3, 5, 11]) {
      const pages = await allPages(rows, { ...base, limit });
      expect(pages.flat()).toEqual(whole);
    }
    const found = await listLocations(fakePrisma(rows).prisma, { ...base, q: ["APOLLO"] }, NOW);
    expect(found.locations).toHaveLength(3);
    const hindi = await listLocations(fakePrisma(rows).prisma, { ...base, q: ["शर्मा"] }, NOW);
    expect(hindi.locations.map((l) => l.name)).toEqual(["डॉ. शर्मा क्लिनिक"]);
  });

  it("says there is no more when the last page is exactly full", async () => {
    const rows = Array.from({ length: 4 }, (_, i) => row(`id_${i}`, `Clinic ${i}`));
    const pages = await allPages(rows, { ...base, limit: 2 });
    expect(pages).toEqual([["id_0", "id_1"], ["id_2", "id_3"]]);
  });

  it("keeps paging from the right place when the cursor's own row has been removed", async () => {
    const rows = Array.from({ length: 5 }, (_, i) => row(`id_${i}`, `Clinic ${i}`));
    const first = await listLocations(fakePrisma(rows).prisma, { ...base, limit: 2 }, NOW);
    const cursor = decodeLocationCursor(first.nextCursor!)!;
    const without = rows.filter((r) => r.id !== "id_1");
    const second = await listLocations(fakePrisma(without).prisma, { ...base, limit: 2, cursor }, NOW);
    expect(second.locations.map((l) => l.id)).toEqual(["id_2", "id_3"]);
  });

  it("searches the name and the address, in any letter case, and every word must match", async () => {
    const rows = [
      row("a", "Smile Dental Care", { address: "Aarey Road, Goregaon East" }),
      row("b", "City Eye Clinic", { address: "Near AAREY Colony gate" }),
      row("c", "DENTAL Point", { address: "Film City Road" }),
      row("d", "Family Clinic", { address: null }),
    ];
    const ids = async (q: string[]) =>
      (await listLocations(fakePrisma(rows).prisma, { ...base, q }, NOW)).locations.map((l) => l.id);
    expect(await ids(["dental"])).toEqual(["c", "a"]);
    expect(await ids(["aarey"])).toEqual(["b", "a"]);
    expect(await ids(["dental", "aarey"])).toEqual(["a"]);
    expect(await ids(["road", "film"])).toEqual(["c"]);
    expect(await ids(["nothing"])).toEqual([]);
  });

  it("treats % and _ in a search as plain characters", async () => {
    const rows = [row("a", "100% Care"), row("b", "Care_Plus"), row("c", "Plain Clinic")];
    const ids = async (word: string) =>
      (await listLocations(fakePrisma(rows).prisma, { ...base, q: [word] }, NOW)).locations.map((l) => l.id);
    expect(await ids("%")).toEqual(["a"]);
    expect(await ids("_")).toEqual(["b"]);
    expect(await ids("\\")).toEqual([]);
  });

  it("pages through search results", async () => {
    const rows = Array.from({ length: 7 }, (_, i) => row(`id_${i}`, i % 2 ? `Eye ${i}` : `Dental ${i}`));
    const pages = await allPages(rows, { ...base, q: ["dental"], limit: 3 });
    expect(pages).toEqual([["id_0", "id_2", "id_4"], ["id_6"]]);
  });

  it("applies the open filter before the limit, so a page is full while more rows exist", async () => {
    // The first rows by name are switched off or closed for today; open ones come after them.
    const rows = [
      row("off_1", "A Off", { isQueueOpen: false }),
      row("closed_1", "B Closed today", { closedOn: TODAY_IST }),
      row("closed_2", "C Closed today", { closedOn: TODAY_IST }),
      row("deleted", "D Deleted", { deletedAt: NOW }),
      row("open_1", "E Open"),
      row("open_2", "F Closed yesterday", { closedOn: new Date(TODAY_IST.getTime() - DAY) }),
      row("open_3", "G Closed long ago", { closedOn: new Date(TODAY_IST.getTime() - 30 * DAY) }),
      row("open_4", "H Open"),
      row("open_5", "I Open"),
    ];
    const { prisma, findMany } = fakePrisma(rows);
    const first = await listLocations(prisma, { ...base, openOnly: true, limit: 2 }, NOW);
    expect(first.locations.map((l) => l.id)).toEqual(["open_1", "open_2"]);
    expect(first.hasMore).toBe(true);
    expect(first.locations.every((l) => l.isQueueOpen && !l.closedForToday)).toBe(true);
    // The page query itself asked for limit + 1 rows: nothing is dropped after the limit.
    expect(findMany.mock.calls.at(-1)![0].take).toBe(3);

    const pages = await allPages(rows, { ...base, openOnly: true, limit: 2 });
    expect(pages).toEqual([["open_1", "open_2"], ["open_3", "open_4"], ["open_5"]]);
  });

  it("works out closed-for-today in each location's own time zone", async () => {
    // At NOW it is still the 6th queue day in New York (its day starts at 04:00) and the 7th in Kolkata.
    const todayNy = getLocationQueueDate("America/New_York", NOW);
    expect(todayNy.getTime()).toBe(TODAY_IST.getTime() - DAY);
    const rows = [
      row("ny_closed", "NY closed on its today", { timezone: "America/New_York", closedOn: todayNy }),
      row("ist_reopened", "IST closed on the 6th", { closedOn: todayNy }),
      row("ist_closed", "IST closed on its today", { closedOn: TODAY_IST }),
    ];
    const page = await listLocations(fakePrisma(rows).prisma, { ...base, openOnly: true }, NOW);
    expect(page.locations.map((l) => l.id)).toEqual(["ist_reopened"]);
  });

  it("without openOnly lists closed locations too and reports closedForToday", async () => {
    const rows = [row("a", "A", { closedOn: TODAY_IST }), row("b", "B", { isQueueOpen: false }), row("c", "C")];
    const { prisma, findMany } = fakePrisma(rows);
    const page = await listLocations(prisma, base, NOW);
    expect(page.locations.map((l) => [l.id, l.closedForToday])).toEqual([["a", true], ["b", false], ["c", false]]);
    expect(page.locations[0]).not.toHaveProperty("closedOn");
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it("handles zones on both edges of the date line, and a close on the earliest possible day", async () => {
    // 08:00Z on the 7th: the 7th in Kiritimati (UTC+14), still the 6th at UTC-12.
    const todayKiritimati = getLocationQueueDate("Pacific/Kiritimati", NOW);
    const todayWest = getLocationQueueDate("Etc/GMT+12", NOW);
    expect(todayKiritimati.getTime()).toBe(todayWest.getTime() + DAY);
    const rows = [
      row("kir_closed", "Kiritimati closed on its today", { timezone: "Pacific/Kiritimati", closedOn: todayKiritimati }),
      row("kir_open", "Kiritimati closed on the 6th", { timezone: "Pacific/Kiritimati", closedOn: todayWest }),
      row("west_closed", "West closed on its today", { timezone: "Etc/GMT+12", closedOn: todayWest }),
      row("west_open", "West closed the day before", { timezone: "Etc/GMT+12", closedOn: new Date(todayWest.getTime() - DAY) }),
    ];
    const page = await listLocations(fakePrisma(rows).prisma, { ...base, openOnly: true }, NOW);
    expect(page.locations.map((l) => l.id).sort()).toEqual(["kir_open", "west_open"]);
    // The query agrees with the per-row rule the DTO uses.
    const all = await listLocations(fakePrisma(rows).prisma, base, NOW);
    expect(all.locations.filter((l) => !l.closedForToday).map((l) => l.id).sort()).toEqual(["kir_open", "west_open"]);
  });

  it("scopes to an organisation when asked", async () => {
    const rows = [row("a", "A"), row("b", "B", { organizationId: "org_2" })];
    const page = await listLocations(fakePrisma(rows).prisma, { ...base, organizationId: "org_2" }, NOW);
    expect(page.locations.map((l) => l.id)).toEqual(["b"]);
  });
});

describe("location cursor", () => {
  it("round-trips a name and id, including non-ASCII names", () => {
    const cursor = encodeLocationCursor({ name: "डॉ. शर्मा Clinic / 100%", id: "loc_1" });
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeLocationCursor(cursor)).toEqual({ name: "डॉ. शर्मा Clinic / 100%", id: "loc_1" });
  });

  it("refuses text it did not issue", () => {
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    for (const bad of ["not-a-cursor", encode("text"), encode(null), encode({ n: 1, i: "x" }), encode({ n: "x" }), encode({ n: "x", i: "" }), encode({ n: "a\u0000", i: "x" }), encode({ n: "a", i: "x\u0000" })]) {
      expect(decodeLocationCursor(bad)).toBeNull();
    }
  });
});
