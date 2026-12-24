import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * QM-146: the dev Blueprint (render.dev.yaml) declares every environment variable the production
 * Blueprint (render.yaml) declares for the API, except the few listed below. A key set only on the
 * dev service in the dashboard works until the service is rebuilt from the Blueprint, then is
 * silently missing. A tripwire on the files' text: Render still owns the values.
 */
const PRODUCTION_ONLY_API_KEYS: Record<string, string> = {
  // Dev never texts, messages on WhatsApp or pushes to real people.
  TWILIO_ACCOUNT_SID: "dev sends no SMS or WhatsApp",
  TWILIO_API_KEY_SID: "dev sends no SMS or WhatsApp",
  TWILIO_API_KEY_SECRET: "dev sends no SMS or WhatsApp",
  TWILIO_SMS_FROM: "dev sends no SMS or WhatsApp",
  TWILIO_WHATSAPP_FROM: "dev sends no SMS or WhatsApp",
  TWILIO_WHATSAPP_CONTENT_SID_APPROACHING: "dev sends no SMS or WhatsApp",
  TWILIO_WHATSAPP_CONTENT_SID_NEXT: "dev sends no SMS or WhatsApp",
  TWILIO_WHATSAPP_CONTENT_SID_CALLED: "dev sends no SMS or WhatsApp",
  // QM-214: dev verifies phones with the fake provider (ADR-008 decision 6), never Twilio Verify.
  TWILIO_VERIFY_SERVICE_SID: "dev verifies phones with the fake provider",
  PUSH_DISPATCH_WEBHOOK_URL: "dev sends no push notifications",
  PUSH_DISPATCH_WEBHOOK_SECRET: "dev sends no push notifications",
};

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

/**
 * The `envVars` keys of the service with this `name:`. Services are the `  - type:` items under
 * `services:`; a key is a `      - key: NAME` line inside the service's `    envVars:` block.
 */
function serviceEnvKeys(file: string, service: string): string[] {
  const text = readFileSync(`${ROOT}${file}`, "utf8");
  const blocks = text.split(/^ {2}- type:/m).slice(1);
  const block = blocks.find((b) => new RegExp(`^ {4}name: ${service}\\s*$`, "m").test(b));
  if (!block) throw new Error(`${file} has no service named ${service}`);
  const envVars = block.split(/^ {4}envVars:\s*$/m)[1];
  if (envVars === undefined) throw new Error(`${service} in ${file} has no envVars`);
  // The block ends at the next key of the service (4-space indent, not a list item or comment).
  const body = envVars.split(/^ {4}[a-zA-Z]/m)[0] ?? "";
  return [...body.matchAll(/^ {6}- key: ([A-Z0-9_]+)/gm)].map((m) => m[1] as string);
}

/** The line after a key in a service's envVars: its `value: ...` or `sync: false`, or undefined. */
function serviceEnvValue(file: string, service: string, key: string): string | undefined {
  const text = readFileSync(`${ROOT}${file}`, "utf8");
  const block = text.split(/^ {2}- type:/m).find((b) => new RegExp(`^ {4}name: ${service}\\s*$`, "m").test(b)) ?? "";
  const match = new RegExp(`^ {6}- key: ${key}\\b.*\\n {8}(value: (.*?)|sync: false)\\s*(#.*)?$`, "m").exec(block);
  if (!match) return undefined;
  return match[2] !== undefined ? match[2] : "sync: false";
}

describe("Render Blueprints (QM-146)", () => {
  const production = serviceEnvKeys("render.yaml", "queue-manager-api");
  const dev = serviceEnvKeys("render.dev.yaml", "queue-manager-api-dev");

  it("reads both API services' environment variables", () => {
    // Guards the parser: an empty list would make the comparison below pass vacuously.
    expect(production).toContain("DATABASE_URL");
    expect(dev).toContain("DATABASE_URL");
  });

  it("declares every production API key in the dev Blueprint, except the production-only ones", () => {
    const missing = production.filter((key) => !dev.includes(key) && !(key in PRODUCTION_ONLY_API_KEYS));
    expect(missing).toEqual([]);
  });

  // QM-214, ADR-008 decision 6 (c): the fake Verify provider can't be switched on in production.
  it("never declares the fake Verify provider, or a development Sentry environment, in production", () => {
    expect(production).not.toContain("PHONE_VERIFY_FAKE");
    expect(production).not.toContain("PHONE_VERIFY_FAKE_CODE");
    expect(serviceEnvValue("render.yaml", "queue-manager-api", "SENTRY_ENVIRONMENT")).not.toBe("development");
    expect(production).toContain("TWILIO_VERIFY_SERVICE_SID");
    // Dev declares the fake's opt-in and its code, set in the dashboard (sync: false), so a
    // Blueprint sync never writes a known code.
    expect(dev).toEqual(expect.arrayContaining(["PHONE_VERIFY_FAKE", "PHONE_VERIFY_FAKE_CODE"]));
    expect(serviceEnvValue("render.dev.yaml", "queue-manager-api-dev", "PHONE_VERIFY_FAKE_CODE")).toBe("sync: false");
  });

  it("lists as production-only only keys production still declares and dev doesn't", () => {
    for (const key of Object.keys(PRODUCTION_ONLY_API_KEYS)) {
      expect(production, key).toContain(key);
      expect(dev, key).not.toContain(key);
    }
  });
});
