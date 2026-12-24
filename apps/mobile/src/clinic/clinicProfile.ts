import type { ProfileDto, ProfileResponse, TextAlertChannel } from "@qm/shared";
import type { ApiClient } from "../api/qmApi";

/** The caller's /auth/me answer; null when it can't be read (an error, offline or an unexpected body). */
export async function loadProfile(api: Pick<ApiClient, "me">): Promise<ProfileResponse | null> {
  try {
    const res = await api.me.get();
    return res.ok ? res.data : null;
  } catch {
    return null;
  }
}

/**
 * The caller's profile from /auth/me, which carries the clinic's review status for its owner and
 * its operators (QM-81). Null when it can't be read, so the Clinic tab and the desk keep their
 * wording for an approved clinic (QM-135, QM-138).
 */
export async function loadClinicProfile(api: Pick<ApiClient, "me">): Promise<ProfileDto | null> {
  return (await loadProfile(api))?.user ?? null;
}

/**
 * QM-212: whether SMS alerts can be turned on, from /auth/me's `alerts`. Not when the API says
 * SMS isn't configured, predates the field, or the profile can't be read: the alerts switches stay
 * hidden, so no consent is asked for alerts that may never be sent.
 */
export function smsAlertsAvailable(profile: ProfileResponse | null): boolean {
  return profile?.alerts?.sms === true;
}

/**
 * QM-215: whether a walk-in can be asked for alerts, from /auth/me's `alerts.walkIn`: a text and the
 * desk code that must come first can both be sent. An older API doesn't say, and stores no consent.
 */
export function walkInAlertsAvailable(profile: ProfileResponse | null): boolean {
  return profile?.alerts?.walkIn === true;
}

/**
 * QM-222: the one text channel alerts use, from /auth/me's `alerts.channel`. Null when the API
 * predates the field or the profile can't be read; the copy then says "text message".
 */
export function alertChannel(profile: ProfileResponse | null): TextAlertChannel | null {
  return profile?.alerts?.channel ?? null;
}
