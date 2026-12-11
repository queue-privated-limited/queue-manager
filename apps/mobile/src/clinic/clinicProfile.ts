import { ProfileDtoSchema, type ProfileDto } from "@qm/shared";

/**
 * The caller's profile from /auth/me, which carries the clinic's review status for its owner and
 * its operators (QM-81). Null when it can't be read (an error, offline or an unexpected body), so
 * the Clinic tab and the desk keep their wording for an approved clinic (QM-135, QM-138).
 */
export async function loadClinicProfile(authFetch: (path: string) => Promise<Response>): Promise<ProfileDto | null> {
  try {
    const res = await authFetch(`/auth/me`);
    if (!res.ok) return null;
    const body = (await res.json()) as { user?: unknown } | null;
    const parsed = ProfileDtoSchema.safeParse(body?.user);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
