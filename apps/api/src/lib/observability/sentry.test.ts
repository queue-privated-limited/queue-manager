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

describe("scrubEvent on error text", () => {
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
