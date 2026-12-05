/** One outgoing email (QM-56). */
export type EmailMessage = { to: string; subject: string; text: string; html: string };

export type EmailResult = { ok: true; id?: string } | { ok: false; error: string };

/**
 * Send an email through Resend's HTTP API (no SDK needed). Configured with RESEND_API_KEY and
 * EMAIL_FROM (e.g. "Queue Manager <no-reply@yourdomain>"). Never throws: callers decide what
 * a failure means, and the result never contains the message body.
 */
export async function sendEmail(message: EmailMessage): Promise<EmailResult> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!apiKey || !from) return { ok: false, error: "EMAIL_NOT_CONFIGURED" };

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [message.to], subject: message.subject, text: message.text, html: message.html }),
      // Don't hold a socket forever if Resend hangs.
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { ok: false, error: `EMAIL_PROVIDER_HTTP_${res.status}` };
    const body = (await res.json().catch(() => ({}))) as { id?: string };
    return { ok: true, id: body.id };
  } catch {
    return { ok: false, error: "EMAIL_PROVIDER_UNREACHABLE" };
  }
}
