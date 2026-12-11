import { describe, expect, it } from "vitest";
import type { ErrorEvent } from "@sentry/nextjs";
import { prismaSummary, redact, scrubEvent, sentryOptions } from "./sentry";

// QM-66: error tracking is opt-in by environment and never ships patient data.
describe("sentryOptions", () => {
  it("is off without a DSN", () => {
    expect(sentryOptions({})).toBeNull();
    expect(sentryOptions({ SENTRY_DSN: "  " })).toBeNull();
  });

  it("tags errors with the deployed commit and sends no traces or default PII", () => {
    expect(
      sentryOptions({ SENTRY_DSN: "https://k@o1.ingest.sentry.io/1", RENDER_GIT_COMMIT: "abc123", NODE_ENV: "production" }),
    ).toMatchObject({ release: "abc123", environment: "production", tracesSampleRate: 0, sendDefaultPii: false });
  });

  // QM-105: with tracing off, the SDK must not patch module loading to emit spans nobody records.
  it("does not install the tracing module hooks", () => {
    expect(sentryOptions({ SENTRY_DSN: "https://k@o1.ingest.sentry.io/1" })).toMatchObject({
      enableRuntimeChannelInjection: false,
    });
  });
});

describe("scrubEvent", () => {
  it("drops request bodies, headers, cookies, query strings and the user", () => {
    const event = {
      type: undefined,
      request: {
        method: "POST",
        url: "https://api.example/api/v1/queue/walk-in?phone=9876543210",
        data: { patientName: "Meera", phoneNumber: "+919876543210" },
        headers: { authorization: "Bearer secret" },
        cookies: { a: "b" },
        query_string: "phone=9876543210",
      },
      user: { email: "rohit@example.com" },
    } as unknown as ErrorEvent;
    const out = scrubEvent(event);
    expect(out.request).toEqual({ method: "POST", url: "https://api.example/api/v1/queue/walk-in" });
    expect(out.user).toBeUndefined();
    expect(JSON.stringify(out)).not.toMatch(/Meera|9876543210|secret|rohit/);
  });
});

describe("redact", () => {
  it("removes emails and phone numbers quoted in error text", () => {
    const prismaStyle = 'Invalid `prisma.user.findUnique()` invocation: where: { email: "rohit@example.com", phone: "+91 98765-43210" }';
    expect(redact(prismaStyle)).toBe('Invalid `prisma.user.findUnique()` invocation: where: { email: "[email]", phone: "[number]" }');
  });

  // Code review: a number padded away from a stray digit is still a phone number.
  it("catches a phone number after a far-off digit", () => {
    expect(redact("1" + " ".repeat(60) + "9876543210")).toBe("1" + " ".repeat(60) + "[number]");
  });

  it("catches phone formats with brackets and dots, whole", () => {
    expect(redact("call +91 (987) 654-3210 now")).toBe("call [number] now");
    expect(redact("(98765) 43210")).toBe("[number]");
    expect(redact("98765.43210")).toBe("[number]");
  });

  it("keeps dates and multi-line text intact", () => {
    expect(redact("queueDate 2026-12-07 failed")).toBe("queueDate 2026-12-07 failed");
    expect(redact("on 2026-12-07 9876543210 joined")).toBe("on 2026-12-07 [number] joined");
    expect(redact("line 12\n  34 | code")).toBe("line 12\n  34 | code");
  });

  it("leaves ordinary text, short numbers and ports alone", () => {
    expect(redact("Can't reach database server at 127.0.0.1:5432 after 3 tries")).toBe(
      "Can't reach database server at 127.0.0.1:5432 after 3 tries",
    );
  });
});

/** No four-character piece of the secret may survive (a partial secret still narrows a guess). */
function expectNoFragment(out: string, secret: string) {
  for (let i = 0; i + 4 <= secret.length; i++) expect(out).not.toContain(secret.slice(i, i + 4));
}

