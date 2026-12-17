import { createRef, useRef, useState, type ComponentRef, type RefObject } from "react";
import type { View } from "react-native";
import type { ApiRefusal, ApiResult } from "../api/qmApi";
import { fieldErrors, type Issue } from "./fieldErrors";
import { firstShownError, withoutFieldError } from "./formErrors";

/**
 * One submit of a form (QM-192), as the sign-in, sign-up, password and email-confirmation screens
 * do it: check the values on the device, send them once, then show what came back. The screen
 * keeps its fields and says what each answer means; the sequence lives here.
 */

/** A form's errors by key: a field's name, or the screen's key for the error above the button. */
export type FormErrors<K extends string> = Partial<Record<K, string>>;

/** What the client check found: the request to send, or the errors to show instead. */
export type Checked<Input, K extends string> = { ok: true; input: Input } | { ok: false; errors: FormErrors<K> };

/**
 * What a handler returns: the errors to show, which also counts a failed submit (`failure`), so
 * the first one is scrolled into view and announced. An empty object counts it with no error to
 * show, for a screen that shows the answer its own way. Nothing leaves the errors clear and the
 * count alone.
 */
export type Shown<K extends string> = FormErrors<K> | void;

export type Submission<Input, Data, K extends string> = {
  /** The client check, run after the errors are cleared and before anything is sent. */
  check: () => Checked<Input, K>;
  send: (input: Input) => Promise<ApiResult<Data>>;
  /** It and `refused` run inside the attempt, so a throw in either is reported like a lost connection, as before. */
  succeeded: (res: Extract<ApiResult<Data>, { ok: true }>, input: Input) => Shown<K> | Promise<Shown<K>>;
  refused: (refusal: ApiRefusal, input: Input) => Shown<K>;
  /** The request never got an answer (or the answer broke the contract, QM-189). */
  offline: () => Shown<K>;
};

/** The usual copy for a request that never got an answer. */
export const NO_CONNECTION_MESSAGE = "No connection. Check your internet and try again.";

/** What a shared Zod schema offers here; structural, so the app needn't depend on zod itself. */
type RequestSchema<Input> = {
  safeParse(values: unknown): { success: true; data: Input } | { success: false; error: { issues: ReadonlyArray<Issue> } };
};

/**
 * The shared schema's check of a form's values. A refusal shows app copy, not the schema's
 * messages: `invalid` gets the first message per field (`fieldErrors`) and every issue.
 */
export function checkWith<Input, K extends string>(
  schema: RequestSchema<Input>,
  values: unknown,
  invalid: (byField: Record<string, string>, issues: ReadonlyArray<Issue>) => FormErrors<K>,
): Checked<Input, K> {
  const parsed = schema.safeParse(values);
  if (parsed.success) return { ok: true, input: parsed.data };
  return { ok: false, errors: invalid(fieldErrors(parsed.error.issues), parsed.error.issues) };
}

/** The state a submit writes; React state in the hook, plain functions in a test. */
export type SubmissionState<K extends string> = {
  /** Enter (onSubmitEditing) bypasses the disabled button, so this guards against double submits. */
  inFlight: { current: boolean };
  setErrors: (errors: FormErrors<K>) => void;
  setSubmitting: (submitting: boolean) => void;
  countFailure: () => void;
};

/** One submit, start to finish. Does nothing while an earlier one is in flight. */
export async function runSubmission<Input, Data, K extends string>(
  state: SubmissionState<K>,
  submission: Submission<Input, Data, K>,
): Promise<void> {
  if (state.inFlight.current) return;
  const show = (shown: Shown<K>) => {
    if (!shown) return;
    state.setErrors(shown);
    state.countFailure();
  };
  state.setErrors({});
  const checked = submission.check();
  if (!checked.ok) {
    show(checked.errors);
    return;
  }

  state.inFlight.current = true;
  state.setSubmitting(true);
  try {
    const res = await submission.send(checked.input);
    show(res.ok ? await submission.succeeded(res, checked.input) : submission.refused(res, checked.input));
  } catch {
    show(submission.offline());
  } finally {
    state.inFlight.current = false;
    state.setSubmitting(false);
  }
}

type Block = RefObject<ComponentRef<typeof View> | null>;

/**
 * A form's errors, submitting flag and failure count, and its submit (`runSubmission`). `order`
 * lists the error keys top to bottom as the form shows them, the error above the button last
 * (QM-96); `refs` holds a block for each, for the field's `containerRef` or the form error's view,
 * and `revealTarget` is `RevealFirstError`'s target: the first error shown, and its text.
 */
export function useFormSubmission<K extends string>(order: readonly K[]) {
  const [errors, setErrors] = useState<FormErrors<K>>({});
  const [submitting, setSubmitting] = useState(false);
  // Counts failed submits: each one scrolls its first error into view and announces it (QM-96).
  const [failure, setFailure] = useState(0);
  const inFlight = useRef(false);
  const [refs] = useState(() => Object.fromEntries(order.map((key) => [key, createRef()])) as Record<K, Block>);

  return {
    errors,
    submitting,
    failure,
    refs,
    /** The field's error goes once the person edits it (QM-114). */
    clearError: (key: K) => setErrors((current) => withoutFieldError(current, key)),
    submit: <Input, Data>(submission: Submission<Input, Data, K>) =>
      runSubmission(
        { inFlight, setErrors, setSubmitting, countFailure: () => setFailure((n) => n + 1) },
        submission,
      ),
    revealTarget: () => {
      const key = firstShownError(errors, order);
      return key ? { node: refs[key].current, message: errors[key] ?? "" } : null;
    },
  };
}
