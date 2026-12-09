import { afterEach, describe, expect, it, vi } from "vitest";
import { buildOperatorInviteEmail } from "./operatorInvite";
import { buildPasswordResetEmail, passwordResetLink } from "./passwordReset";
import { sendEmail } from "./resend";
import { buildSignupConfirmationEmail } from "./signupConfirmation";

const ENV = { ...process.env };
afterEach(() => {
  process.env = { ...ENV };
  vi.restoreAllMocks();
});

const message = { to: "rohit@example.com", subject: "Reset", text: "plain", html: "<p>html</p>" };

// QM-56: password reset emails go out through Resend's HTTP API.
describe("sendEmail (Resend)", () => {
  it("posts the message to Resend with the API key and sender", async () => {
    process.env.RESEND_API_KEY = "re_test_key";
    process.env.EMAIL_FROM = "Queue Manager <no-reply@example.com>";
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

    expect(await sendEmail(message)).toEqual({ ok: true, id: "email_1" });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.resend.com/emails");
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer re_test_key");
    expect(JSON.parse(String(init?.body))).toEqual({
      from: "Queue Manager <no-reply@example.com>",
      to: ["rohit@example.com"],
      subject: "Reset",
      text: "plain",
      html: "<p>html</p>",
    });
  });

  it("does nothing and reports NOT_CONFIGURED without a key or sender", async () => {
    delete process.env.RESEND_API_KEY;
    process.env.EMAIL_FROM = "no-reply@example.com";
    const fetchMock = vi.spyOn(globalThis, "fetch");
    expect(await sendEmail(message)).toEqual({ ok: false, error: "EMAIL_NOT_CONFIGURED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports Resend's refusal without throwing", async () => {
    process.env.RESEND_API_KEY = "re_test_key";
    process.env.EMAIL_FROM = "no-reply@example.com";
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 422 }));
    expect(await sendEmail(message)).toEqual({ ok: false, error: "EMAIL_PROVIDER_HTTP_422" });
  });
});

describe("password reset email", () => {
  it("links to the web app's reset screen with the token", () => {
    process.env.WEB_APP_URL = "https://app.example.com/";
    expect(passwordResetLink("abc123token")).toBe("https://app.example.com/reset-password?token=abc123token");
  });

  it("builds no link or email when WEB_APP_URL isn't set (no fallback to another app)", () => {
    delete process.env.WEB_APP_URL;
    expect(passwordResetLink("abc123token")).toBeNull();
    expect(buildPasswordResetEmail({ to: "rohit@example.com", token: "abc123token" })).toBeNull();
  });

  it("puts the link in the body, says when it expires, and keeps the token out of the subject", () => {
    process.env.WEB_APP_URL = "https://app.example.com";
    const email = buildPasswordResetEmail({ to: "rohit@example.com", token: "abc123token" })!;
    expect(email.to).toBe("rohit@example.com");
    expect(email.subject).not.toContain("abc123token");
    for (const body of [email.text, email.html]) {
      expect(body).toContain("https://app.example.com/reset-password?token=abc123token");
      expect(body).toMatch(/15 minutes/);
    }
    // No user-supplied text: accounts aren't email-verified, so the greeting is generic.
    expect(email.text.startsWith("Hi,\n")).toBe(true);
  });
});

// QM-67: an invited operator sets their own password from an emailed link.
describe("operator invite email", () => {
  it("links to the set-password screen, says the link lasts 72 hours, and keeps the token out of the subject", () => {
    process.env.WEB_APP_URL = "https://app.example.com";
    const email = buildOperatorInviteEmail({ to: "desk@clinic.example", token: "abc123token" })!;
    expect(email.to).toBe("desk@clinic.example");
    expect(email.subject).not.toContain("abc123token");
    expect(email.text).toContain("https://app.example.com/reset-password?token=abc123token&invite=1");
    expect(email.html).toContain("https://app.example.com/reset-password?token=abc123token&amp;invite=1");
    for (const body of [email.text, email.html]) expect(body).toMatch(/72 hours/);
  });

  it("builds no email when WEB_APP_URL isn't set", () => {
    delete process.env.WEB_APP_URL;
    expect(buildOperatorInviteEmail({ to: "desk@clinic.example", token: "abc123token" })).toBeNull();
  });
});

// QM-112: sign-up sends a link that confirms the address before any account exists.
describe("sign-up confirmation email", () => {
  it("links to the web app's confirmation screen, says the link lasts 24 hours, and keeps the token out of the subject", () => {
    process.env.WEB_APP_URL = "https://app.example.com/";
    const email = buildSignupConfirmationEmail({ to: "asha@example.com", token: "abc123token" })!;
    expect(email.to).toBe("asha@example.com");
    expect(email.subject).not.toContain("abc123token");
    expect(email.text).toContain("https://app.example.com/verify-email?token=abc123token");
    expect(email.html).toContain('href="https://app.example.com/verify-email?token=abc123token"');
    for (const body of [email.text, email.html]) {
      expect(body).toMatch(/works once, within 24 hours of signing up/);
      expect(body).toMatch(/If you didn(&#39;|')t try to sign up, ignore this email; no account is created\./);
      // The link alone creates nothing: the email asks for the password chosen at sign-up.
      expect(body).toMatch(/enter the password you chose when signing up/);
    }
  });

  it("builds no email when WEB_APP_URL isn't set", () => {
    delete process.env.WEB_APP_URL;
    expect(buildSignupConfirmationEmail({ to: "asha@example.com", token: "abc123token" })).toBeNull();
  });
});
