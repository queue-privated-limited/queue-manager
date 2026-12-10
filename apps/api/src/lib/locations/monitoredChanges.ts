/**
 * QM-81 (ADR-007): the changes to a location the founder is told about. Visitors see a location's
 * name, address, time zone, open switch and alert threshold. The first three describe the clinic, so
 * changing them after approval could make it pass for another (accepted risk: it is visible at
 * once). Each change gets an audit row with the old and new value, and the founder is emailed. The
 * open switch and the alert threshold are operational: they change daily and can't make a clinic pass
 * for another one, so they are recorded only in the `LOCATION_UPDATED` row.
 *
 * The founder's `review-clinics list` reads these rows back, so an email the cap dropped loses nothing.
 */
export const MONITORED_LOCATION_FIELDS = ["name", "address", "timezone"] as const;
export type MonitoredLocationField = (typeof MONITORED_LOCATION_FIELDS)[number];

/** One audit action per field. A name change keeps the QM-81 threat model's `LOCATION_RENAMED`. */
export const LOCATION_CHANGE_ACTIONS: Record<MonitoredLocationField, string> = {
  name: "LOCATION_RENAMED",
  address: "LOCATION_ADDRESS_CHANGED",
  timezone: "LOCATION_TIMEZONE_CHANGED",
};

/** What `review-clinics list` shows under "location changes": a new location, and each change above. */
export const LOCATION_CREATED_ACTION = "LOCATION_CREATED";
export const MONITORED_LOCATION_ACTIONS = [LOCATION_CREATED_ACTION, ...Object.values(LOCATION_CHANGE_ACTIONS)];

export type LocationFieldChange = { field: MonitoredLocationField; from: string | null; to: string | null };

/** The monitored fields a PATCH actually changes, with their old and new values. */
export function monitoredChanges(
  existing: Record<MonitoredLocationField, string | null>,
  update: Partial<Record<MonitoredLocationField, string | null | undefined>>,
): LocationFieldChange[] {
  return MONITORED_LOCATION_FIELDS.flatMap((field) => {
    const to = update[field];
    return to !== undefined && to !== existing[field] ? [{ field, from: existing[field], to }] : [];
  });
}
