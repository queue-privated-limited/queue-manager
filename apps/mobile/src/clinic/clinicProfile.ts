import type { ProfileDto } from "@qm/shared";
import type { ApiClient } from "../api/qmApi";

/**
 * The caller's profile from /auth/me, which carries the clinic's review status for its owner and
 * its operators (QM-81). Null when it can't be read (an error, offline or an unexpected body), so
 * the Clinic tab and the desk keep their wording for an approved clinic (QM-135, QM-138).
 */
export async function loadClinicProfile(api: Pick<ApiClient, "me">): Promise<ProfileDto | null> {
  try {
    const res = await api.me.get();
    return res.ok ? res.data.user : null;
  } catch {
    return null;
  }
}
