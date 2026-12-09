import {
  APP_PLATFORM_HEADER,
  APP_UPDATE_REQUIRED_CODE,
  APP_VERSION_HEADER,
  ApiErrorSchema,
  AppUpdateRequiredDetailsSchema,
} from "@qm/shared";

/**
 * "Update required" (QM-116, ADR-005). The phone app tells the API its version on every call; when
 * the API answers `426 APP_UPDATE_REQUIRED`, from any call, the app swaps every screen for "Update
 * required". The web app sends no version and never sees it: it is always current.
 *
 * Plain module (no React Native imports) so it can be unit-tested.
 */

/**
 * The headers to send, or null on web. `version` is the running JavaScript's `app.json` version
 * (Constants.expoConfig.version): an over-the-air update reports its own release, so a phone whose
 * native code is current gets past the minimum by updating over the air.
 */
export function appVersionHeaders(platform: string, version: string | null | undefined): Record<string, string> | null {
  if (platform !== "android" && platform !== "ios") return null;
  const v = version?.trim();
  if (!v) return null;
  return { [APP_VERSION_HEADER]: v, [APP_PLATFORM_HEADER]: platform };
}

export interface UpdateRequired {
  /** Where "Get the latest version" leads, or null when the API gave none. */
  updateUrl: string | null;
}

/** The one place the app remembers that it is too old. React reads it with useSyncExternalStore. */
export function createUpdateRequiredStore() {
  let current: UpdateRequired | null = null;
  let cleared = 0;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((listener) => listener());
  return {
    get: () => current,
    /**
     * How many times the screen was closed. The root layout keys the screens on it, so they load
     * afresh after Try again instead of keeping the error the refused call left behind.
     */
    clearedCount: () => cleared,
    /** First answer wins; later ones while the screen shows change nothing, so nothing re-renders in a loop. */
    set(next: UpdateRequired) {
      if (current) return;
      current = next;
      emit();
    },
    /** "Try again": the screens reload and the next call to the API decides afresh. */
    clear() {
      if (!current) return;
      current = null;
      cleared += 1;
      emit();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type UpdateRequiredStore = ReturnType<typeof createUpdateRequiredStore>;

/** An http(s) link from the API, or null. The app opens it, so nothing else is accepted. */
export function safeUpdateUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/** The update details if `res` is the API's "update required" answer, else null. Leaves `res` unread. */
export async function readUpdateRequired(res: Response): Promise<UpdateRequired | null> {
  if (res.status !== 426) return null;
  const body = ApiErrorSchema.safeParse(await res.clone().json().catch(() => null));
  if (!body.success || body.data.error.code !== APP_UPDATE_REQUIRED_CODE) return null;
  const details = AppUpdateRequiredDetailsSchema.partial().safeParse(body.data.error.details);
  return { updateUrl: details.success ? safeUpdateUrl(details.data.updateUrl) : null };
}

/** The parts of expo-updates "Try again" uses. */
export interface OverTheAirUpdates {
  isEnabled: boolean;
  checkForUpdateAsync(): Promise<{ isAvailable: boolean }>;
  fetchUpdateAsync(): Promise<{ isNew: boolean }>;
  reloadAsync(): Promise<void>;
}

/**
 * "Try again" on the "Update required" screen. If this build's channel has a newer over-the-air
 * update (ADR-004), download it and restart on it: the visitor asked, and the app can't be used
 * as it is. Otherwise, or if anything fails, clear the screen so the next call to the API decides.
 * The sign-in and ticket are untouched either way. Resolves "restarting" when the app is reloading.
 */
export async function tryAgain(updates: OverTheAirUpdates, store: Pick<UpdateRequiredStore, "clear">): Promise<"restarting" | "cleared"> {
  if (updates.isEnabled) {
    try {
      if ((await updates.checkForUpdateAsync()).isAvailable && (await updates.fetchUpdateAsync()).isNew) {
        await updates.reloadAsync();
        return "restarting";
      }
    } catch {
      // Update service unreachable or the update failed: carry on with the build we have.
    }
  }
  store.clear();
  return "cleared";
}

type FetchImpl =(input: string, init?: RequestInit) => Promise<Response>;

/**
 * Wraps the app's fetch: adds the version headers (none on web) and reports an "update required"
 * answer. The response still reaches the caller unchanged, so each screen's own error handling runs
 * as before underneath the "Update required" screen.
 */
export function withAppVersion(
  fetchImpl: FetchImpl,
  { headers, onUpdateRequired }: { headers: Record<string, string> | null; onUpdateRequired: (info: UpdateRequired) => void },
): FetchImpl {
  return async (input, init = {}) => {
    let request = init;
    if (headers) {
      const merged = new Headers(init.headers);
      for (const [key, value] of Object.entries(headers)) merged.set(key, value);
      request = { ...init, headers: merged };
    }
    const res = await fetchImpl(input, request);
    const info = await readUpdateRequired(res);
    if (info) onUpdateRequired(info);
    return res;
  };
}
