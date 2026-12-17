import {
  LOCATION_LIST_MAX_LIMIT,
  LOCATION_SEARCH_MAX_LENGTH,
  LOCATION_SEARCH_MAX_WORDS,
  type ServiceLocationDto,
} from "@qm/shared";

/** How long typing must pause before the search is sent (QM-86). */
export const CLINIC_SEARCH_DEBOUNCE_MS = 350;

/**
 * What the visitor typed, as it is sent: outer spaces dropped, inner runs of spaces made one, and
 * kept within what the API accepts (80 characters, 8 different words). The result is also what
 * the screen quotes back, so a cut search is never described as the whole of what was typed.
 */
export function normalizeSearch(text: string): string {
  const words = [...new Set(text.slice(0, LOCATION_SEARCH_MAX_LENGTH).trim().split(/\s+/))];
  return words.slice(0, LOCATION_SEARCH_MAX_WORDS).join(" ");
}

/** The API's search rule: every word appears in the name or the address, in any letter case. */
export function matchesClinicSearch(clinic: Pick<ServiceLocationDto, "name" | "address">, search: string): boolean {
  const name = clinic.name.toLowerCase();
  const address = (clinic.address ?? "").toLowerCase();
  return search
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => name.includes(word.toLowerCase()) || address.includes(word.toLowerCase()));
}

/**
 * Path of one page of open clinics, for the given search and the previous page's cursor. `limit`
 * is left out for the API's own page size.
 */
export function clinicListPath({ search, cursor, limit }: { search: string; cursor?: string | null; limit?: number }): `/locations?${string}` {
  const params = new URLSearchParams({ openOnly: "true" });
  if (search) params.set("q", search);
  if (limit !== undefined) params.set("limit", String(limit));
  if (cursor) params.set("cursor", cursor);
  return `/locations?${params.toString()}`;
}

/**
 * Page sizes that re-read the first `shown` rows in as few requests as the API allows, e.g. 49
 * rows are one request and 250 are three. Used to bring the rows on screen up to date in place.
 */
export function refreshPageSizes(shown: number): number[] {
  const sizes: number[] = [];
  for (let left = shown; left > 0; left -= LOCATION_LIST_MAX_LIMIT) sizes.push(Math.min(left, LOCATION_LIST_MAX_LIMIT));
  return sizes;
}

/**
 * `unpaged` marks an answer from an API without search or paging: the rows are everything that
 * API will give, already searched here, so asking it again for "the first N rows" would not mean
 * the first N of these.
 */
export type ClinicPage = { locations: ServiceLocationDto[]; nextCursor: string | null; unpaged?: true };

/**
 * Reads a `GET /locations` body for the given search. An API from before search and paging sends
 * `locations` only, has no `hasMore`, and ignores `q`. Its answer is read as a last page and the
 * search is applied here, so the app never shows rows as matches that are not, and can still say
 * that nothing matches, while the API is the older of the two.
 */
export function readClinicPage(body: unknown, search: string): ClinicPage {
  const data = (typeof body === "object" && body !== null ? body : {}) as { locations?: unknown; hasMore?: unknown; nextCursor?: unknown };
  const listed: unknown[] = Array.isArray(data.locations) ? data.locations : [];
  // Anything that is not a clinic row is left out rather than trusted.
  const locations = listed.filter(
    (row): row is ServiceLocationDto =>
      typeof row === "object" && row !== null && typeof (row as ServiceLocationDto).id === "string" && typeof (row as ServiceLocationDto).name === "string",
  );
  if (!("hasMore" in data)) {
    return { locations: locations.filter((clinic) => matchesClinicSearch(clinic, search)), nextCursor: null, unpaged: true };
  }
  const nextCursor = data.hasMore === true && typeof data.nextCursor === "string" && data.nextCursor ? data.nextCursor : null;
  return { locations, nextCursor };
}

/**
 * The rows on screen plus the next page. A clinic that moved between two requests could come back
 * a second time; it is kept once, where it first appeared, so rows never jump or repeat.
 */
export function appendClinics(shown: ReadonlyArray<ServiceLocationDto>, page: ReadonlyArray<ServiceLocationDto>): ServiceLocationDto[] {
  const seen = new Set(shown.map((clinic) => clinic.id));
  const added = page.filter((clinic) => {
    if (seen.has(clinic.id)) return false;
    seen.add(clinic.id);
    return true;
  });
  return [...shown, ...added];
}

const clinics = (count: number) => (count === 1 ? "1 clinic" : `${count} clinics`);

export function noMatchesMessage(search: string): string {
  return `No clinics match "${search}".`;
}

/** Nothing to offer, because the only matches are clinics the visitor already has a ticket at. */
export function onlyOwnClinicsMessage(search: string): string {
  return `The only clinics matching "${search}" are ones you already have a ticket at.`;
}

/**
 * The line under the list, also read out by screen readers after a search or "Show more".
 * `count` is the rows offered, `hidden` the loaded rows left out because the visitor already has
 * a ticket there, and `added` the number of offered rows the last "Show more" brought in.
 */
export function clinicCountMessage({
  count,
  hasMore,
  search,
  added,
  hidden = 0,
}: {
  count: number;
  hasMore: boolean;
  search: string;
  added?: number;
  hidden?: number;
}): string {
  if (count === 0 && !hasMore) {
    if (hidden > 0) return search ? onlyOwnClinicsMessage(search) : "No other clinics are open right now.";
    return search ? noMatchesMessage(search) : "No clinics are open right now.";
  }
  const matching = search ? ` matching "${search}"` : "";
  const shown = hasMore
    ? `Showing the first ${clinics(count)}${matching}. More are available.`
    : `Showing ${count === 1 ? "" : "all "}${clinics(count)}${matching}.`;
  if (added === undefined) return shown;
  const loaded = added === 0 ? "No more clinics" : `${added} more ${added === 1 ? "clinic" : "clinics"}`;
  return `${loaded} loaded. ${shown}`;
}