// QM-160: credentials quoted in error text, and inputs crafted to make the patterns slow.
describe("redact secrets", () => {
  it("removes an Authorization value, quoted or not, with its scheme", () => {
    for (const [text, secret] of [
      ['Authorization: "Bearer Xk29fPq7Lm"', "Xk29fPq7Lm"],
      ["authorization: 'Basic dXNlcjpwYXNz'", "dXNlcjpwYXNz"],
      ["Authorization: Bearer Rv81tQw4Zs", "Rv81tQw4Zs"],
      ['{"authorization":["Bearer Hj47kLm2Np"]}', "Hj47kLm2Np"],
      ["Authorization=Token Wq38zXc6Bv", "Wq38zXc6Bv"],
    ] as const) {
      const out = redact(text);
      expectNoFragment(out, secret);
      expect(out).toContain("[secret]");
    }
  });

  it("removes Bearer, Basic and Token values wherever they appear", () => {
    for (const [text, secret] of [
      ["sent Bearer eyJhbGci.eyJzdWIi.c2lnbmF0 upstream", "eyJhbGci.eyJzdWIi.c2lnbmF0"],
      ["got basic YWxhZGRpbjpvcGVu back", "YWxhZGRpbjpvcGVu"],
      ["header Token tokq77val rejected", "tokq77val"],
    ] as const) {
      const out = redact(text);
      expectNoFragment(out, secret);
      expect(out).toMatch(/^\w+ \w+ \[secret\] \w+$/);
    }
  });

  it("removes short lowercase values of secret-named fields", () => {
    const out = redact("bad request token=abc123 for queue");
    expectNoFragment(out, "abc123");
    expect(out).toBe("bad request token=[secret] for queue");
  });

  it("removes password=, api_key:, secret and their JSON forms, keeping the key names", () => {
    expect(redact("login failed password=hunter2xyz")).toBe("login failed password=[secret]");
    expect(redact("x-api-key: kq8wz7rnd")).toBe("x-api-key: [secret]");
    expect(redact("clientSecret = abcdefgh")).toBe("clientSecret = [secret]");
    const json = '{"user":"ravi","password":"hunter2 with spaces","api_key":"ak\\"q93j"}';
    const out = redact(json);
    for (const s of ["hunter2", "with spaces", 'ak\\"q93j', "q93j"]) expectNoFragment(out, s);
    expect(out).toBe('{"user":"ravi","password":"[secret]","api_key":"[secret]"}');
  });

  // Security review: forms the first version let through.
  it("removes values in escaped JSON, other schemes, objects, lists and => maps", () => {
    for (const [text, secrets] of [
      ['{\\"password\\":\\"correct horse\\"}', ["correct horse"]],
      ['{\\"password\\":\\"ab\\\\\\"cdefgh\\"} tail', ["cdefgh"]], // a quote inside, encoded twice
      ['{\\\\\\"password\\\\\\":\\\\\\"hunter2\\\\\\"}', ["hunter2"]], // encoded three times
      ["Authorization: ApiKey k3y_shortval1", ["k3y_shortval1"]],
      ["secrets: { db: 'hunter2', nested: { b: 'xq9zz' } } after", ["hunter2", "xq9zz"]],
      ["apiKeys: ['k1short', 'k2short']", ["k1short", "k2short"]],
      ["Map(1) { 'password' => 'hunter2' }", ["hunter2"]],
      ["otp_code=482913 passcode=7391 token1=tq8812", ["482913", "7391", "tq8812"]],
    ] as const) {
      const out = redact(text);
      for (const secret of secrets) expectNoFragment(out, secret);
    }
    expect(redact("secrets: { db: 'hunter2' } after")).toBe("secrets: [secret] after");
  });

  it("catches a phone number shaped like a date, en dashes and URL-encoded emails", () => {
    expect(redact("call 9876-54-3210")).toBe("call [number]");
    expect(redact("call 98765–43210")).toBe("call [number]");
    expect(redact("to=rohit%40example.com")).toBe("to=[email]");
  });

  it("keeps database ids and prose about queue tokens readable", () => {
    for (const text of [
      "entry cmj4k2x0p0000abcdefghijkl not found",
      "refresh token expired for user",
      "token number 12 already called",
      "basic validation failed",
    ]) {
      expect(redact(text)).toBe(text);
    }
  });

  it("keeps a URL's origin and drops its credentials", () => {
    const out = redact("connect postgresql://qm_user:Sup3rS3cretPw@db.internal:5432/qm?sslmode=require failed");
    expectNoFragment(out, "qm_user");
    expectNoFragment(out, "Sup3rS3cretPw");
    expect(out).toBe("connect postgresql://[redacted]@db.internal:5432 failed");
    const odd = redact('url="https://bob:p@ssw0rd@api.example.com/v1"');
    expectNoFragment(odd, "p@ssw0rd");
    expect(odd).toBe('url="https://[redacted]@api.example.com"');
    // A / or # in the password doesn't end the userinfo early.
    for (const [text, password] of [
      ["https://bob:pa/ss@host/x", "pa/ss"],
      ["postgresql://u:p#wXq7@db:5432/qm", "p#wXq7"],
      ["postgres://admin:Pa?ss#word@db.internal:5432/qm", "Pa?ss#word"],
      ["postgres://admin:hunt/er?2@db.example.com/qm", "hunt/er?2"],
      ["postgres://admin:p#ss?word@db", "p#ss?word"],
      // Second security review of the authority rule: any mix of @ / ? # in a password.
      ["postgres://admin:/Secretpass?x@db", "/Secretpass?x"],
      ["postgres://admin:#Secret?x@db", "#Secret?x"],
      ["postgres://admin:2024/Secret?x@db.example.com/qm", "2024/Secret?x"],
      ["postgres://admin:12#hunter2?x@db", "12#hunter2?x"],
      ["postgres://u:p@ssword123?x@db", "p@ssword123?x"],
      ["postgres://u:p?a@ssword@db", "p?a@ssword"],
      ["https://proxy.example/x?t=postgres://u:pwQ7zz@db/q", "pwQ7zz"],
    ] as const) {
      expectNoFragment(redact(text), password);
    }
    expect(redact("https://bob:pa/ss@host/x")).toBe("https://[redacted]@host");
    expect(redact("see https://api.example.com/v1/docs#intro now")).toBe("see https://api.example.com/v1/docs#intro now");
  });

  it("fails closed on a URL with an @ in its query, showing an inferred host", () => {
    const out = redact("GET https://api.example.com/v1/users?email=rohit@example.com failed");
    expect(out).toBe("GET https://[redacted]@example.com failed");
    expectNoFragment(out, "rohit");
    expect(redact("see https://api.example.com/v1/docs?page=2 now")).toBe("see https://api.example.com/v1/docs?page=2 now");
  });

  it("removes long token-like runs but keeps identifiers, paths and messages readable", () => {
    const out = redact("upstream said sk_live_51HabcDEF0123456789xyz is invalid");
    expectNoFragment(out, "sk_live_51HabcDEF0123456789xyz");
    expect(out).toBe("upstream said [secret] is invalid");
    const readable = "PrismaClientValidationError at /api/v1/queue/walk-in: `prisma.queueEntry.create()` failed";
    expect(redact(readable)).toBe(readable);
  });

  it("caps long text and drops a secret cut by the cap", () => {
    const secret = "Zx81Qw4Lp0Mn7Bv3Cr6Ty";
    for (const text of [
      `${"word ".repeat(818)}xx ${secret} tail`, // a bare token across the cap (it starts at 4093)
      `${"word ".repeat(817)}Bearer ${secret}`, // an auth scheme's value across the cap (from 4092)
      `${"word ".repeat(810)}password: "aa ${secret} ${"bb ".repeat(20)}"`, // a quoted value closed past the cap
    ]) {
      const out = redact(text);
      expectNoFragment(out, secret);
      expect(out.length).toBeLessThanOrEqual(4096 + 20);
      expect(out).toMatch(/\[truncated\]$/);
    }
  });

  it("finishes quickly on very long input without spaces", () => {
    for (const text of ["a".repeat(100_000), "(".repeat(100_000), "1.".repeat(50_000), "a@".repeat(50_000)]) {
      const started = performance.now();
      const out = redact(text);
      expect(performance.now() - started).toBeLessThan(1000);
      expect(out.length).toBeLessThanOrEqual(4096 + 20);
    }
  });

  // Code review: inputs under the cap reach every pattern and scan.
  it("finishes quickly on hostile input under the cap", () => {
    for (const text of [
      "a@".repeat(2000),
      "1.".repeat(2000),
      "a.".repeat(2000),
      "token\\".repeat(500),
      "[".repeat(4000),
      "password=" + "\\".repeat(4000),
      "password: " + "[".repeat(4000),
      "1 ".repeat(2000),
    ]) {
      const started = performance.now();
      redact(text);
      expect(performance.now() - started).toBeLessThan(1000);
    }
    expect(redact("password=" + "\\".repeat(4000))).toBe("password=[secret]");
    expect(redact("password: " + "[".repeat(4000))).toBe("password: [secret]");
  });
});

