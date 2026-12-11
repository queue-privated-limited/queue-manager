/**
 * What the desk does when the server says an operator may no longer run a location (QM-67).
 * Kept apart from the hook and the screen so the decisions can be tested on their own.
 */

/** What the live sync does after the screen has checked a "no access" signal. */
export type AccessLostOutcome = "retry" | "stop";

/** The banner's state: which location was lost, and the selection it was shown on. */
export type AccessLostBanner = { lostId: string; shownFor: string | null };

/**
 * Only the API's own refusal can mean the assignment is gone: `404 LOCATION_NOT_FOUND`, which
 * since QM-130 is also its answer for a location the user may no longer manage, or `403
 * FORBIDDEN` from an API older than that. Any other 403 or 404 (a proxy, a firewall) says
 * nothing about it.
 */
export function isRevocation(status: number, errorCode: string | null | undefined): boolean {
  return (status === 403 && errorCode === "FORBIDDEN") || (status === 404 && errorCode === "LOCATION_NOT_FOUND");
}

/**
 * `assignedIds` is the freshly reloaded list of the operator's locations, or null when it could
 * not be loaded. Sync stops only when that list confirms the location is gone.
 */
export function accessLostOutcome(lostId: string, assignedIds: readonly string[] | null): AccessLostOutcome {
  return assignedIds !== null && !assignedIds.includes(lostId) ? "stop" : "retry";
}

/** The selection after the locations reload: unchanged while still assigned, else the first. */
export function nextSelectedLocationId(previous: string | null, assignedIds: readonly string[]): string | null {
  return previous !== null && assignedIds.includes(previous) ? previous : (assignedIds[0] ?? null);
}

/** The banner stays until the operator picks another location or the lost one is theirs again. */
export function accessLostBannerVisible(
  banner: AccessLostBanner | null,
  selectedId: string | null,
  assignedIds: readonly string[],
): boolean {
  return banner !== null && banner.shownFor === selectedId && !assignedIds.includes(banner.lostId);
}

/** The API's error code from a failed response; null when the body isn't the API's. */
export async function readErrorCode(res: Pick<Response, "json">): Promise<string | null> {
  try {
    const body = (await res.json()) as { error?: { code?: unknown } } | null;
    return typeof body?.error?.code === "string" ? body.error.code : null;
  } catch {
    return null;
  }
}

/**
 * Asks the screen whether the location is really gone. With no screen to ask, or one that fails
 * to answer, nothing confirmed the loss, so the answer is "retry".
 */
export async function askAccessLost(
  ask: (() => AccessLostOutcome | Promise<AccessLostOutcome>) | undefined,
): Promise<AccessLostOutcome> {
  try {
    return (await ask?.()) ?? "retry";
  } catch {
    return "retry";
  }
}

/**
 * The `onAccessLost` the live sync gets: the screen's own check, read through `current` so the
 * latest one is used, or none at all when the screen has none (a visitor's). With none, a stream
 * refused with `404 LOCATION_NOT_FOUND` stays "nothing to listen to" rather than an outage (QM-130).
 */
export function accessLostCheck(
  screenChecks: boolean,
  current: () => (() => AccessLostOutcome | Promise<AccessLostOutcome>) | undefined,
): (() => AccessLostOutcome | Promise<AccessLostOutcome>) | undefined {
  return screenChecks ? () => current()?.() ?? "retry" : undefined;
}

/**
 * What a desk action (Call next, a walk-in, a status change, Close day, Reopen) shows when the API
 * refuses it (QM-149). Since QM-130 a location the operator lost answers like an unknown one, and
 * the status route answers its entries as `404 ENTRY_NOT_FOUND`. Such a refusal runs the same check
 * as the live stream: once that confirms the loss, it puts up the access-lost line and the action
 * shows nothing of its own (null). Otherwise, or for any other refusal, the API's message.
 */
export async function deskRefusalMessage(
  status: number,
  error: { code: string | null; message: string },
  check: (() => AccessLostOutcome | Promise<AccessLostOutcome>) | undefined,
): Promise<string | null> {
  const mayBeLost = isRevocation(status, error.code) || (status === 404 && error.code === "ENTRY_NOT_FOUND");
  return mayBeLost && (await askAccessLost(check)) === "stop" ? null : error.message;
}

export function accessLostMessage(locationName: string | undefined): string {
  return `You no longer have access to ${locationName ?? "this location"}. Ask your provider if this is a mistake.`;
}
