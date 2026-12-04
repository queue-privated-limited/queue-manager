/**
 * Compute a UTC-midnight `Date` representing the calendar date (`YYYY-MM-DD`)
 * in the given IANA timezone (for `@db.Date` columns).
 */
export function getLocationQueueDate(
  timeZone: string,
  now: Date = new Date(),
): Date {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);

  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  const day = parts.find((p) => p.type === "day")?.value;

  if (!year || !month || !day) {
    throw new Error(`Unable to format date for timezone: ${timeZone}`);
  }

  return new Date(`${year}-${month}-${day}T00:00:00.000Z`);
}
