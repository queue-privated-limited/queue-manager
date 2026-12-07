import { LOCATION_LIST_MAX_LIMIT, LOCATION_SEARCH_MAX_LENGTH, type ServiceLocationDto } from "@qm/shared";

/** How long typing must pause before the search is sent (QM-86). */
export const CLINIC_SEARCH_DEBOUNCE_MS = 350;

/** What the visitor typed, as it is sent: outer spaces dropped, inner runs of spaces made one. */
export function normalizeSearch(text: string): string {
  return text.trim().replace(/\s+/g, " ").slice(0, LOCATION_SEARCH_MAX_LENGTH).trim();
}

/**
 * Path of one page of open clinics, for the given search and the previous page's cursor. `limit`
 * is left out for the API's own page size.
 */
export function clinicListPath({ search, cursor, limit }: { search: string; cursor?: string | null; limit?: number }): string {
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

export type ClinicPage = { locations: ServiceLocationDto[]; nextCursor: string | null };

/**
 * Reads a `GET /locations` body. An API from before paging sends `locations` only; that is read
 * as a last page, so the app keeps working while the API is the older of the two.
 */
export function readClinicPage(body: unknown): ClinicPage {
  const data = (body ?? {}) as { locations?: unknown; hasMore?: unknown; nextCursor?: unknown };
  const locations = Array.isArray(data.locations) ? (data.locations as ServiceLocationDto[]) : [];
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

/**
 * The line under the list, also read out by screen readers after a search or "Show more".
 * `added` is the number of rows the last "Show more" brought in.
 */
export function clinicCountMessage({
  count,
  hasMore,
  search,
  added,
}: {
  count: number;
  hasMore: boolean;
  search: string;
  added?: number;
}): string {
  if (count === 0 && !hasMore) return search ? noMatchesMessage(search) : "No clinics are open right now.";
  const matching = search ? ` matching "${search}"` : "";
  const shown = hasMore
    ? `Showing the first ${clinics(count)}${matching}. More are available.`
    : `Showing ${count === 1 ? "" : "all "}${clinics(count)}${matching}.`;
  if (added === undefined) return shown;
  const loaded = added === 0 ? "No more clinics" : `${added} more ${added === 1 ? "clinic" : "clinics"}`;
  return `${loaded} loaded. ${shown}`;
}
