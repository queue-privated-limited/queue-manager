import { z } from "zod";

function isValidIanaTimeZone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const CreateLocationRequestSchema = z.object({
  name: z.string().trim().min(2).max(120),
  address: z.string().trim().min(2).max(255).optional(),
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .refine(isValidIanaTimeZone, "Invalid IANA timezone")
    .default("Asia/Kolkata"),
  isQueueOpen: z.boolean().default(true),
  notifyThreshold: z.number().int().min(1).max(20).default(2),
});
export type CreateLocationRequest = z.infer<typeof CreateLocationRequestSchema>;

export const UpdateLocationRequestSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    address: z.string().trim().min(2).max(255).nullable().optional(),
    timezone: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .refine(isValidIanaTimeZone, "Invalid IANA timezone")
      .optional(),
    isQueueOpen: z.boolean().optional(),
    notifyThreshold: z.number().int().min(1).max(20).optional(),
  })
  .refine((data) => Object.values(data).some((v) => v !== undefined), {
    message: "At least one field must be provided for update",
  });
export type UpdateLocationRequest = z.infer<typeof UpdateLocationRequestSchema>;

export const ServiceLocationSchema = z.object({
  id: z.string(),
  organizationId: z.string(),
  name: z.string(),
  address: z.string().nullable(),
  timezone: z.string(),
  isQueueOpen: z.boolean(),
  /** Ended with "Close day" (QM-67): no joins until the location's next queue day, or a reopen. */
  closedForToday: z.boolean(),
  notifyThreshold: z.number().int(),
  createdAt: z.string().datetime(),
});
export type ServiceLocationDto = z.infer<typeof ServiceLocationSchema>;

/** Creating, reading and updating one location answer with it (QM-189). */
export const LocationResponseSchema = z.object({ location: ServiceLocationSchema });
export type LocationResponse = z.infer<typeof LocationResponseSchema>;

/** Postgres refuses U+0000 in text, so it is turned away here instead of failing in the query. */
const hasNoNul = (value: string) => !value.includes("\u0000");

/** `GET /locations` paging and search bounds (QM-86). */
export const LOCATION_LIST_DEFAULT_LIMIT = 20;
export const LOCATION_LIST_MAX_LIMIT = 100;
export const LOCATION_SEARCH_MAX_LENGTH = 80;
/** Each word is one more pair of pattern matches in the query, so the count is capped too. */
export const LOCATION_SEARCH_MAX_WORDS = 8;
export const LOCATION_CURSOR_MAX_LENGTH = 1024;

/**
 * Query string of `GET /locations` (QM-86). Parse `Object.fromEntries(url.searchParams)`.
 * - `q`: words to look for in the name or address; every word must match. The words are passed
 *   on as typed: the query matches them in any letter case. More than 80 characters, or more than
 *   8 different words, is refused rather than cut short, so a result always answers all of `q`.
 * - `limit`: page size. Out-of-range or unreadable values are brought into range rather than
 *   refused, as they were before paging existed.
 * - `cursor`: `nextCursor` of the previous page, passed back unchanged.
 */
export const LocationListQuerySchema = z.object({
  q: z
    .string()
    .trim()
    .max(LOCATION_SEARCH_MAX_LENGTH)
    .refine(hasNoNul, "Must not contain a NUL character")
    .optional()
    .transform((value) => (value ? [...new Set(value.split(/\s+/))] : []))
    .refine((words) => words.length <= LOCATION_SEARCH_MAX_WORDS, `At most ${LOCATION_SEARCH_MAX_WORDS} different words`),
  limit: z
    .string()
    .optional()
    .transform((value) => {
      const parsed = value && value.trim() !== "" ? Number(value) : LOCATION_LIST_DEFAULT_LIMIT;
      if (!Number.isFinite(parsed)) return LOCATION_LIST_DEFAULT_LIMIT;
      return Math.min(Math.max(Math.trunc(parsed), 1), LOCATION_LIST_MAX_LIMIT);
    }),
  cursor: z.string().min(1).max(LOCATION_CURSOR_MAX_LENGTH).optional(),
  openOnly: z
    .string()
    .optional()
    .transform((value) => value === "true"),
  mine: z
    .string()
    .optional()
    .transform((value) => value === "true"),
  organizationId: z
    .string()
    .max(64)
    .refine(hasNoNul, "Must not contain a NUL character")
    .optional()
    .transform((value) => value || undefined),
});
export type LocationListQuery = z.infer<typeof LocationListQuerySchema>;

export const LocationListResponseSchema = z.object({
  locations: z.array(ServiceLocationSchema),
  /** True when a further page exists for the same filters. */
  hasMore: z.boolean(),
  /** Send back as `cursor` to get the next page; null on the last page. */
  nextCursor: z.string().nullable(),
});
export type LocationListResponse = z.infer<typeof LocationListResponseSchema>;
