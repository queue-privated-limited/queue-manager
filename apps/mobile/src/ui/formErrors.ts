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

/**
 * A field's error once the person edits that field (QM-114): it goes, so a corrected value isn't
 * left under a message that no longer applies. The next submit checks it again. Other fields'
 * errors and the form error stay until then. Returns `errors` itself when the field had no error,
 * so a form that calls this on every keystroke doesn't re-render for nothing.
 */
export function withoutFieldError<E extends Readonly<Partial<Record<string, string | null | undefined>>>>(
  errors: E,
  key: keyof E & string,
): E {
  if (!errors[key]) return errors;
  const { [key]: _dropped, ...rest } = errors;
  return rest as E;
}
