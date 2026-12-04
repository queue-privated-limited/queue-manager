import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { corsHeadersFor, parseAllowedOrigins } from "./cors";
import { proxy } from "../proxy";

const WEB = "https://queue-manager-web.onrender.com";

describe("parseAllowedOrigins", () => {
  it("parses a comma-separated list, trimming spaces and trailing slashes", () => {
    expect(parseAllowedOrigins(` ${WEB}/ , http://localhost:8081 ,,`)).toEqual(
      new Set([WEB, "http://localhost:8081"]),
    );
  });

  it("lowercases entries so they match browser-sent origins", () => {
    expect(parseAllowedOrigins("https://QM-Web.onrender.com")).toEqual(
      new Set(["https://qm-web.onrender.com"]),
    );
  });

  it("never allows a wildcard or the null origin, and treats unset as empty", () => {
    expect(parseAllowedOrigins("*")).toEqual(new Set());
    expect(parseAllowedOrigins("null")).toEqual(new Set());
    expect(parseAllowedOrigins(`*,${WEB}`)).toEqual(new Set([WEB]));
    expect(parseAllowedOrigins(undefined)).toEqual(new Set());
  });
});

describe("corsHeadersFor", () => {
  const allowed = new Set([WEB]);

  it("echoes an allowed origin with methods, headers and Vary", () => {
    const headers = corsHeadersFor(WEB, allowed);
    expect(headers).toMatchObject({
      "Access-Control-Allow-Origin": WEB,
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      Vary: "Origin",
    });
    expect(headers?.["Access-Control-Allow-Methods"]).toContain("PATCH");
    expect(headers).not.toHaveProperty("Access-Control-Allow-Credentials");
  });

  it("returns null for a disallowed or missing origin", () => {
    expect(corsHeadersFor("https://evil.example", allowed)).toBeNull();
    expect(corsHeadersFor(null, allowed)).toBeNull();
    expect(corsHeadersFor("null", allowed)).toBeNull();
  });

  it("rejects lookalike origins (suffix, subdomain, port, scheme)", () => {
    for (const lookalike of [
      `${WEB}.evil.example`,
      "https://evil.queue-manager-web.onrender.com",
      `${WEB}:8443`,
      WEB.replace("https://", "http://"),
    ]) {
      expect(corsHeadersFor(lookalike, allowed)).toBeNull();
    }
  });
});

describe("proxy (CORS for /api/v1/*)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const withEnv = (fn: () => void) => {
    vi.stubEnv("CORS_ALLOWED_ORIGINS", WEB);
    fn();
  };

  it("denies every browser origin when the allowlist is unset", () => {
    vi.stubEnv("CORS_ALLOWED_ORIGINS", "");
    const res = proxy(
      new NextRequest("https://api.example/api/v1/auth/login", {
        method: "OPTIONS",
        headers: { Origin: WEB, "Access-Control-Request-Method": "POST" },
      }),
    );
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("passes non-preflight OPTIONS through to the route, still with CORS headers", () =>
    withEnv(() => {
      const res = proxy(
        new NextRequest("https://api.example/api/v1/health", {
          method: "OPTIONS",
          headers: { Origin: WEB },
        }),
      );
      expect(res.status).not.toBe(204);
      expect(res.headers.get("x-middleware-next")).toBe("1");
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe(WEB);
    }));

  it("answers an allowed preflight with 204 and allow headers", () =>
    withEnv(() => {
      const res = proxy(
        new NextRequest("https://api.example/api/v1/auth/login", {
          method: "OPTIONS",
          headers: {
            Origin: WEB,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization,content-type",
          },
        }),
      );
      expect(res.status).toBe(204);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe(WEB);
      expect(res.headers.get("Access-Control-Allow-Headers")).toContain("Authorization");
    }));

  it("answers a disallowed preflight without allow headers", () =>
    withEnv(() => {
      const res = proxy(
        new NextRequest("https://api.example/api/v1/auth/login", {
          method: "OPTIONS",
          headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" },
        }),
      );
      expect(res.status).toBe(204);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
    }));

  it("adds allow headers to actual requests from an allowed origin (including the SSE stream)", () =>
    withEnv(() => {
      const res = proxy(
        new NextRequest("https://api.example/api/v1/queue/stream?locationId=x", {
          headers: { Origin: WEB, Authorization: "Bearer t" },
        }),
      );
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe(WEB);
      expect(res.headers.get("Vary")).toBe("Origin");
    }));

  it("leaves requests without an Origin header (native apps, curl) untouched", () =>
    withEnv(() => {
      const res = proxy(new NextRequest("https://api.example/api/v1/health"));
      expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
      expect(res.headers.get("Vary")).toBeNull();
    }));

  it("does not grant CORS to a disallowed origin on actual requests", () =>
    withEnv(() => {
      const res = proxy(
        new NextRequest("https://api.example/api/v1/auth/me", {
          headers: { Origin: "https://evil.example" },
        }),
      );
      expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
      expect(res.headers.get("Vary")).toBe("Origin");
    }));
});
