/**
 * A clinic's queue day runs from 04:00 to 04:00 local time (QM-62), not midnight to midnight, so a
 * clinic running late keeps serving its queue past midnight. Tokens taken between 00:00 and 04:00
 * belong to the previous day. (On a DST change night the boundary can shift by an hour; India has
 * no DST.)
 */
export const QUEUE_DAY_START_HOUR = 4;

/**
 * Compute a UTC-midnight `Date` representing the location's current queue day (`YYYY-MM-DD`)
 * in the given IANA timezone (for `@db.Date` columns).
 */
export function getLocationQueueDate(
  timeZone: string,
  now: Date = new Date(),
): Date {
  const shifted = new Date(now.getTime() - QUEUE_DAY_START_HOUR * 60 * 60 * 1000);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(shifted);

  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  const day = parts.find((p) => p.type === "day")?.value;

  if (!year || !month || !day) {
    throw new Error(`Unable to format date for timezone: ${timeZone}`);
  }

  return new Date(`${year}-${month}-${day}T00:00:00.000Z`);
}
