import { describe, expect, it } from "vitest";
import { MissedEntrySchema, QueueEntryDtoSchema } from "@qm/shared";
import { ENTRY_VIEWS, toMissedEntryDto, toQueueEntryDto, type EntryView, type QueueEntryRow } from "./entryDto";

const row: QueueEntryRow = {
  id: "qe_1",
  locationId: "loc_1",
  patientName: "Meera",
  gender: "FEMALE",
  age: 29,
  tokenNumber: 7,
  queueDate: new Date("2026-12-18T00:00:00.000Z"),
  entryType: "WALK_IN",
  status: "COMPLETED",
  smsConsent: true,
  notes: "Follow up in a week",
  notifiedAt: new Date("2026-12-18T05:00:00.000Z"),
  calledAt: new Date("2026-12-18T05:10:00.000Z"),
  completedAt: new Date("2026-12-18T05:30:00.000Z"),
  createdAt: new Date("2026-12-18T04:00:00.000Z"),
  updatedAt: new Date("2026-12-18T05:30:00.000Z"),
};
const context = { locationName: "Main Street Clinic", positionAhead: 2 };

describe("toQueueEntryDto (QM-189)", () => {
  it.each(Object.keys(ENTRY_VIEWS) as EntryView[])("sends exactly the %s view's fields, in order, as the shared contract", (view) => {
    const dto = toQueueEntryDto(view, row, context);
    expect(Object.keys(dto)).toEqual(ENTRY_VIEWS[view]);
    expect(QueueEntryDtoSchema.safeParse(dto).success).toBe(true);
  });

  it("formats the queue day and times, and takes the location name and place in line from the caller", () => {
    expect(toQueueEntryDto("deskAction", row, context)).toEqual({
      id: "qe_1",
      locationId: "loc_1",
      locationName: "Main Street Clinic",
      patientName: "Meera",
      gender: "FEMALE",
      age: 29,
      tokenNumber: 7,
      queueDate: "2026-12-18",
      entryType: "WALK_IN",
      status: "COMPLETED",
      positionAhead: 2,
      notes: "Follow up in a week",
      notifiedAt: "2026-12-18T05:00:00.000Z",
      completedAt: "2026-12-18T05:30:00.000Z",
      createdAt: "2026-12-18T04:00:00.000Z",
    });
  });

  it("sends null for unset times, and for a gender or age the row doesn't carry", () => {
    const { gender: _gender, age: _age, ...bare } = row;
    const dto = toQueueEntryDto("mine", { ...bare, notifiedAt: null, calledAt: null }, context);
    expect(dto).toMatchObject({ notifiedAt: null, calledAt: null });
    expect(toQueueEntryDto("desk", { ...bare, notifiedAt: null }, context)).toMatchObject({ gender: null, age: null, notifiedAt: null });
  });
});

describe("toMissedEntryDto", () => {
  it("sends the no-show with when it was missed", () => {
    const dto = toMissedEntryDto(row);
    expect(dto).toEqual({ id: "qe_1", tokenNumber: 7, patientName: "Meera", entryType: "WALK_IN", missedAt: "2026-12-18T05:30:00.000Z" });
    expect(MissedEntrySchema.safeParse(dto).success).toBe(true);
  });
});
