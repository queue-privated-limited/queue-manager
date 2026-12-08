/**
 * Where a form shows its errors after a failed submit (QM-96). A field's error goes under the
 * field; an error that belongs to no field goes right above the submit button, where the person
 * is looking after tapping it, instead of at the top of a form that may be scrolled out of view.
 *
 * `order` lists the error keys top to bottom as the form shows them, with the form error's key
 * just before the button. The first one with a message is the one to scroll into view.
 */
export function firstShownError<K extends string>(
  errors: Readonly<Partial<Record<string, string | null | undefined>>>,
  order: readonly K[],
): K | null {
  return order.find((key) => Boolean(errors[key])) ?? null;
}
