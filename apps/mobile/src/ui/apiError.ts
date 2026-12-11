/** The API's error code and message (`{ error: { code, message } }`), with the fallback message when there isn't one. */
export async function readApiError(res: Response, fallback: string): Promise<{ code: string | null; message: string }> {
  try {
    const body = (await res.json()) as { error?: { code?: unknown; message?: string } } | null;
    const code = body?.error?.code;
    return { code: typeof code === "string" ? code : null, message: body?.error?.message || fallback };
  } catch {
    return { code: null, message: fallback };
  }
}

/** The API's error message (`{ error: { message } }`), or the fallback when there isn't one. */
export async function readApiErrorMessage(res: Response, fallback: string): Promise<string> {
  return (await readApiError(res, fallback)).message;
}