describe("scrubEvent on error text", () => {
  it("redacts log entry parameters", () => {
    const out = scrubEvent({
      type: undefined,
      logentry: { message: "lookup %s with %s", params: ["rohit@example.com", "password=hunter2xyz", 3, { phone: "9876543210" }] },
      transaction: "GET /api/v1/queue?phone=9876543210",
    } as unknown as ErrorEvent);
    expect(out.logentry?.params).toEqual(["[email]", "password=[secret]", 3, "[value]"]);
    expect(out.transaction).toBe("GET /api/v1/queue");
  });

  it("strips the query string Next.js puts in contexts, and drops extra", () => {
    const out = scrubEvent({
      type: undefined,
      contexts: { nextjs: { request_path: "/api/v1/queue/walk-in?phone=9876543210", router_kind: "App Router" } },
      extra: { body: { patientName: "Meera" } },
      logentry: { message: "lookup rohit@example.com" },
    } as unknown as ErrorEvent);
    expect(out.contexts?.nextjs).toEqual({ request_path: "/api/v1/queue/walk-in", router_kind: "App Router" });
    expect(out.extra).toBeUndefined();
    expect(out.logentry?.message).toBe("lookup [email]");
  });

  it("redacts the exception value and drops breadcrumbs", () => {
    const out = scrubEvent({
      type: undefined,
      exception: { values: [{ type: "Error", value: "no user rohit@example.com" }] },
      breadcrumbs: [{ message: "patient Meera +919876543210" }],
    } as unknown as ErrorEvent);
    expect(out.exception?.values?.[0]?.value).toBe("no user [email]");
    expect(out.breadcrumbs).toBeUndefined();
  });
});

describe("Prisma errors", () => {
  const validation = [
    "",
    "Invalid `prisma.queueEntry.create()` invocation:",
    "",
    "{",
    '  data: { patientName: "Kamla Devi", notes: "diabetic, see Dr Rao" }',
    "}",
    "",
    "Argument `tokenNumber` is missing.",
  ].join("\n");

  it("keeps only the operation and the cause, never the quoted query", () => {
    expect(prismaSummary(validation)).toBe("Invalid `prisma.queueEntry.create()` invocation: … Argument `tokenNumber` is missing.");
  });

  it("is applied to Prisma exceptions in events, and frame variables are cleared", () => {
    const out = scrubEvent({
      type: undefined,
      exception: {
        values: [
          {
            type: "PrismaClientValidationError",
            value: validation,
            stacktrace: { frames: [{ function: "create", vars: { name: "Kamla Devi" } }] },
          },
        ],
      },
    } as unknown as ErrorEvent);
    expect(JSON.stringify(out)).not.toMatch(/Kamla|diabetic|Rao/);
    expect(out.exception?.values?.[0]?.value).toContain("Argument `tokenNumber` is missing.");
  });
});
