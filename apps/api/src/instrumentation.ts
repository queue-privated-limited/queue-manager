import * as Sentry from "@sentry/nextjs";
import { sentryOptions } from "./lib/observability/sentry";

/** Error tracking (QM-66): starts Sentry on the server when SENTRY_DSN is set. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const options = sentryOptions();
  if (options) Sentry.init(options);
}

/** Unhandled errors in route handlers. A no-op when Sentry wasn't started. */
export const onRequestError = Sentry.captureRequestError;
