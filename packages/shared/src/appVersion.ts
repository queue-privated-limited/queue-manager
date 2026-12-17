import { z } from "zod";

/**
 * Minimum app version (QM-116). The phone app sends its version and platform on every API call;
 * the web app sends neither (it is always current). A phone app older than the API's
 * MIN_APP_VERSION gets `426` with this error code. The version is used for that check only,
 * never for access decisions.
 */
export const APP_VERSION_HEADER = "X-App-Version";
export const APP_PLATFORM_HEADER = "X-App-Platform";
export const APP_UPDATE_REQUIRED_CODE = "APP_UPDATE_REQUIRED";
/**
 * On the `426`: where "Get the latest version" leads (http(s); absent when none is configured).
 * The app decides from the status and this header alone, without reading the body (QM-118).
 */
export const APP_UPDATE_URL_HEADER = "X-App-Update-Url";
export const AppUpdateRequiredDetailsSchema = z.object({
  minVersion: z.string(),
  /** Where "Get the latest version" leads. Absent when the API has none configured. */
  updateUrl: z.string().url().optional(),
});
export type AppUpdateRequiredDetails = z.infer<typeof AppUpdateRequiredDetailsSchema>;
