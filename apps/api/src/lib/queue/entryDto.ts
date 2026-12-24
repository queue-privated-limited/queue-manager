import type { EntryType, Gender, MissedEntry, QueueEntryDto, QueueStatus } from "@qm/shared";

/**
 * The one place a queue entry becomes the JSON a route answers with (QM-189). Every route that
 * returns an entry names its view; a view lists the fields it sends, in the order they appear.
 * The views keep each route's answer exactly as it was before this mapper (pinned by the routes'
 * tests); a field a client needs on another route is added to that view here.
 */
export const ENTRY_VIEWS = {
  /** `POST /queue/join`: the visitor's new (or replayed) ticket, with the consent stored (QM-212). */
  joined: [
    "id",
    "locationId",
    "locationName",
    "patientName",
    "tokenNumber",
    "queueDate",
    "entryType",
    "status",
    "positionAhead",
    "smsConsent",
    "notifiedAt",
    "createdAt",
  ],
  /** `GET /queue/my`: the visitor's own tickets, with their consent and call time (QM-57, QM-68). */
  mine: [
    "id",
    "locationId",
    "locationName",
    "patientName",
    "tokenNumber",
    "queueDate",
    "entryType",
    "status",
    "positionAhead",
    "smsConsent",
    "notifiedAt",
    "calledAt",
    "createdAt",
    "updatedAt",
  ],
  /** `POST /queue/{id}/cancel`. */
  cancelled: ["id", "locationId", "locationName", "queueDate", "tokenNumber", "patientName", "entryType", "status", "positionAhead", "createdAt"],
  /** The rows of `GET /queue/live`: what the desk shows, with a walk-in's phone confirmation (QM-215). */
  desk: ["id", "locationId", "locationName", "patientName", "gender", "age", "tokenNumber", "queueDate", "entryType", "status", "positionAhead", "phoneConfirmed", "notifiedAt", "createdAt"],
  /** `POST /queue/walk-in`: the desk row plus the consent stored (QM-212). */
  walkedIn: [
    "id",
    "locationId",
    "locationName",
    "patientName",
    "gender",
    "age",
    "tokenNumber",
    "queueDate",
    "entryType",
    "status",
    "positionAhead",
    "smsConsent",
    "notifiedAt",
    "createdAt",
  ],
  /** `PATCH /queue/{id}/status` and `POST /queue/call-next`: the desk row plus the visit's notes and end. */
  deskAction: [
    "id",
    "locationId",
    "locationName",
    "patientName",
    "gender",
    "age",
    "tokenNumber",
    "queueDate",
    "entryType",
    "status",
    "positionAhead",
    "notes",
    "notifiedAt",
    "completedAt",
    "createdAt",
  ],
} as const satisfies Record<string, ReadonlyArray<keyof QueueEntryDto>>;

export type EntryView = keyof typeof ENTRY_VIEWS;

/** A queue entry as the database holds it; each view needs only the columns it sends. */
export type QueueEntryRow = {
  id: string;
  locationId: string;
  patientName: string;
  gender: Gender | null;
  age: number | null;
  tokenNumber: number;
  queueDate: Date;
  entryType: EntryType;
  status: QueueStatus;
  smsConsent: boolean;
  notes: string | null;
  notifiedAt: Date | null;
  calledAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

/**
 * What the entry row doesn't hold: the location's name and the entry's place in line; and, for the
 * desk, a walk-in's phone confirmation (`walkInPhoneConfirmed`; left out of the JSON when undefined).
 */
export type EntryContext = { locationName: string; positionAhead: number; phoneConfirmed?: boolean };

type RowKey<V extends EntryView> = Extract<(typeof ENTRY_VIEWS)[V][number], keyof QueueEntryRow>;

/** A queue date column holds midnight UTC of the location's day; the API sends the day. */
export const toQueueDateString = (date: Date): string => date.toISOString().slice(0, 10);

const iso = (date: Date | null | undefined): string | null => date?.toISOString() ?? null;

export function toQueueEntryDto<V extends EntryView>(
  view: V,
  row: Pick<QueueEntryRow, RowKey<V>>,
  { locationName, positionAhead, phoneConfirmed }: EntryContext,
): QueueEntryDto {
  const r = row as Partial<QueueEntryRow>;
  const value: Record<keyof QueueEntryDto, () => unknown> = {
    id: () => r.id,
    locationId: () => r.locationId,
    locationName: () => locationName,
    patientName: () => r.patientName,
    gender: () => r.gender,
    age: () => r.age,
    tokenNumber: () => r.tokenNumber,
    queueDate: () => toQueueDateString(r.queueDate as Date),
    entryType: () => r.entryType,
    status: () => r.status,
    positionAhead: () => positionAhead,
    smsConsent: () => r.smsConsent,
    phoneConfirmed: () => phoneConfirmed,
    notes: () => r.notes,
    notifiedAt: () => iso(r.notifiedAt),
    calledAt: () => iso(r.calledAt),
    completedAt: () => iso(r.completedAt),
    createdAt: () => (r.createdAt as Date).toISOString(),
    updatedAt: () => (r.updatedAt as Date).toISOString(),
  };
  const fields: ReadonlyArray<keyof QueueEntryDto> = ENTRY_VIEWS[view];
  return Object.fromEntries(fields.map((field) => [field, value[field]()])) as QueueEntryDto;
}

/** A no-show from today, as `GET /queue/live` lists it (QM-64); missed when last updated. */
export function toMissedEntryDto(row: Pick<QueueEntryRow, "id" | "tokenNumber" | "patientName" | "entryType" | "updatedAt">): MissedEntry {
  return {
    id: row.id,
    tokenNumber: row.tokenNumber,
    patientName: row.patientName,
    entryType: row.entryType,
    missedAt: row.updatedAt.toISOString(),
  };
}
