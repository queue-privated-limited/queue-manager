/**
 * What the Profile phone field and its message show once a save finishes (QM-115).
 *
 * `sent` is the field's text when Save was pressed, `current` its text now and `saved` the
 * number the API stored. If the person edited the field while it said "Saving...", the edit
 * is kept and the message names the number that was saved, so "Phone number saved." is never
 * shown next to a number that wasn't.
 */
export function phoneSaveResult(input: { sent: string; current: string; saved: string | null }): {
  phone: string;
  message: string;
} {
  const { sent, current } = input;
  const saved = input.saved ?? "";
  if (current === sent || current.trim() === saved) {
    return { phone: saved, message: "Phone number saved." };
  }
  const savedLabel = saved || "your number";
  const edited = current.trim();
  return {
    phone: current,
    message: edited
      ? `Saved ${savedLabel}. Press Save phone to save ${edited}.`
      : `Saved ${savedLabel}. The number you entered since then isn't saved.`,
  };
}
