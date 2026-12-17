import { NextResponse } from "next/server";
import type { ZodType } from "zod";
import type { ApiError } from "@qm/shared";

/**
 * Standardized JSON error response: the `ApiErrorSchema` envelope from @qm/shared.
 */
export function apiError(
  status: number,
  code: string,
  message: string,
  details?: unknown,
): NextResponse {
  const body: ApiError = {
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
    },
  };
  return NextResponse.json(body, { status });
}

/** The answers a refused resource gets (QM-130, QM-150): each says only that nothing was found. */
export const NOT_FOUND_MESSAGES = {
  ENTRY_NOT_FOUND: "Queue entry not found",
  LOCATION_NOT_FOUND: "Service location not found",
} as const;

export type NotFoundCode = keyof typeof NOT_FOUND_MESSAGES;

export function notFound(code: NotFoundCode): NextResponse {
  return apiError(404, code, NOT_FOUND_MESSAGES[code]);
}

/**
 * Parse and validate a JSON request body against a Zod schema.
 */
export async function parseJsonBody<T>(
  request: Request,
  schema: ZodType<T>,
): Promise<{ ok: true; data: T } | { ok: false; response: NextResponse }> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return {
      ok: false,
      response: apiError(400, "INVALID_JSON", "Request body must be valid JSON"),
    };
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      response: apiError(
        400,
        "VALIDATION_ERROR",
        "Invalid request payload",
        parsed.error.flatten(),
      ),
    };
  }

  return { ok: true, data: parsed.data };
}
